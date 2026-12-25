import assert from "node:assert/strict";
import { test } from "node:test";
import { summary, type Trial } from "../../../challenge/run/report";

const trial = (more: Partial<Trial>): Trial => ({
  system: "a", failure: "crash", round: 1, person: 1, shownBefore: 100, untouched: true, reloads: 0, pauseMs: 1000, modelCalls: 1, stopped: null,
  end: { complete: true, lost: 0, repeated: 0, added: 0, unfinished: false, questions: 1 }, ...more,
});

test("every trial is counted once under each kind of damage it has", () => {
  const damaged = { complete: false, lost: 5, repeated: 2, added: 0, unfinished: true, questions: 2 };
  const rows = summary([trial({}), trial({ pauseMs: 3000, untouched: false }), trial({ pauseMs: null, untouched: false, end: damaged }), trial({ system: "b" })]);
  assert.deepEqual(rows, [
    { failure: "crash", system: "a", trials: 3, complete: 2, untouched: 1, lost: 1, repeated: 1, unfinished: 1, pauseMedianMs: 2000, pauseMaxMs: 3000, modelCalls: 3 },
    { failure: "crash", system: "b", trials: 1, complete: 1, untouched: 1, lost: 0, repeated: 0, unfinished: 0, pauseMedianMs: 1000, pauseMaxMs: 1000, modelCalls: 1 },
  ]);
});

test("a question that is there twice is repeated text, and a stopped reply is judged as one", () => {
  const twice = { complete: false, lost: 0, repeated: 0, added: 0, unfinished: false, questions: 2 };
  assert.equal(summary([trial({ end: twice })])[0].repeated, 1);
  const cut = { complete: false, lost: 50, repeated: 0, added: 0, unfinished: true, questions: 1 };
  const [good] = summary([trial({ stopped: true, pauseMs: null, end: cut })]);
  assert.deepEqual([good.complete, good.lost, good.unfinished, good.pauseMedianMs], [1, 0, 0, null]);
  assert.equal(summary([trial({ stopped: false, pauseMs: null, end: cut })])[0].complete, 0);
});
