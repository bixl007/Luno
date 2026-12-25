import type { Clock, Db, EngineDeps, Model, ModelOutput, Tool, ToolCall } from "@/lib/engine/types";
import type { Faults } from "./faults";
import { createRandom, type Random } from "./random";
import type { Call } from "./rules";

/** What the model means to say in one run: some rounds of tools, then the answer. It depends on the run's id only. */
export type Plan = { opening: ToolCall[]; rounds: { text: string; calls: ToolCall[] }[]; answer: string };

// Round numbers and double letters: a cut inside "1000000" or "too" is continued with what the text already ends with.
const THINGS = ["10000000 people 🎉", "a full moon too 🌕", "1100011 small balloons", "the Mississippi 😀", "नमस्ते and good books"];

export function planOf(runId: string, seed: number): Plan {
  let hash = seed;
  for (const letter of runId) hash = Math.imul(hash ^ letter.charCodeAt(0), 0x01000193);
  const random = createRandom(hash);
  const sentence = (about: string) => (_: unknown, i: number) => `Fact ${i + 1} of ${about} is about ${random.pick(THINGS)} and ${random.int(1, 9)}000000 more.${i % 5 === 4 ? "\n\n" : " "}`;
  const write = (about: string, sentences: number) => Array.from({ length: sentences }, sentence(about)).join("").trimEnd();
  const calls = (round: string, n: number): ToolCall[] =>
    Array.from({ length: n }, (_, i) => {
      const id = `${round}.${i}`;
      return random.chance(0.4) ? { id, name: "remember", args: { note: `${runId} ${id}` } } : { id, name: "look", args: { q: id } };
    });
  return {
    opening: random.chance(0.4) ? calls("opening", 1) : [],
    rounds: Array.from({ length: random.pick([0, 0, 1, 1, 2]) }, (_, r) => ({ text: random.chance(0.6) ? write(`part ${r}`, random.int(1, 4)) : "", calls: calls(`round ${r}`, random.int(1, 3)) })),
    answer: write("the answer", random.pick([1, 3, 8, 8, 16])),
  };
}

const never = new Promise<never>(() => {});

type Worker = { name: string; clock: Clock; db: Db };
type Scene = { seed: number; random: Random; faults: Faults; calls: Call[]; note(what: string): void };

