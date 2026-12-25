import { HELD_CHARACTERS, isRecognisable, joinContinuation } from "./continuation";
import { claim, finishRun, finishStep, loadSteps, readEvents, release, startStep, type Progress } from "./store";
import { textOf } from "./transcript";
import type { EngineDeps, ModelOutput, RunRow, Source, StepRow, ToolCall, ToolOutput } from "./types";
import { createWriter, withTimeLimit, type Writer } from "./writer";

/** The host ends a function after 300 seconds; the rest is for handing over. */
const WORK_MS = 270_000;
const MAX_TAKEOVERS = 5;
/** Handing over is not a takeover, so a run that is only ever handed over needs its own end. */
const MAX_CLAIMS = 20;
const MAX_FAILURES = 2;
const SILENCE_MS = 60_000;
const MAX_SOURCES = 6;

/**
 * Takes the run, if it needs a worker, and works on it until it has ended, is handed over or is lost to another worker.
 * What to do next is read only from the saved steps, so any worker can go on where another one stopped.
 *
 * `startedAt` is when the function this runs in started. It rejects only when the run could not be claimed because the
 * database failed. The model and the tools must settle soon after their signal is aborted, because it waits for them.
 */
export async function execute(runId: string, given: EngineDeps, { startedAt }: { startedAt: number }): Promise<void> {
  const deps = { ...given, db: withTimeLimit(given) };
  const { db, clock } = deps;
  const workFor = startedAt + WORK_MS - clock.now();
  if (workFor <= 0) return;
  const run = await claim(db, runId);
  if (!run) return;

  const writer = createWriter(run, deps);
  const closed = new AbortController();
  let timeIsUp = false;
  const timer = clock.sleep(workFor, closed.signal).then(() => {
    if (closed.signal.aborted) return;
    timeIsUp = true;
    writer.halt();
  });
  try {
    await work(run, deps, writer, () => timeIsUp);
  } catch (error) {
    if (!writer.lost) throw error;
  } finally {
    closed.abort();
    await timer;
    await writer.close();
  }
}

