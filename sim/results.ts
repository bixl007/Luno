import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { FAULTS, type FaultKind } from "./faults";
import { RULES, type Violation } from "./rules";

/** What one run of the simulator, or of the test with real processes, measured. The format is described in okf/engine/simulator.md. */
export type Results = {
  kind: "simulated" | "real processes";
  date: string;
  commit: string;
  dirty: boolean;
  seeds: number;
  /** The first seed. */
  from: number;
  runs: number;
  /** How the runs that were not deleted ended. */
  endings: Record<string, number>;
  /** Statements sent to the database. */
  statements: number;
  violations: number;
  resets: number;
  takeovers: number;
  faults: Record<string, number>;
  rules: { rule: string; checked: number; violations: number }[];
  /** Seeds that were run twice, and how many of them went differently the second time. */
  replayed: number;
  different: number;
  seconds: number;
  /** Deliberate bugs, the rule each one has to break, and after how many seeds it did. */
  bugs?: { bug: string; rule: string; found: boolean; seeds: number }[];
  /** The first violations, with the seed that shows them. */
  examples: { seed: number; rule: number; what: string }[];
  /** Why this run proves nothing, although it may have found no violation. */
  problems: string[];
  notes: string[];
};
export type Total = Pick<Results, "seeds" | "runs" | "endings" | "statements" | "resets" | "takeovers" | "faults" | "replayed" | "different" | "examples"> & { checked: number[]; broken: number[] };

export const emptyTotal = (kinds: readonly string[] = FAULTS): Total => ({
  seeds: 0, runs: 0, endings: { done: 0, failed: 0, stopped: 0 }, statements: 0, resets: 0, takeovers: 0, faults: Object.fromEntries(kinds.map((kind) => [kind, 0])),
  replayed: 0, different: 0, examples: [], checked: RULES.map(() => 0), broken: RULES.map(() => 0),
});

export type One = Pick<Total, "runs" | "endings" | "resets" | "takeovers" | "checked"> & { seed: number; statements: number; faults: Partial<Record<FaultKind | string, number>>; violations: Violation[] };
export function addSeed(total: Total, one: One) {
  total.seeds++;
  for (const key of ["runs", "statements", "resets", "takeovers"] as const) total[key] += one[key];
  for (const [status, n] of Object.entries(one.endings)) total.endings[status] += n;
  for (const [kind, n] of Object.entries(one.faults)) total.faults[kind] += n!;
  one.checked.forEach((n, i) => (total.checked[i] += n));
  for (const { rule, what } of one.violations) {
    total.broken[rule - 1]++;
    if (total.examples.length < 20) total.examples.push({ seed: one.seed, rule, what });
  }
}

export function merge(totals: Total[]): Total {
  const all = emptyTotal(Object.keys(totals[0].faults));
  for (const one of totals) {
    for (const key of ["seeds", "runs", "statements", "resets", "takeovers", "replayed", "different"] as const) all[key] += one[key];
    for (const status in one.endings) all.endings[status] += one.endings[status];
    for (const kind in one.faults) all.faults[kind] += one.faults[kind];
    one.checked.forEach((n, i) => (all.checked[i] += n));
    one.broken.forEach((n, i) => (all.broken[i] += n));
    all.examples.push(...one.examples);
  }
  all.examples = all.examples.sort((a, b) => a.seed - b.seed).slice(0, 20);
  return all;
}

/** A run counts only if everything that should be tried was tried, and it was the same when repeated. */
export function problemsOf(total: Total): string[] {
  return [
    ...Object.entries(total.faults).filter(([, n]) => !n).map(([kind]) => `This never happened: ${kind}`),
    ...RULES.filter((_, i) => !total.checked[i]).map((rule) => `Nothing was checked for this rule: ${rule}`),
    ...(total.different ? [`${total.different} seeds went differently when they were run again`] : []),
  ];
}

/** Writes the result file and prints it. The process fails when a rule was broken or the run proves nothing. */
export function publish(file: string, kind: Results["kind"], total: Total, from: number, seconds: number, notes: string[], bugs?: Results["bugs"]) {
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const { checked, broken, examples, ...counts } = total;
  const results: Results = {
    kind,
    date: new Date().toISOString(),
    commit: git("rev-parse", "HEAD"),
    dirty: git("status", "--porcelain", "--", ".", ":!src/data/sim-*.json") !== "",
    from,
    ...counts,
    violations: broken.reduce((a, b) => a + b, 0),
    rules: RULES.map((rule, i) => ({ rule, checked: checked[i], violations: broken[i] })),
    seconds: Math.round(seconds),
    ...(bugs && { bugs }),
    examples,
    problems: [...problemsOf(total), ...(bugs ?? []).filter(({ found }) => !found).map(({ bug }) => `This deliberate bug was not found: ${bug}`)],
    notes,
  };
  const text = `${JSON.stringify(results, null, 2)}\n`;
  console.log(text);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  if (results.violations || results.problems.length) process.exitCode = 1;
}
