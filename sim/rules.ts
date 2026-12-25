import { isDeepStrictEqual } from "node:util";
import { textOf } from "@/lib/engine/transcript";
import type { RunEvent } from "@/lib/engine/types";
import type { Rows } from "./journal";

/** What must hold for every run once the failures have stopped. Violations name the rule by its number, from 1. */
export const RULES = [
  "Every accepted run ends, exactly once",
  "Event numbers have no gaps or repeats, and the end is last",
  "One worker at a time: nothing is written by a worker after another one took over",
  "A finished step never runs again",
  "Every reader ends with the text of the saved message, and that is the text the model wrote",
  "A saved memory is saved once",
] as const;

/** One call to the fake model or a fake tool. `step` is the id of the tool call, or "model" and the number of the turn. */
export type Call = {
  runId: string;
  worker: string;
  at: number;
  step: string;
  soFar?: string;
  /** What the model means to write in this step, all of it. */
  whole?: string;
  completedAt?: number;
  /** The model ended in the same moment as it gave its last piece, so a worker can save both together. */
  lastPieceWithEnd?: boolean;
  /** The model failed, stopped halfway or went silent. After three times a worker may give up. */
  failed?: boolean;
};
export type Page = { name: string; runId: string; state: "open" | "ended" | "closed" | "gone"; seen: RunEvent[] };
export type Evidence = {
  rows: Rows;
  pages: Page[];
  calls: Call[];
  /** Every send that was answered with a run. */
  sends: { key: string; runId: string }[];
  /** Runs whose chat was deleted, and runs whose owner pressed Stop. */
  deleted: Set<string>;
  stopped: Set<string>;
  /** Work that was still going on, or waiting for nothing, at the end. */
  hanging: string[];
  /** Workers that threw an error for which no failure of their claim is the cause. */
  crashed: string[];
  /** Workers that lost their run because of a failure that was made: killed, frozen, or cut off from the database. */
  hurt: Set<string>;
};
export type Violation = { rule: number; what: string };

const ENDED = ["done", "failed", "stopped"];

/** The text of a reply, written a second time and differently, so that it can judge the engine's own `textOf`. */
export function replay(events: Pick<RunEvent, "type" | "data">[]): string {
  const parts: string[] = [];
  for (const { type, data } of events as { type: string; data: any }[]) {
    if (type === "text") parts[data.step] = (parts[data.step] ?? "") + data.text;
    if (type === "reset") parts[data.step] = "";
  }
  return parts.filter((part) => part).join("\n\n");
}

const by = <T, K extends string>(rows: T[], key: (row: T) => K) => {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.get(key(row))?.push(row) ?? groups.set(key(row), [row]);
  return (name: string) => groups.get(name) ?? [];
};

