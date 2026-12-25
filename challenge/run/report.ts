import type { Verdict } from "./judge";

/** One reply. */
export type Trial = {
  system: string;
  failure: string;
  round: number;
  person: number;
  /** Characters of the reply on the screen when the failure came. */
  shownBefore: number;
  /** What somebody sees who opens the chat at the very end. */
  end: Verdict;
  /** The whole reply also came to the tab that was open, without loading it again. */
  untouched: boolean;
  /** How often the person had to load the page again by hand. */
  reloads: number;
  /** The longest time without new text after the failure; null when the reply never got to its end. */
  pauseMs: number | null;
  modelCalls: number;
  /** For a pressed Stop: whether it was kept as a true beginning of the reply. Otherwise null. */
  stopped: boolean | null;
};

export type Row = { failure: string; system: string; trials: number; complete: number; untouched: number; lost: number; repeated: number; unfinished: number; pauseMedianMs: number | null; pauseMaxMs: number | null; modelCalls: number };

function median(values: number[]): number | null {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  return sorted.length ? (sorted[Math.ceil(middle) - 1] + sorted[Math.floor(middle)]) / 2 : null;
}

export function summary(trials: Trial[]): Row[] {
  const groups = Map.groupBy(trials, ({ failure, system }) => JSON.stringify([failure, system]));
  return [...groups.values()].map((group) => {
    const count = (is: (trial: Trial) => boolean) => group.filter(is).length;
    const pauses = group.flatMap(({ pauseMs }) => pauseMs ?? []);
    return {
      failure: group[0].failure,
      system: group[0].system,
      trials: group.length,
      complete: count(({ end, stopped }) => stopped ?? end.complete),
      untouched: count(({ untouched }) => untouched),
      lost: count(({ end, stopped }) => stopped === null && end.lost > 0),
      repeated: count(({ end }) => end.repeated > 0 || end.questions > 1),
      unfinished: count(({ end, stopped }) => stopped === null && end.unfinished),
      pauseMedianMs: median(pauses),
      pauseMaxMs: pauses.length ? Math.max(...pauses) : null,
      modelCalls: group.reduce((sum, trial) => sum + trial.modelCalls, 0),
    };
  });
}

const seconds = (ms: number | null) => (ms === null ? "–" : (ms / 1000).toFixed(1));

export const table = (rows: Row[]) =>
  [
    "| Failure | System | Replies | Complete at the end | …without loading the page again | Text lost | Text repeated | Never finished | Longest pause, median / worst (s) | Model calls |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map((row) => `| ${row.failure} | ${row.system} | ${row.trials} | ${row.complete} | ${row.untouched} | ${row.lost} | ${row.repeated} | ${row.unfinished} | ${seconds(row.pauseMedianMs)} / ${seconds(row.pauseMaxMs)} | ${row.modelCalls} |`),
  ].join("\n");
