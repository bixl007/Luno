import { setTimeout as wait } from "node:timers/promises";
import { db as app } from "@/lib/db/sql";
import type { Clock } from "@/lib/engine/types";
import { withTimeLimit } from "@/lib/engine/writer";

export const clock: Clock = { now: Date.now, sleep: (ms, signal) => wait(ms, undefined, { signal }).catch(() => {}) };

/** The app's database, for the Lab's own queries: one that gets no answer fails instead of holding up a page or a run. */
export const db = withTimeLimit({ db: app, clock });