async function work(run: RunRow, deps: EngineDeps, writer: Writer, timeIsUp: () => boolean): Promise<void> {
  const { db } = deps;
  const steps: StepRow[] = [];
  // As a write that saves nothing, so that a failed read is tried again and a lost run is noticed.
  await writer.write([], async () => {
    const [saved, log] = await Promise.all([loadSteps(db, run.id), readEvents(db, run.id, 0)]);
    if (!log) return null;
    steps.splice(0, steps.length, ...saved);
    writer.log.splice(0, writer.log.length, ...log.events);
    return {};
  });
  const untold = run.takeovers - writer.log.filter((event) => event.type === "takeover").length;
  if (untold > 0) await writer.write(Array.from({ length: untold }, () => ({ type: "takeover", data: { epoch: run.epoch } })));

  let opening: ToolCall[] | undefined;
  for (;;) {
    const turn = steps.findLast((step) => step.kind === "model" && step.output);
    const calls = (turn?.output as ModelOutput | undefined)?.toolCalls;
    if (calls?.length === 0) return end("done");
    if (writer.stopRequested) return end("stopped");
    if (timeIsUp()) {
      await writer.write();
      if (writer.stopRequested) continue;
      return writer.write([], async (at) => ((await release(db, at)) ? {} : null));
    }
    if (run.takeovers > MAX_TAKEOVERS || run.epoch > MAX_CLAIMS) return end("failed", new Error("This reply was interrupted too often"));

    try {
      // The calls of a model turn, or the opening, take the places after it; the next model turn comes after them.
      const first = turn ? turn.index + 1 : 0;
      const begun = steps.find((step) => step.kind === "model" && step.index >= first);
      const wanted = calls ?? (begun ? [] : (opening ??= await deps.opening(run).catch(() => [])));
      const missing = wanted.map((call, i) => ({ call, index: first + i })).filter(({ index }) => !steps.some((step) => step.index === index && step.output));
      if (missing.length) await together(missing.map(({ call, index }) => runTool(call, index)));
      else await runModel(begun?.index ?? first + wanted.length);
    } catch (error) {
      if (writer.lost) throw error;
      // Otherwise the work was told to stop, and the next round sees why.
      if (!writer.signal.aborted) return end("failed", error);
    }
  }

  async function begin(step: Omit<StepRow, "output">, label: string) {
    await writer.write([mark(step, label, "started")], (at, events) => startStep(db, at, step, events));
    keep({ ...step, output: null });
  }

  async function finish(step: Omit<StepRow, "output">, label: string, state: "finished" | "failed", output: (events: Progress[]) => ModelOutput | ToolOutput) {
    let saved!: ModelOutput | ToolOutput;
    await writer.write([mark(step, label, state)], (at, events) => finishStep(db, at, { index: step.index, output: (saved = output(events)) }, events));
    keep({ ...step, output: saved });
  }

  function keep(step: StepRow) {
    const old = steps.findIndex(({ index }) => index === step.index);
    steps.splice(old < 0 ? steps.length : old, old < 0 ? 0 : 1, step);
    steps.sort((a, b) => a.index - b.index);
  }

  async function runTool(call: ToolCall, index: number): Promise<void> {
    const tool = Object.hasOwn(deps.tools, call.name) ? deps.tools[call.name] : undefined;
    const step = { index, kind: "tool", name: call.name, input: call } as const;
    const label = tool?.label(call.args) ?? "Using a tool";
    await begin(step, label);
    let output: ToolOutput;
    try {
      output = tool ? await limited((signal) => tool.run(call.args, { run, signal })) : failure("There is no such tool.");
    } catch {
      writer.signal.throwIfAborted();
      output = failure("This tool failed. Answer without it and say what you could not check.");
    }
    await finish(step, label, output.failed ? "failed" : "finished", () => output);
  }

  async function runModel(index: number): Promise<void> {
    const step = { index, kind: "model", name: "answer", input: null } as const;
    const label = "Thinking";
    const done = steps.filter(({ output }) => output);
    const rounds = done.filter(({ kind, output }) => kind === "model" && (output as ModelOutput).toolCalls.length).length;
    const toolsAllowed = rounds < deps.maxToolRounds(run, done);
    const written = (events: Progress[] = []) => textOf([...writer.log, ...events].filter((event) => event.type !== "end" && event.type !== "takeover" && event.data.step === index));
    const reset = () => writer.write([{ type: "reset", data: { step: index } }]);
    await begin(step, label);

    for (let failures = 0; ; ) {
      const saved = written();
      // Too short to notice if the model repeats it, so it is written again.
      const soFar = isRecognisable(saved) ? saved : "";
      if (saved && !soFar) await reset();
      try {
        const result = await attempt(index, soFar, done, toolsAllowed);
        if (result === "restart") {
          await reset();
          continue;
        }
        return await finish(step, label, "finished", (events) => ({ ...result, text: written(events) }));
      } catch (error) {
        // A provider that refuses the content would refuse it again.
        const refused = Object(error).code === "ERR_BLOCKED";
        if (writer.signal.aborted || refused || ++failures > MAX_FAILURES) throw error;
        await writer.write(); // so that the next try goes on from all of its text
      }
    }
  }

  /**
   * One call to the model. Passes its text on as it comes, except the start of a continuation, which has to be joined
   * first. If the call fails before that, the start is dropped: nobody has seen it, and it may repeat what was saved.
   */
  async function attempt(index: number, soFar: string, done: StepRow[], toolsAllowed: boolean): Promise<ModelOutput | "restart"> {
    const restart = new AbortController();
    const whole = wholeCharacters();
    let held: string | undefined = "";
    const pass = (all: boolean) => {
      if (!held?.trim() && !(all && soFar)) return; // blanks alone are not an answer
      if (!soFar) writer.say(index, held!);
      else if (held!.length < HELD_CHARACTERS && !all) return;
      else {
        const joined = joinContinuation(soFar, held!);
        if (joined.kind === "restart") return restart.abort();
        writer.say(index, joined.text);
      }
      held = undefined;
    };
    try {
      return await limited(async (signal, alive) => {
        const output = await deps.model.stream({ run, steps: done, soFar, toolsAllowed, signal }, (piece) => {
          if (signal.aborted) return;
          alive();
          const text = whole(piece);
          if (held === undefined) return writer.say(index, text);
          held += text;
          pass(false);
        });
        signal.throwIfAborted();
        const toolCalls = toolsAllowed ? output.toolCalls : [];
        const nothingNew = held !== undefined && !held.trim();
        if (held !== undefined && !(nothingNew && toolCalls.length)) pass(true);
        signal.throwIfAborted();
        if (nothingNew && !toolCalls.length) throw new Error("The model answered with nothing");
        return { ...output, toolCalls };
      }, restart.signal);
    } catch (error) {
      if (restart.signal.aborted && !writer.signal.aborted) return "restart";
      throw error;
    }
  }

  /** Gives `job` a signal that is aborted when the work has to stop, or when `job` shows no sign of life for a minute. */
  async function limited<T>(job: (signal: AbortSignal, alive: () => void) => Promise<T>, ...more: AbortSignal[]): Promise<T> {
    const { clock } = deps;
    const silent = new AbortController();
    const over = new AbortController();
    let last = clock.now();
    const watch = (async () => {
      while (clock.now() - last < SILENCE_MS) {
        await clock.sleep(last + SILENCE_MS - clock.now(), over.signal);
        if (over.signal.aborted) return;
      }
      silent.abort();
    })();
    const signal = AbortSignal.any([writer.signal, silent.signal, ...more]);
    try {
      signal.throwIfAborted();
      return await job(signal, () => (last = clock.now()));
    } finally {
      over.abort();
      await watch;
    }
  }

  /** Ends the run with what is written. A failure adds a friendly line as a paragraph of its own. */
  function end(status: "done" | "failed" | "stopped", error?: unknown): Promise<void> {
    const events: Progress[] = [];
    if (status === "failed") {
      for (const step of steps) if (step.kind === "model" && !step.output) events.push(mark(step, "Thinking", "failed"));
      events.push({ type: "text", data: { step: (steps.at(-1)?.index ?? -1) + 1, text: deps.describeFailure(error) } });
    }
    const found = steps.flatMap((step) => (step.kind === "tool" && (step.output as ToolOutput | null)?.sources) || []);
    const sources = found.filter(({ url }, i) => found.findIndex((other) => other.url === url) === i).slice(0, MAX_SOURCES);
    return writer.write(
      events,
      (at, batch) => {
        const answered = textOf([...writer.log, ...batch.slice(0, batch.length - events.length)]) !== "";
        return finishRun(db, at, { status, content: textOf([...writer.log, ...batch]), sources: answered ? sources : [], events: batch });
      },
      1,
    );
  }
}

const mark = ({ index, kind, name }: Pick<StepRow, "index" | "kind" | "name">, label: string, state: "started" | "finished" | "failed"): Progress => ({
  type: "step",
  data: { step: index, kind, name, label, state },
});

const failure = (error: string): ToolOutput => ({ result: { error }, failed: true });

/** Waits for all of them, also when one fails, so that nothing keeps running. */
async function together(jobs: Promise<void>[]): Promise<void> {
  for (const result of await Promise.allSettled(jobs)) if (result.status === "rejected") throw result.reason;
}

/** Joins an emoji that was cut between two pieces, and leaves out what Postgres refuses. */
function wholeCharacters() {
  let half = "";
  return (piece: string): string => {
    const text = (half + piece).replaceAll("\0", "");
    half = /[\ud800-\udbff]$/.test(text) ? text.slice(-1) : "";
    return text.slice(0, text.length - half.length).toWellFormed();
  };
}
