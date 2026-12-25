import type { Clock } from "@/lib/engine/types";
import type { Random } from "./random";

export const START = Date.parse("2026-01-01T12:00:00Z");

/** A server process. When it dies, everything in it stops at once; while it is frozen, nothing in it moves. */
export class Process {
  dead = false;
  frozenUntil = 0;
  private mourners: (() => void)[] = [];
  constructor(
    readonly name: string,
    readonly startedAt: number,
  ) {}
  onDeath(tell: () => void) {
    this.mourners.push(tell);
  }
  kill() {
    if (this.dead) return;
    this.dead = true;
    for (const tell of this.mourners) tell();
  }
}

/** Resolves when every promise that can go on has done so: ticks that are asked for in a microtask run after all of those. */
const quiet = () => new Promise<void>((resolve) => process.nextTick(resolve));

export type Item = { at: number; owner: Process | null; what: string; run: () => unknown };

/**
 * Owns every wait. Nothing in a simulated world goes on by itself: each sleep, database call and message is an item
 * here, one item runs at a time, and the next one starts when all that followed from the last one has come to rest.
 * An item belongs to the process it happens in; null is the world outside: browsers, the network and the database.
 */
export function createScheduler(random: Random) {
  let now = START;
  const items: Item[] = [];

  function post(owner: Process | null, delay: number, what: string, run: () => unknown): Item {
    const item = { at: now + delay, owner, what, run };
    items.push(item);
    return item;
  }

  function next(): Item | undefined {
    for (;;) {
      for (let i = items.length - 1; i >= 0; i--) if (items[i].owner?.dead) items.splice(i, 1);
      if (!items.length) return;
      const first = Math.min(...items.map((item) => item.at));
      const item = random.pick(items.filter(({ at }) => at === first));
      if (!item.owner || item.owner.frozenUntil <= first) return item;
      item.at = item.owner.frozenUntil + random.int(0, 20);
    }
  }

  return {
    now: () => now,
    post,
    /** Wakes a frozen process earlier or later, with `item` as the first thing it does. */
    wake(process: Process, item: Item, delay: number) {
      item.at = process.frozenUntil = now + delay;
    },
    clockOf: (owner: Process | null): Clock => ({
      now: () => now,
      sleep: (ms, signal) =>
        new Promise((resolve) => {
          if (signal?.aborted) return resolve();
          const item = post(owner, Math.max(0, Math.ceil(ms)) + random.int(0, 15), "wakes", () => {
            signal?.removeEventListener("abort", early);
            resolve();
          });
          const early = () => {
            const place = items.indexOf(item);
            if (place >= 0) items.splice(place, 1);
            resolve();
          };
          signal?.addEventListener("abort", early, { once: true });
        }),
    }),
    /** Runs until nothing is left to do, or until `limit`. Returns what was still waiting then. */
    async run(limit: number): Promise<string[]> {
      for (let item = next(); item; item = next()) {
        if (item.at > limit) return items.map(({ owner, what }) => (owner ? `${owner.name} ${what}` : what));
        items.splice(items.indexOf(item), 1);
        now = Math.max(now, item.at);
        await item.run();
        await quiet();
      }
      return [];
    },
  };
}
