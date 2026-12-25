import type { Random } from "./random";
import type { Process } from "./scheduler";

/** Everything that can go wrong. A large run in which one of these never happened does not count. */
export const FAULTS = [
  "worker dies before a write",
  "worker dies after a write succeeded",
  "answer to a successful write is lost",
  "write lands after its connection was lost",
  "worker freezes past its lease, then writes",
  "database refuses a call",
  "worker runs out of time",
  "model fails",
  "model goes silent",
  "model stops halfway",
  "model repeats the end when continuing",
  "model starts over when continuing",
  "model has nothing to add when continuing",
  "tool fails",
  "tool goes silent",
  "browser never returns a result",
  "reader disconnects",
  "second tab",
  "same send twice",
  "stop",
  "chat deleted",
] as const;
export type FaultKind = (typeof FAULTS)[number];

/** What a statement does. `null` only reads. */
export type WriteKind = "create" | "claim" | "start step" | "finish step" | "finish run" | "text" | "renew" | "release" | "stop" | "delete" | "memory";

export function kindOf(sql: string, params: unknown[] = []): WriteKind | null {
  if (sql.includes("answer AS (")) return "finish run";
  if (sql.includes(`INSERT INTO "RunStep"`)) return "start step";
  if (sql.includes(`UPDATE "RunStep"`)) return "finish step";
  if (sql.includes(`INSERT INTO "RunEvent"`)) return params[3] === "[]" ? "renew" : "text";
  if (sql.includes("epoch = epoch")) return "claim";
  if (sql.includes(`SET status = 'queued'`)) return "release";
  if (sql.includes(`INSERT INTO "Run"`)) return "create";
  if (sql.includes(`"stopRequested" = true`)) return "stop";
  if (sql.startsWith(`DELETE FROM "Chat"`)) return "delete";
  if (sql.startsWith(`INSERT INTO "Memory"`)) return "memory";
  if (/\b(UPDATE|INSERT|DELETE)\b(?! OF)/.test(sql)) throw new Error(`The simulator does not know this statement: ${sql.slice(0, 80)}`);
  return null;
}

export type DatabaseFault = "dies before" | "dies after" | "answer lost" | "lands late" | "freezes" | "refused" | "outage" | "pauses";
const DATABASE_FAULTS: DatabaseFault[] = ["dies before", "dies after", "answer lost", "lands late", "freezes", "refused", "outage", "pauses"];
const TARGETS = ["claim", "claim", "start step", "finish step", "finish step", "finish run", "finish run", "finish run", "text", "text", "renew", "create", "release"] as const;

/** Decides what breaks, until the failures stop at `healAt`. */
export function createFaults(random: Random, now: () => number, healAt: number) {
  const counts: Partial<Record<FaultKind, number>> = {};
  const rate = random.pick([0, 0.02, 0.05, 0.08]);
  const flaky = random.pick([0, 0.1, 0.25, 0.4]);
  // Rare moments, such as the write that ends a run, are aimed at: the n-th write of one kind breaks in one way.
  const aims = Array.from({ length: random.pick([0, 1, 2, 3]) }, () => ({ kind: random.pick(TARGETS), nth: random.pick([1, 1, 1, 2, 2, 3]), fault: random.pick(DATABASE_FAULTS) }));
  const met = new Map<WriteKind, number>();
  let outageUntil = 0;
  const active = () => now() < healAt;

  return {
    counts,
    active,
    count: (kind: FaultKind) => void (counts[kind] = (counts[kind] ?? 0) + 1),
    /** Whether something of the kind that people, tools and models do happens now. */
    chance: (p: number) => active() && random.chance(p),
    flaky: (more = 1) => active() && random.chance(flaky * more),
    database(kind: WriteKind | null, process: Process): DatabaseFault | undefined {
      if (!active()) return;
      if (now() < outageUntil) return "refused";
      const n = kind ? (met.get(kind) ?? 0) + 1 : 0;
      if (kind) met.set(kind, n);
      let fault = aims.find((aim) => aim.kind === kind && aim.nth === n)?.fault ?? (random.chance(kind ? rate : rate / 10) ? random.pick(DATABASE_FAULTS) : undefined);
      if (!kind && fault !== undefined && fault !== "outage") fault = "refused";
      if (fault === "outage") {
        outageUntil = now() + random.int(500, 30_000);
        return "refused";
      }
      return fault;
    },
    /** Often just longer than a lease, so that it wakes while another worker takes over. */
    freeze: () => (random.chance(0.7) ? random.int(7800, 9500) : random.int(1000, 45_000)),
  };
}
export type Faults = ReturnType<typeof createFaults>;
