import type { Random } from "./random";
import type { Process } from "./scheduler";

/** Everything that can go wrong. A large run in which one of these never happened does not count. */
export const FAULTS = [
  "worker dies before a write",
  "worker dies after a write succeeded",
  "answer to a successful write is lost",
  "write lands after its connection was lost",
  "worker freezes past its lease, then writes",
  "replaced worker writes before the new one's first write",
  "database refuses a call",
  "query never answers",
  "reader's query never answers",
  "worker runs out of time",
  "model fails",
  "model goes silent",
  "model never answers, also not when told to stop",
  "model goes on after it was given up",
  "model stops halfway",
  "model repeats the end when continuing",
  "model starts over when continuing",
  "model has nothing to add when continuing",
  "tool fails",
  "tool goes silent",
  "tool never answers, also not when told to stop",
  "first tool calls never come",
  "first tool calls differ when asked again",
  "browser never returns a result",
  "browser returns a result about when the wait ends",
  "reader disconnects",
  "second tab",
  "same send twice",
  "stop",
  "chat deleted",
  "send lands after its chat was deleted",
] as const;
export type FaultKind = (typeof FAULTS)[number];

/** What a statement does. `null` only reads. */
export type WriteKind = "create" | "claim" | "start step" | "finish step" | "finish run" | "text" | "renew" | "release" | "stop" | "delete" | "memory" | "page result";

export function kindOf(sql: string, params: unknown[] = []): WriteKind | null {
  if (sql.includes(`INSERT INTO "Run" (`)) return "create"; // also copies steps
  if (sql.includes("r.status = 'waiting'")) return "page result";
  if (sql.includes("answer AS (")) return "finish run";
  if (sql.includes(`INSERT INTO "RunStep"`)) return "start step";
  if (sql.includes(`UPDATE "RunStep"`)) return "finish step";
  if (sql.includes(`INSERT INTO "RunEvent"`)) return params[3] === "[]" ? "renew" : "text";
  if (sql.includes("epoch = epoch")) return "claim";
  if (sql.includes(`SET status = 'queued'`)) return "release";
  if (sql.includes(`"stopRequested" = true`)) return "stop";
  if (sql.startsWith(`DELETE FROM "Chat"`)) return "delete";
  if (sql.startsWith(`INSERT INTO "Memory"`)) return "memory";
  if (/\b(UPDATE|INSERT|DELETE)\b(?! OF)/.test(sql)) throw new Error(`The simulator does not know this statement: ${sql.slice(0, 80)}`);
  return null;
}

export type DatabaseFault = "dies before" | "dies after" | "answer lost" | "lands late" | "freezes" | "refused" | "outage" | "never answers";
const DATABASE_FAULTS: DatabaseFault[] = ["dies before", "dies after", "answer lost", "lands late", "freezes", "refused", "outage", "never answers"];
const TARGETS = ["claim", "claim", "start step", "finish step", "finish step", "finish run", "finish run", "finish run", "text", "text", "renew", "create", "create", "release", "page result"] as const;

/** Decides what breaks, until the failures stop at `healAt`. */
export function createFaults(random: Random, now: () => number, healAt: number) {
  const counts: Partial<Record<FaultKind, number>> = {};
  const rate = random.pick([0, 0.02, 0.05, 0.08]);
  const flaky = random.pick([0, 0.1, 0.25, 0.4]);
  // Rare moments, such as the write that ends a run, are aimed at: the n-th write of one kind breaks in one way.
  const aims: { kind: WriteKind; nth: number; fault: DatabaseFault }[] = Array.from({ length: random.pick([0, 1, 2, 3]) }, () => ({ kind: random.pick(TARGETS), nth: random.pick([1, 1, 1, 2, 2, 3]), fault: random.pick(DATABASE_FAULTS) }));
  // A worker that freezes in the middle of an answer, to wake while the next one takes over.
  if (random.chance(0.25)) aims.push({ kind: random.pick(["text", "start step", "finish step"]), nth: random.int(1, 5), fault: "freezes" });
  const met = new Map<WriteKind, number>();
  let outageUntil = 0;
  const active = () => now() < healAt;

  return {
    counts,
    active,
    /** Whether the database refuses everything at the moment. */
    outage: () => active() && now() < outageUntil,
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
      if (!kind && fault !== undefined && fault !== "outage" && fault !== "never answers") fault = "refused";
      if (fault === "outage") {
        outageUntil = now() + random.int(500, 30_000);
        return "refused";
      }
      return fault;
    },
    /** Often just longer than a lease, so that it wakes while another worker takes over. */
    freeze: () => (random.chance(0.4) ? random.int(7800, 9500) : random.int(8000, 45_000)),
  };
}
export type Faults = ReturnType<typeof createFaults>;
