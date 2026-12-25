import { setImmediate as turn } from "node:timers/promises";
import type { Clock, Db, EngineDeps, Model, ModelOutput, ModelRequest, Tool, ToolCall } from "@/lib/engine/types";
import type { createTestDb } from "./pglite";

export const NOON = Date.parse("2026-01-01T12:00:00Z");

/**
 * One clock for the engine and its database. Time stands still while anything works and jumps to the next sleeper when
 * nothing does, so a test of minutes takes milliseconds and always happens in the same order.
 */
export async function createWorld(pg: Awaited<ReturnType<typeof createTestDb>>) {
  await pg.exec(`CREATE OR REPLACE FUNCTION engine_now() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$ SELECT current_setting('test.now')::timestamptz $$`);
  let now = NOON;
  let queries = 0;
  const sleepers = new Set<{ at: number; wake: () => void }>();

  const clock: Clock = {
    now: () => now,
    sleep: (ms, signal) =>
      new Promise((resolve) => {
        if (signal?.aborted) return resolve();
        const sleeper = { at: now + Math.max(0, ms), wake: () => (sleepers.delete(sleeper), resolve()) };
        sleepers.add(sleeper);
        signal?.addEventListener("abort", sleeper.wake, { once: true });
      }),
  };
  const db: Db = {
    query: async (sql, params) => {
      queries++;
      try {
        await pg.query(`SELECT set_config('test.now', $1, false)`, [new Date(now).toISOString()]);
        return await pg.query<any>(sql, params);
      } finally {
        queries--;
      }
    },
  };
  const quiet = async () => {
    for (let calm = 0; calm < 4; calm = queries ? 0 : calm + 1) await turn();
  };
  /** Lets time pass until `work` is done. */
  async function until<T>(work: Promise<T>): Promise<T> {
    let done = false;
    const mark = () => void (done = true);
    work.then(mark, mark);
    for (;;) {
      await quiet();
      if (done) return work;
      const next = Math.min(...[...sleepers].map((s) => s.at));
      if (next === Infinity) throw new Error("everything waits and nobody sleeps");
      if (next > NOON + 3 * 3600_000) throw new Error("still not done after three hours");
      now = Math.max(now, next);
      for (const sleeper of [...sleepers]) if (sleeper.at <= now) sleeper.wake();
    }
  }
  return {
    clock,
    db,
    until,
    pass: (ms: number) => until(clock.sleep(ms)),
    reset: () => {
      now = NOON;
      sleepers.clear();
    },
    /** What is still going on, for "nothing keeps running". */
    busy: async () => (await quiet(), { sleepers: sleepers.size, queries }),
  };
}

export type Fault = "refused" | "answer lost" | "dies before" | "dies after" | "is slow" | "freezes" | number | (() => Promise<unknown>);

/**
 * A database and a clock for one worker, that go wrong at its `at`-th query (from 1). A dead worker never hears back,
 * a frozen one does nothing at all for 30 seconds, and a slow query takes 30 seconds while the worker goes on.
 * A number is a connection that drops while its statement goes on in the database and lands that many ms later.
 * A function is something that happens just before that query.
 */
export function faulty({ db, clock }: { db: Db; clock: Clock }, fault?: Fault, at = 0) {
  const never = new Promise<never>(() => {});
  const worker = { calls: 0, dead: false, thawed: undefined as Promise<void> | undefined, texts: [] as string[], late: Promise.resolve() as Promise<any> };
  return Object.assign(worker, {
    clock: { now: clock.now, sleep: (ms, signal) => (worker.dead ? never : clock.sleep(ms, signal).then(() => (worker.dead ? never : worker.thawed))) } as Clock,
    db: {
      query: async (sql, params) => {
        if (worker.dead) return never;
        worker.texts.push(sql);
        const hit = ++worker.calls === at;
        if (hit && fault === "refused") throw new Error("the database refused the call");
        if (hit && fault === "dies before") return (worker.dead = true), never;
        if (hit && typeof fault === "number") {
          worker.late = clock.sleep(fault).then(() => db.query(sql, params));
          throw new Error("the connection was lost");
        }
        if (hit && typeof fault === "function") await fault();
        if (hit && fault === "is slow") return worker.late = clock.sleep(30_000).then(() => db.query<any>(sql, params));
        if (hit && fault === "freezes") worker.thawed = clock.sleep(30_000);
        await worker.thawed;
        const rows = await db.query<any>(sql, params);
        if (worker.dead) return never;
        if (hit && fault === "answer lost") throw new Error("the connection was lost");
        if (hit && fault === "dies after") return (worker.dead = true), never;
        return rows;
      },
    } as Db,
  });
}

/** What a scripted model does in one call: writes text, waits (ms), fails, or ends with tool calls. */
export type Act = string | number | Error | { calls: [name: string, args: Record<string, unknown>][] };

/** A model that plays one script for each call and records what it was asked. It obeys the abort signal. */
export function scripted(clock: Clock, scripts: Act[][]) {
  const requests: (Omit<ModelRequest, "run" | "signal"> & { signal: AbortSignal })[] = [];
  const model: Model = {
    stream: async ({ steps, soFar, toolsAllowed, signal }, onText) => {
      requests.push({ steps: structuredClone(steps), soFar, toolsAllowed, signal });
      const script = scripts[requests.length - 1];
      if (!script) throw new Error("the model was called more often than expected");
      let text = "";
      let toolCalls: ToolCall[] = [];
      for (const act of script) {
        if (typeof act === "number") await clock.sleep(act, signal);
        signal.throwIfAborted();
        if (act instanceof Error) throw act;
        if (typeof act === "string") onText(((text += act), act));
        else if (typeof act === "object") toolCalls = act.calls.map(([name, args], i) => ({ id: `call-${i}`, name, args }));
      }
      return { text, toolCalls, model: "scripted", ...(toolCalls.length ? { raw: ["as it came"] } : {}) } satisfies ModelOutput;
    },
  };
  return { model, requests };
}

/** A tool that takes `ms` and answers with `answer`. It obeys the abort signal and counts its runs. */
export function slowTool(clock: Clock, ms: number, answer: (args: Record<string, unknown>) => ReturnType<Tool["run"]>) {
  const runs: Record<string, unknown>[] = [];
  const tool: Tool = {
    effect: "read",
    label: (args) => `Looking up ${args.q}`,
    run: async (args, { signal }) => {
      runs.push(args);
      await clock.sleep(ms, signal);
      signal.throwIfAborted();
      return answer(args);
    },
  };
  return { tool, runs };
}

export const depsWith = (worker: { db: Db; clock: Clock }, more: Partial<EngineDeps> & Pick<EngineDeps, "model">): EngineDeps => ({
  db: worker.db,
  clock: worker.clock,
  tools: {},
  opening: async () => [],
  maxToolRounds: () => 2,
  describeFailure: () => "Something went wrong. Please try again.",
  ...more,
});