/** The model and the tools one worker uses. They obey the abort signal, and note what they were asked. */
export function depsOf(worker: Worker, { seed, random, faults, calls, note }: Scene, memoryApart = false): EngineDeps {
  const { clock } = worker;
  const wait = async (ms: number, signal: AbortSignal) => {
    await clock.sleep(ms, signal);
    signal.throwIfAborted();
  };
  /** Far longer than anyone waits. */
  const silence = (signal: AbortSignal) => wait(3600_000, signal);

  const model: Model = {
    async stream({ run, steps, soFar, toolsAllowed, signal }, onText): Promise<ModelOutput> {
      const plan = planOf(run.id, seed);
      const turn = steps.filter(({ kind }) => kind === "model").length;
      const round = toolsAllowed ? plan.rounds[turn] : undefined;
      const whole = round?.text ?? plan.answer;
      const call: Call = { runId: run.id, worker: worker.name, at: clock.now(), step: `model ${turn}`, soFar, whole };
      calls.push(call);
      let toolCalls = round?.calls ?? [];
      let rest = whole.startsWith(soFar) ? whole.slice(soFar.length) : whole;
      if (soFar && faults.chance(0.4)) {
        const way = random.pick(["repeats the end", "starts over", "has nothing to add"] as const);
        const start = soFar.length - random.int(60, 150);
        if (way === "repeats the end" && start > 0) rest = whole.slice(/[\udc00-\udfff]/.test(whole[start]) ? start - 1 : start);
        else if (way === "has nothing to add") [rest, toolCalls] = ["", []];
        else rest = whole;
        faults.count(way === "has nothing to add" ? "model has nothing to add when continuing" : rest === whole ? "model starts over when continuing" : "model repeats the end when continuing");
      }
      await wait(random.int(50, 900), signal);

      const breaks = faults.flaky() ? random.pick(["fails", "goes silent", "stops halfway", "never answers"] as const) : undefined;
      if (breaks) (call.failed = true), note(`the model ${breaks}`);
      if (breaks === "fails" || (breaks === "stops halfway" && rest.length < 2)) {
        faults.count("model fails");
        throw new Error("the model failed");
      }
      const cut = breaks ? random.int(breaks === "stops halfway" ? 1 : 0, Math.max(1, rest.length - 1)) : rest.length;
      const size = random.pick([15, 40, 120]);
      for (let from = 0; from < cut; ) {
        const to = Math.min(cut, from + random.int(1, size));
        onText(rest.slice(from, to)); // may cut an emoji in two
        from = to;
        if (from < cut) await wait(random.int(10, 120), signal);
      }
      if (breaks === "goes silent") {
        faults.count("model goes silent");
        await silence(signal);
      }
      if (breaks === "never answers") {
        faults.count("model never answers, also not when told to stop");
        if (random.chance(0.5)) return never;
        await clock.sleep(random.int(60_500, 75_000));
        faults.count("model goes on after it was given up");
        onText("This comes too late.");
        return { text: whole, toolCalls, model: "simulated" };
      }
      if (breaks) {
        faults.count("model stops halfway");
        throw new Error("the model stopped without a finish");
      }
      call.lastPieceWithEnd = random.chance(0.6);
      if (!call.lastPieceWithEnd) await wait(random.int(10, 500), signal);
      call.completedAt = clock.now();
      return { text: rest, toolCalls, model: "simulated" };
    },
  };

  const tool = (effect: Tool["effect"], answer: (args: any, userId: string) => Promise<unknown>): Tool => ({
    effect,
    label: () => "Working",
    async run(args, { run, signal }) {
      const id = (args.q ?? String(args.note).slice(run.id.length + 1)) as string;
      calls.push({ runId: run.id, worker: worker.name, at: clock.now(), step: id });
      const breaks = faults.flaky(0.5) ? random.pick(["fails", "goes silent", "never answers"] as const) : undefined;
      await wait(random.int(20, 1500), signal);
      if (breaks) faults.count(breaks === "never answers" ? "tool never answers, also not when told to stop" : `tool ${breaks}`), note(`the tool ${id} ${breaks}`);
      if (breaks === "goes silent") await silence(signal);
      if (breaks === "never answers") return never;
      if (breaks) throw new Error("the tool failed");
      return { result: await answer(args, run.userId) };
    },
  });
  return {
    db: worker.db,
    clock,
    model,
    tools: {
      look: tool("read", async ({ q }) => ({ found: q })),
      remember: tool("own-data", async ({ note }, userId) => {
        if (!memoryApart) return { remember: note };
        await worker.db.query(`INSERT INTO "Memory" ("userId", text) VALUES ($1::text, $2::text)`, [userId, note]);
        return { remember: note };
      }),
    },
    opening: async (run) => {
      const { opening } = planOf(run.id, seed);
      if (faults.flaky(0.5)) return faults.count("first tool calls never come"), never;
      if (!opening.length || !faults.chance(0.3)) return opening;
      faults.count("first tool calls differ when asked again");
      return [];
    },
    maxToolRounds: () => 2,
    describeFailure: () => "Something went wrong. Please try again.",
  };
}

/**
 * The engine has no tool yet that changes a person's own data. This is the statement such a tool needs: the engine's own
 * statement for finishing a step, with the memory saved in it.
 */
export const withMemory = (sql: string) => sql.replace("added AS (", `memory AS (
       INSERT INTO "Memory" ("userId", text) SELECT r."userId", $6::jsonb->'result'->>'remember' FROM mine, "Run" r WHERE r.id = mine.id AND $6::jsonb->'result'->>'remember' IS NOT NULL
     ), added AS (`);
