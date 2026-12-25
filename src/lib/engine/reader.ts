import { readEvents } from "./store";
import type { EngineDeps, RunEvent } from "./types";

const POLL_MS = 250;
const WAITING_POLL_MS = 1000;

/**
 * The events of a run after number `after`, as they are saved, up to and including its `end`. It also ends when the run
 * is deleted or `signal` is aborted, and throws when the database does; the caller starts again after the last number.
 *
 * `onClaimable` is called each time the run is seen without a worker, so more than once if nobody takes it. It should
 * start `execute` and not wait for it.
 */
export async function* followRun(
  runId: string,
  after: number,
  { db, clock }: Pick<EngineDeps, "db" | "clock">,
  { signal, onClaimable }: { signal: AbortSignal; onClaimable(): void },
): AsyncGenerator<RunEvent> {
  while (!signal.aborted) {
    const log = await readEvents(db, runId, after);
    if (!log) return;
    for (const event of log.events) {
      yield event;
      after = event.seq;
    }
    if (["done", "failed", "stopped"].includes(log.status)) return;
    if (log.claimable) onClaimable();
    await clock.sleep(log.status === "waiting" ? WAITING_POLL_MS : POLL_MS, signal);
  }
}
