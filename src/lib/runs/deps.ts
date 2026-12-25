// The engine put together with this app's database, models and tools.
import { setTimeout as wait } from "node:timers/promises";
import { describeFailure, createModel, maxToolRounds } from "@/lib/ai/model";
import { createOpening, tools } from "@/lib/ai/tools";
import { db } from "@/lib/db/sql";
import { execute } from "@/lib/engine/execute";
import { followRun } from "@/lib/engine/reader";
import type { EngineDeps } from "@/lib/engine/types";
import { errorSummary } from "@/lib/errorSummary";

const deps: EngineDeps = {
  db,
  clock: { now: Date.now, sleep: (ms, signal) => wait(ms, undefined, { signal }).catch(() => {}) },
  model: createModel({ db }),
  tools,
  opening: createOpening({ db }),
  maxToolRounds,
  describeFailure,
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
