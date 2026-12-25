import { HELD_CHARACTERS, isRecognisable, joinContinuation } from "./continuation";
import { claim, finishRun, finishStep, loadSteps, readEvents, release, startStep, startWaiting, type Progress } from "./store";
import { textOf } from "./transcript";
import type { EngineDeps, ModelOutput, RunRow, SavedMessage, Source, StepRow, Tool, ToolCall, ToolOutput } from "./types";
import { ANSWER_MS, createWriter, withTimeLimit, type Writer } from "./writer";

/** The host ends a function after 300 seconds; the rest is for handing over. */
const WORK_MS = 270_000;
const MAX_TAKEOVERS = 5;
/** Handing over is not a takeover, so a run that is only ever handed over needs its own end. */
const MAX_CLAIMS = 20;
const MAX_FAILURES = 2;
/** The first pause before a failed model is asked again; the next one is twice as long. */
const PAUSE_MS = 1000;
const SILENCE_MS = 60_000;
/** How long a model or a tool may take to stop after it was told to. Then the worker goes on without it. */
const GRACE_MS = 1000;
const MAX_SOURCES = 6;

/**
 * Takes the run, if it needs a worker, and works on it until it has ended, is handed over or is lost to another worker.
 * What to do next is read only from the saved steps, so any worker can go on where another one stopped.
 *
 * `startedAt` is when the function this runs in started. It rejects only when the run could not be claimed because the
 * database failed. Nothing it waits for can hold the run: what gives no sign of life is given up, so that a worker that
 * gets nowhere does not go on renewing its lease.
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
  const timer = clock.sleep(workFor, closed.signal).then(() => {
    if (!closed.signal.aborted) writer.halt();
  });
  try {
    await work(run, deps, writer);
  } catch (error) {
    if (!writer.lost) throw error;
  } finally {
    closed.abort();
    await timer;
    await writer.close();
  }
}

async function work(run: RunRow, deps: EngineDeps, writer: Writer): Promise<void> {
  const { db, clock } = deps;
  /** In order of their index. There can be gaps: code for the page starts after the other tools of its turn. */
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

  for (;;) {
    const turn = steps.findLast((step) => step.kind === "model" && step.output);
    const calls = (turn?.output as ModelOutput | undefined)?.toolCalls;
    if (calls?.length === 0) return end("done");
    if (writer.signal.aborted || writer.stopRequested) break;
    if (run.takeovers > MAX_TAKEOVERS || run.epoch > MAX_CLAIMS) return end("failed", new Error("This reply was interrupted too often"));

    try {
      // The calls of a model turn, or the opening, take the places after it; the next model turn comes after them.
      const first = turn ? turn.index + 1 : 0;
      const begun = steps.find((step) => step.kind === "model" && step.index >= first);
      const wanted = calls ?? (begun ? [] : await opening());
      const missing = wanted.map((call, i) => ({ call, index: first + i })).filter(({ index }) => !steps.some((step) => step.index === index && step.output));
      const here = missing.filter(({ call }) => toolOf(call)?.effect !== "browser");
      if (here.length) await together(here.map(({ call, index }) => runTool(call, index)));
      else if (missing.length) {
        if (await runInPage(missing[0].call, missing[0].index)) return; // one at a time, and the next worker goes on
      }
      else await runModel(begun?.index ?? first + wanted.length);
    } catch (error) {
      if (writer.lost) throw error;
      // Otherwise the work was told to stop, which ends the loop.
      if (!writer.signal.aborted) return end("failed", error);
    }
  }
  if (!writer.stopRequested) await writer.write(); // time is up: save the text, and look for a stop once more
  if (writer.stopRequested) return end("stopped");
  await writer.write([], async (at) => ((await release(db, at)) ? {} : null));

  /** The first tool calls. Once one was begun they are what the steps say: asking again could give another answer. */
  async function opening(): Promise<ToolCall[]> {
    const begun = steps.filter((step) => step.kind === "tool").map((step) => step.input as ToolCall);
    if (begun.length) return begun;
    const calls = await limited(() => deps.opening(run), { silence: ANSWER_MS }).catch((error) => {
      writer.signal.throwIfAborted();
      deps.log?.("Opening failed", error);
      return [];
    });
    writer.signal.throwIfAborted();
    return calls;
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
    const others = steps.filter(({ index }) => index !== step.index);
    steps.splice(0, steps.length, ...others, step);
    steps.sort((a, b) => a.index - b.index);
  }

  function toolOf({ name }: ToolCall): Tool | undefined {
    return Object.hasOwn(deps.tools, name) ? deps.tools[name] : undefined;
  }

  /** Gives code to the page and leaves the run waiting: true. A step that waited already and got no answer has failed. */
  async function runInPage(call: ToolCall, index: number): Promise<boolean> {
    const step = { index, kind: "tool", name: call.name, input: call } as const;
    const label = labelOf(toolOf(call), call);
    const { code } = call.args;
    const valid = typeof code === "string" && code.trim() !== "";
    if (valid && !steps.some((step) => step.index === index)) {
      await writer.write([mark(step, label, "waiting", { code })], (at, events) => startWaiting(db, at, step, events));
      return true;
    }
    await begin(step, label);
    const output = failure(valid ? "The code could not be run. Answer without it and say so." : "Invalid tool call.");
    await finish(step, label, "failed", () => output);
    return false;
  }

  async function runTool(call: ToolCall, index: number): Promise<void> {
    const tool = toolOf(call);
    const step = { index, kind: "tool", name: call.name, input: call } as const;
    const label = labelOf(tool, call);
    await begin(step, label);
    let output: ToolOutput;
    try {
      output = !tool
        ? failure("There is no such tool.")
        : await limited(async (signal) => {
            const result = await tool.run(call.args, { run, signal });
            signal.throwIfAborted(); // a tool can answer with what it has when it is told to stop
            return result;
          });
    } catch (error) {
      writer.signal.throwIfAborted();
      deps.log?.(`Tool ${call.name} failed`, error);
      output = failure("This tool failed. Answer without it and say what you could not check.");
    }
    // Only a tool that says it changes the person's data can, and nothing is kept from a private chat.
    if (tool?.effect !== "own-data" || run.input.isPrivate) delete output.memory;
    await finish(step, label, output.failed ? "failed" : "finished", () => output);
  }

  async function runModel(index: number): Promise<void> {
    const step = { index, kind: "model", name: "answer", input: null } as const;
    const label = THINKING;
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
        deps.log?.("Model call failed", error);
        await clock.sleep(PAUSE_MS * failures, writer.signal);
        writer.signal.throwIfAborted();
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
      }, { until: restart.signal });
    } catch (error) {
      if (restart.signal.aborted && !writer.signal.aborted) return "restart";
      throw error;
    }
  }

  /**
   * Gives `job` a signal that is aborted when the work has to stop, when `until` is, or when `job` shows no sign of life
   * for `silence`. If it has not settled a moment after that, it is left behind.
   */
  async function limited<T>(job: (signal: AbortSignal, alive: () => void) => Promise<T>, { silence = SILENCE_MS, until }: { silence?: number; until?: AbortSignal } = {}): Promise<T> {
    const silent = new AbortController();
    const settled = new AbortController();
    const signal = AbortSignal.any([writer.signal, silent.signal, ...(until ? [until] : [])]);
    signal.throwIfAborted();
    let last = clock.now();
    const watch = (async () => {
      const wake = AbortSignal.any([signal, settled.signal]);
      while (!wake.aborted && clock.now() - last < silence) await clock.sleep(last + silence - clock.now(), wake);
      if (settled.signal.aborted) return;
      silent.abort();
      await clock.sleep(GRACE_MS, settled.signal);
    })();
    const leave = async () => {
      await watch;
      throw new Error("No sign of life");
    };
    try {
      return await Promise.race([job(signal, () => (last = clock.now())), leave()]);
    } finally {
      settled.abort();
      await watch;
    }
  }

  /** Ends the run with what is written. A failure adds a friendly line as a paragraph of its own. */
  function end(status: "done" | "failed" | "stopped", error?: unknown): Promise<void> {
    const events: Progress[] = [];
    if (status === "failed") {
      for (const step of steps) {
        const label = step.kind === "model" ? THINKING : labelOf(deps.tools[step.name], step.input as ToolCall);
        if (!step.output) events.push(mark(step, label, "failed"));
      }
      events.push({ type: "text", data: { step: (steps.at(-1)?.index ?? -1) + 1, text: deps.describeFailure(error) } });
    }
    const sourcesFor = (text: string): NonNullable<SavedMessage["sources"]> => {
      if (!text) return [];
      try {
        if (deps.finish) return deps.finish(run, steps, text);
      } catch (error) {
        deps.log?.("Checking the sources failed", error);
      }
      return allSources();
    };
    return writer.write(
      events,
      (at, batch) =>
        finishRun(db, at, {
          status,
          content: textOf([...writer.log, ...batch]),
          sources: sourcesFor(textOf([...writer.log, ...batch.slice(0, batch.length - events.length)])),
          events: batch,
        }),
      1,
    );
  }

  function allSources(): Source[] {
    const found = steps.flatMap((step) => (step.kind === "tool" && (step.output as ToolOutput | null)?.sources) || []);
    return found.filter(({ url }, i) => found.findIndex((other) => other.url === url) === i).slice(0, MAX_SOURCES);
  }
}

const THINKING = "Thinking";

const mark = ({ index, kind, name }: Pick<StepRow, "index" | "kind" | "name">, label: string, state: "started" | "waiting" | "finished" | "failed", input?: { code: string }): Progress => ({
  type: "step",
  data: { step: index, kind, name, label, state, ...(input ? { input } : {}) },
});

/** What the page shows. A label is made from what the model wrote, so it can fail; the tool then decides about that. */
function labelOf(tool: Tool | undefined, { args }: ToolCall): string {
  try {
    if (tool) return tool.label(args);
  } catch {}
  return "Using a tool";
}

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
