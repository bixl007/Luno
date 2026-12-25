// The engine as the Crash Lab runs it: the same worker as everywhere, given a database that can tell it to crash.
import { randomBytes } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { createModel, describeFailure } from "@/lib/ai/model";
import { db } from "@/lib/db/sql";
import { HELD_CHARACTERS } from "@/lib/engine/continuation";
import { execute } from "@/lib/engine/execute";
import type { Clock, Db, Model } from "@/lib/engine/types";
import { errorSummary } from "@/lib/errorSummary";
import type { CrashMode } from "./config";
import { STAND_IN_ANSWERS } from "./questions";

// An answer lasts about 25 seconds at this speed. Fast models would be done before anyone could press the button.
const PACE = { characters: 6, ms: 100 };

/**
 * Passes a model's text on at reading speed. The start of a continuation is passed on as it comes: the engine holds it
 * back until it can join it to the saved text, so slowing it down would add seconds to every recovery.
 */
export const paced = (model: Model, clock: Clock): Model => ({
  stream: async (request, onText) => {
    let text = "";
    let ended = false;
    let quick = request.soFar ? HELD_CHARACTERS : 0;
    const output = model.stream(request, (piece) => void (text += piece)).finally(() => (ended = true));
    output.catch(() => {}); // reported below, after the text that came before it
    while (text || !ended) {
      await clock.sleep(PACE.ms, request.signal);
      request.signal.throwIfAborted();
      const size = Math.min(text.length, Math.max(quick, PACE.characters));
      quick -= size;
      if (size) onText(text.slice(0, size));
      text = text.slice(size);
    }
    return output;
  },
});

/** Writes a fixed answer, and goes on from where an earlier worker stopped. */
const standIn = (answer: string): Model => ({
  stream: async ({ soFar }, onText) => {
    const text = answer.startsWith(soFar) ? answer.slice(soFar.length) : answer;
    onText(text);
    return { text, toolCalls: [], model: "stand-in" };
  },
});

/**
 * The database as a worker of the Lab sees it. Before each of its writes, all of which name the run and the worker's
 * epoch, it notes which process has the run and looks whether this worker was told to crash. If so, it notes the time,
 * calls `crash`, and never lets the worker hear or write anything again.
 */
const crashable = (db: Db, name: string, crash: () => void): Db => {
  const never = new Promise<never>(() => {});
  let crashed = false;
  return {
    query: async (sql, params = []) => {
      if (crashed) return never;
      const [runId, epoch] = params;
      if (typeof epoch === "number" && !/^\s*SELECT/.test(sql)) {
        const [told] = await db.query<{ crash: boolean | null }>(
          `UPDATE "LabRun" SET workers = workers || jsonb_build_object($2::int::text, $3::text), "crashedAt" = CASE "crashEpoch" WHEN $2::int THEN engine_now() ELSE "crashedAt" END
           WHERE "runId" = $1::text AND ("crashEpoch" = $2::int OR workers->($2::int::text) IS NULL) RETURNING "crashEpoch" = $2::int AS crash`,
          [runId, epoch, name],
        );
        if (told?.crash) {
          crashed = true;
          crash();
          return never;
        }
      }
      return db.query(sql, params);
    },
  };
};

/** A name this process gives itself. Process numbers mean nothing on a host with many machines. */
const names = globalThis as { labProcess?: string };
names.labProcess ??= randomBytes(3).toString("hex");

const here = {
  db,
  clock: { now: Date.now, sleep: (ms, signal) => wait(ms, undefined, { signal }).catch(() => {}) } as Clock,
  name: names.labProcess,
  end: (): void => process.exit(1),
};

/** Works on a run of the Lab, if it needs a worker, until it ends, is handed over or is told to crash. Never rejects. */
export async function workOnLabRun(runId: string, startedAt: number, { db, clock, name, end } = here): Promise<void> {
  try {
    const [lab] = await db.query<{ question: number; standIn: boolean; crashMode: CrashMode }>(`SELECT question, "standIn", "crashMode" FROM "LabRun" WHERE "runId" = $1::text`, [runId]);
    if (!lab) return;
    const crashed = new AbortController();
    const crash = () => {
      if (lab.crashMode === "exit") end();
      crashed.abort();
    };
    const model = paced(lab.standIn ? standIn(STAND_IN_ANSWERS[lab.question]) : createModel({ db }), clock);
    const work = execute(
      runId,
      {
        db: crashable(db, name, crash),
        clock,
        model: { stream: (request, onText) => model.stream({ ...request, signal: AbortSignal.any([request.signal, crashed.signal]) }, onText) },
        tools: {},
        opening: async () => [],
        maxToolRounds: () => 0,
        describeFailure,
      },
      { startedAt },
    );
    // A halted worker never finishes, and the server must not wait for it.
    await Promise.race([work, new Promise<void>((resolve) => crashed.signal.addEventListener("abort", () => resolve()))]);
  } catch (error) {
    console.error(`Work on Lab run ${runId} failed:`, errorSummary(error));
  }
}
