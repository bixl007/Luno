// The engine put together with this app's database, models and tools.
import { setTimeout as wait } from "node:timers/promises";
import { describeFailure, createModel, maxToolRounds } from "@/lib/ai/model";
import { createOpening, createTools, finish } from "@/lib/ai/tools";
import { db } from "@/lib/db/sql";
import { execute } from "@/lib/engine/execute";
import { followRun } from "@/lib/engine/reader";
import type { Clock, EngineDeps } from "@/lib/engine/types";
import { withTimeLimit } from "@/lib/engine/writer";
import { errorSummary } from "@/lib/errorSummary";

const clock: Clock = { now: Date.now, sleep: (ms, signal) => wait(ms, undefined, { signal }).catch(() => {}) };
// The engine limits its own queries. These are not among them, and one without an answer would hold up Stop and the hand-over.
const limited = withTimeLimit({ db, clock });

const deps: EngineDeps = {
  db,
  clock,
  model: createModel({ db: limited }),
  tools: createTools({ db: limited }),
  opening: createOpening({ db: limited }),
  maxToolRounds,
  describeFailure,
  log: (what, error) => console.error(what, errorSummary(error)),
  finish,
};

/** Works on a run until it ends or this server's time is up, unless another worker has it. `startedAt` is when this request came in. Never rejects. */
export async function work(runId: string, startedAt: number): Promise<void> {
  try {
    await execute(runId, deps, { startedAt });
  } catch (error) {
    console.error(`Work on run ${runId} failed:`, errorSummary(error));
  }
}

/** The events of a run after number `after`, as they are written. */
export const follow = (runId: string, after: number, options: Parameters<typeof followRun>[3]) => followRun(runId, after, deps, options);