export function check({ rows, pages, calls, sends, deleted, stopped, hanging, crashed, hurt }: Evidence): { violations: Violation[]; checked: number[] } {
  const violations: Violation[] = [];
  const checked = RULES.map(() => 0);
  const expect = (rule: number, holds: boolean, what: () => string) => {
    checked[rule - 1]++;
    if (!holds) violations.push({ rule, what: what() });
  };
  const eventsOf = by(rows.events, (e) => e.runId);
  const stepsOf = by(rows.steps, (s) => s.runId);
  const answersOf = by(rows.answers, (a) => a.runId);
  const writesOf = by(rows.writes, (w) => w.run);
  const callsOf = by(calls, (c) => c.runId);
  const runs = new Map(rows.runs.map((run) => [run.id, run]));

  for (const { key, runId } of sends) {
    expect(1, runs.has(runId) || deleted.has(runId), () => `the accepted send ${key} has no run ${runId}`);
    expect(1, sends.every((other) => other.key !== key || other.runId === runId), () => `the send ${key} made two runs`);
  }
  for (const what of hanging) expect(1, false, () => `still going on: ${what}`);
  for (const what of crashed) expect(1, false, () => `a worker threw an error: ${what}`);

  for (const run of rows.runs) {
    const { id } = run;
    const [events, steps, answers, writes] = [eventsOf(id), stepsOf(id), answersOf(id), writesOf(id)];
    const endings = writes.filter((w) => w.what === "run" && !w.onlyStop && ENDED.includes(w.status!));
    const told = events.at(-1);
    const mine = callsOf(id);
    const gaveUp = mine.some((call) => mine.filter((c) => c.failed && c.worker === call.worker && c.step === call.step).length >= 3);

    // 1
    expect(1, sends.every(({ key, runId }) => key !== run.clientKey || runId === id), () => `${id} was made from the send ${run.clientKey}, which had made another run`);
    expect(1, ENDED.includes(run.status) && run.ended, () => `${id} did not end, it is ${run.status}`);
    expect(1, endings.length === 1, () => `${id} was ended ${endings.length} times`);
    expect(1, answers.length === 1 && answers[0].parentId === run.questionId, () => `${id} has ${answers.length} answers`);
    expect(1, run.status !== "stopped" || stopped.has(id), () => `${id} was stopped and nobody asked for it`);
    expect(1, run.status !== "failed" || gaveUp || run.takeovers > 5 || run.epoch > 20, () => `${id} failed without a reason`);

    // 2
    events.forEach((event, i) => expect(2, event.seq === i + 1, () => `${id} has event ${event.seq} in place ${i + 1}`));
    expect(2, events.length === run.seq, () => `${id} counts ${run.seq} events and has ${events.length}`);
    expect(2, told?.type === "end" && told.data.status === run.status, () => `${id} does not finish with its end`);
    expect(2, events.filter(({ type }) => type === "end").length === 1, () => `${id} does not have one end`);

    // 3
    let holder: string | null = null;
    let epoch = 0;
    let lastTx: number | undefined;
    const claims = new Map<string, number>();
    for (const w of writes) {
      if (w.onlyStop) continue;
      if (w.what === "run" && w.epoch !== w.wasEpoch) {
        const free = w.wasStatus === "queued" || (w.wasStatus === "waiting" && w.wasStop) || (w.wasLease !== null && w.wasLease < w.at);
        expect(3, free && !ENDED.includes(w.wasStatus!), () => `${id}: ${w.writer} took the run from ${holder} before its lease ended (write ${w.n})`);
        expect(3, w.epoch === epoch + 1, () => `${id}: ${w.writer} took the run with epoch ${w.epoch} after ${epoch}`);
        // Otherwise "taken over too often" would hide a worker that stops by itself.
        if (w.wasStatus === "running") expect(1, holder !== null && hurt.has(holder), () => `${id}: ${w.writer} had to replace ${holder}, although nothing had happened to it (write ${w.n})`);
        [holder, epoch, lastTx] = [w.writer, w.epoch!, undefined];
        claims.set(w.writer, w.n);
        continue;
      }
      if (w.what === "run" && w.wasStatus === "waiting" && w.status === "queued") {
        // The page sent the result the run waited for. Nobody has the run then, and that one statement may write.
        expect(3, w.epoch === epoch && lastTx !== undefined, () => `${id}: ${w.writer} answered a run that did not wait (write ${w.n})`);
        [holder, lastTx] = [w.writer, w.tx];
        continue;
      }
      expect(3, w.writer === holder && (lastTx === undefined || w.tx === lastTx), () => `${id}: ${w.writer} wrote (${w.what}, write ${w.n}) while ${lastTx === undefined ? holder ?? "nobody" : "nobody"} had the run`);
      expect(3, w.epoch === null || w.epoch === epoch, () => `${id}: a write with epoch ${w.epoch} in epoch ${epoch} (write ${w.n})`);
      if (w.what === "run" && w.status !== "running") lastTx = w.tx;
    }
    expect(3, events.every((e, i) => i === 0 || e.epoch >= events[i - 1].epoch), () => `${id} has an event of an old epoch after a newer one`);
    expect(3, events.filter(({ type }) => type === "takeover").length === run.takeovers, () => `${id} does not tell every takeover`);

    // 4
    const names = new Map<string, Rows["steps"][number]>();
    let turn = 0;
    for (const step of steps) names.set(step.kind === "model" ? `model ${turn++}` : step.input.id, step);
    const over = new Set<number>();
    for (const { seq, type, data } of events as { seq: number; type: string; data: any }[]) {
      if (type === "takeover" || type === "end") continue;
      // The line that says why a run failed belongs to a step of its own.
      expect(4, !over.has(data.step), () => `${id}: step ${data.step} went on after it was finished (event ${seq})`);
      if (type === "step" && data.state !== "started" && data.state !== "waiting") over.add(data.step);
    }
    for (const call of mine) {
      const step = names.get(call.step);
      if (step?.finishedAt == null) continue;
      const done = writes.find((w) => w.what === "step" && w.step === step.index && w.finished)!;
      // A worker that was replaced can still be in the middle of a step: what it does then is thrown away.
      const again = done.writer === call.worker ? call.at > step.finishedAt : (claims.get(call.worker) ?? 0) > done.n;
      expect(4, !again, () => `${id}: ${call.worker} ran ${call.step} again after ${done.writer} had finished it`);
    }
    for (const call of mine.filter((c) => c.completedAt !== undefined && c.lastPieceWithEnd && c.soFar !== c.whole)) {
      const next = mine.find((c) => c.step === call.step && c.at >= call.completedAt! && c !== call);
      expect(4, !next || next.soFar !== call.whole, () => `${id}: the whole text of ${call.step} was saved and the step was not, so it ran again`);
    }

    // 5
    const text = replay(events);
    if (answers[0]) {
      const { content } = answers[0];
      expect(5, content === text && textOf(events) === text, () => `${id}: the message is not the text of the log`);
      expect(5, told?.type !== "end" || told.data.message.content === content, () => `${id}: the end carries another text than the message`);
    }
    for (const [name, step] of names) {
      const whole = mine.find((c) => c.step === name)?.whole;
      if (step.kind !== "model" || whole === undefined) continue;
      const written = replay(events.filter((e) => e.type !== "end" && e.type !== "takeover" && e.data.step === step.index));
      if (step.output) expect(5, written === whole && step.output.text === whole, () => `${id}: ${name} is not what the model wrote: ${difference(written, whole)}`);
      else expect(5, whole.startsWith(written), () => `${id}: the half-written ${name} is not what the model wrote: ${difference(written, whole)}`);
    }
  }

  for (const { name, runId, state, seen } of pages) {
    const run = runs.get(runId);
    if (!run) {
      expect(5, deleted.has(runId), () => `${name} followed ${runId}, which is gone`);
      continue;
    }
    const log = eventsOf(runId).map(({ seq, type, data }) => ({ seq, type, data }));
    expect(5, isDeepStrictEqual(seen, log.slice(0, seen.length)), () => `${name} did not see the log of ${runId}: ${seen.map((e) => e.seq)}`);
    if (state === "closed") continue;
    expect(5, state === "ended" && seen.length === log.length, () => `${name} never got the end of ${runId}`);
    expect(5, replay(seen) === answersOf(runId)[0]?.content, () => `${name} shows another text than the message of ${runId}`);
  }

  // 6
  const wanted = rows.steps.filter((s) => s.output?.result?.remember).map((s) => s.output.result.remember as string);
  for (const note of wanted) {
    const saved = rows.memories.filter(({ text }) => text === note).length;
    expect(6, saved === 1, () => `the memory ${note} was saved ${saved} times`);
  }
  for (const { text } of rows.memories) {
    // The steps of a deleted chat are gone, its memories stay.
    const known = wanted.includes(text) || [...deleted].some((id) => text.startsWith(`${id} `));
    expect(6, known && rows.memories.filter((m) => m.text === text).length === 1, () => `the memory ${text} was saved without its step, or twice`);
  }
  return { violations, checked };
}

function difference(written: string, whole: string) {
  let i = 0;
  while (i < written.length && written[i] === whole[i]) i++;
  return `at ${i} ${JSON.stringify(written.slice(i - 10, i + 30))} instead of ${JSON.stringify(whole.slice(i - 10, i + 30))}`;
}
