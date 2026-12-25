import { append, loadRun, type Position, type Progress, type Written } from "./store";
import type { Db, EngineDeps, RunEventBody, RunRow } from "./types";

/** How long text is collected before it is saved, and so shown. */
const COLLECT_MS = 200;
const RENEW_MS = 2000;
const RETRY_MS = 250;
/** How long a worker tries to reach the database. After that the run is left to another one. */
const PATIENCE_MS = 20_000;

/**
 * How long a query may take. When a write gets no answer but the database answers again, there is time to send it once
 * more before the lease of 8 seconds runs out. When the next query gets none either, the run may be taken over.
 */
export const ANSWER_MS = 5000;

/** The worker no longer has the run, or cannot know: it must stop at once and write nothing more. */
class RunLost extends Error {}

/**
 * A database whose queries fail when no answer comes in time, or when `signal` is aborted. What such a query did, or
 * still does, is not known.
 */
export const withTimeLimit = ({ db, clock }: Pick<EngineDeps, "db" | "clock">, signal?: AbortSignal): Db => ({
  query: async (sql, params) => {
    const answered = new AbortController();
    const timeOut = async () => {
      await clock.sleep(ANSWER_MS, signal ? AbortSignal.any([answered.signal, signal]) : answered.signal);
      throw new Error("The database did not answer in time");
    };
    try {
      return await Promise.race([db.query<any>(sql, params), timeOut()]);
    } finally {
      answered.abort();
    }
  },
});

export type Writer = ReturnType<typeof createWriter>;

/**
 * Everything one worker saves about the run it claimed. There is one write at a time. While it is open it saves the
 * text it is given about every 200 ms and renews the lease. `signal` is aborted when the work has to stop: the run was
 * lost, Stop was pressed, or `halt` was called.
 */
export function createWriter(run: RunRow, { db, clock, log: tell }: Pick<EngineDeps, "db" | "clock" | "log">) {
  const at: Position = { runId: run.id, epoch: run.epoch, seq: run.seq };
  /** Every event that is saved. */
  const log: RunEventBody[] = [];
  const work = new AbortController();
  const closed = new AbortController();
  let said: { step: number; text: string } | undefined;
  let lost = false;
  let stopRequested = run.stopRequested;
  let renewedAt = clock.now();
  let queue: Promise<unknown> = Promise.resolve();

  /**
   * Sends one write until it is known to be saved. When the answer is missing or nothing was written, the run tells
   * why. The same write is sent again, never another one: the first try may still be running in the database.
   */
  async function save(size: number, send: (at: Position) => Promise<Partial<Written> | null>): Promise<void> {
    let told = false;
    const failed = (error: unknown) => {
      if (!told) tell?.("Saving failed", error);
      told = true;
      return undefined;
    };
    for (const until = clock.now() + PATIENCE_MS; !lost && clock.now() <= until; await clock.sleep(RETRY_MS)) {
      const sentAt = clock.now();
      let saved = await send(at).catch(failed);
      if (!saved) {
        const now = await loadRun(db, run.id).catch(failed);
        if (now === undefined) continue; // the database cannot be reached
        if (now?.epoch !== at.epoch) break;
        if (size > 0 && now.seq === at.seq + size) saved = now;
        else if (now.status === "running" && now.seq === at.seq) continue;
        else break;
      }
      at.seq = saved.seq ?? at.seq;
      renewedAt = sentAt;
      if (saved.stopRequested && !stopRequested) {
        stopRequested = true;
        work.abort();
      }
      return;
    }
    lost = true;
    work.abort();
    throw new RunLost();
  }

  /**
   * Saves the text collected so far and then `events`, in one statement: `send` may save more with them. `extra` is
   * how many events that statement adds by itself.
   */
  function write<E extends Progress[] = []>(
    events: [...E] = [] as unknown as [...E],
    send: (at: Position, events: [...Progress[], ...E]) => Promise<Partial<Written> | null> = (at, events) => append(db, at, events),
    extra = 0,
  ): Promise<void> {
    const written = queue.then(async () => {
      const text: Progress[] = said ? [{ type: "text", data: said }] : [];
      const batch: [...Progress[], ...E] = [...text, ...events];
      said = undefined;
      await save(batch.length + extra, (at) => send(at, batch));
      log.push(...batch);
    });
    queue = written.catch(() => {});
    return written;
  }

  const beat = (async () => {
    while (!lost) {
      await clock.sleep(COLLECT_MS, closed.signal);
      if (closed.signal.aborted) return;
      if (said || clock.now() - renewedAt >= RENEW_MS) await write().catch(() => {}); // `lost` says so
    }
  })();

  return {
    log,
    signal: work.signal,
    get lost() {
      return lost;
    },
    get stopRequested() {
      return stopRequested;
    },
    /** Adds text to a step. It is saved with the next write. Halves of surrogate pairs and null characters must be gone. */
    say(step: number, text: string) {
      if (text) said = { step, text: (said?.text ?? "") + text };
    },
    write,
    halt: () => work.abort(),
    /** Ends the collecting and renewing, and waits until nothing is being written. */
    async close() {
      closed.abort();
      await beat;
      await queue;
    },
  };
}
