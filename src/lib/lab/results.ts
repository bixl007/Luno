import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** What the crash simulator writes about its last large run. */
export type Results = {
  /** ISO time of the run. */
  date: string;
  commit: string;
  /** Whether there were uncommitted changes. */
  dirty: boolean;
  seeds: number;
  runs: number;
  /** How often one of the rules that must always hold was broken. */
  violations: number;
  resets: number;
  takeovers: number;
  /** How often each kind of failure happened, by its name. */
  faults: Record<string, number>;
  /** Bugs put into a copy of the engine on purpose, and whether the simulator noticed. */
  bugs?: { found: boolean }[];
};

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

/** The simulator's result file. Null when there is none, when a part is missing, or when it lists reasons why its run proves nothing. */
export async function readResults(file = join(process.cwd(), "src/data/sim-results.json")): Promise<Results | null> {
  try {
    const found: Results & { kind: string; problems: unknown[] } = JSON.parse(await readFile(file, "utf8"));
    if (found.kind !== "simulated" || found.problems.length > 0 || !(found.bugs ?? []).every((bug) => typeof bug.found === "boolean")) return null;
    const counts = [found.seeds, found.runs, found.violations, found.resets, found.takeovers, ...Object.values(found.faults)];
    return counts.every(isCount) && Date.parse(found.date) > 0 && typeof found.commit === "string" && typeof found.dirty === "boolean" ? found : null;
  } catch {
    return null;
  }
}
