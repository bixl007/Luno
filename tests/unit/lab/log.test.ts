import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunEventBody } from "@/lib/engine/types";
import { readLog, type LabEvent, type LabRun } from "@/lib/lab/log";

const T0 = Date.parse("2026-01-01T12:00:00Z");
const run = (crashedAfter?: number): LabRun => ({ id: "r", question: 0, standIn: true, crashMode: "exit", crashedAt: crashedAfter === undefined ? null : new Date(T0 + crashedAfter).toISOString() });
const log = (...items: [ms: number, epoch: number, body: RunEventBody][]): LabEvent[] =>
  items.map(([ms, epoch, body], i) => ({ ...body, seq: i + 1, epoch, at: new Date(T0 + ms).toISOString(), worker: `process-${epoch}` }));
const text = (text: string): RunEventBody => ({ type: "text", data: { step: 0, text } });
const takeover: RunEventBody = { type: "takeover", data: { epoch: 2 } };
const end = (content: string): RunEventBody => ({ type: "end", data: { status: "done", message: { content } as never } });

const whole = log([0, 1, text("Hel")], [200, 1, text("lo ")], [8400, 2, takeover], [8900, 2, text("wor")], [9100, 2, text("ld")], [9200, 2, end("Hello world")]);

test("the recovery is measured from the crash to the first text of a later worker, by the log's times", () => {
  assert.equal(readLog(run(400), whole).recoveryMs, 8500);
  assert.equal(readLog(run(400), whole.slice(0, 3)).recoveryMs, null, "a takeover alone is not text");
  assert.equal(readLog(run(), whole).recoveryMs, null, "no crash, no number");
});

test("text of the worker that crashed never counts as recovery", () => {
  assert.equal(readLog(run(100), whole.slice(0, 2)).recoveryMs, null);
});

test("the friendly line of an answer that failed is not taken for its recovery", () => {
  const failed = log([0, 1, text("Hel")], [8400, 2, takeover], [9000, 2, text("Sorry.")], [9000, 2, { type: "end", data: { status: "failed", message: { content: "Hel\n\nSorry." } as never } }]);
  assert.equal(readLog(run(400), failed).recoveryMs, null);
});

test("the saved answer is compared with the text in the log", () => {
  assert.deepEqual([readLog(run(400), whole).answer, readLog(run(400), whole).matches], ["Hello world", true]);
  assert.equal(readLog(run(400), whole.slice(0, 5)).matches, null, "nothing to compare before the end");
  assert.equal(readLog(run(400), [...whole.slice(0, 5), ...log([9200, 2, end("Hello word")])]).matches, false);
});

test("the crash stands in the log at its own time", () => {
  assert.deepEqual(readLog(run(400), whole).rows.map((row) => (row === "crash" ? row : row.seq)), [1, 2, "crash", 3, 4, 5, 6]);
  assert.deepEqual(readLog(run(400), whole.slice(0, 2)).rows.at(-1), "crash");
  assert.deepEqual(readLog(run(200), whole).rows.at(2), "crash", "what was saved in the same millisecond came before it");
  assert.ok(!readLog(run(), whole).rows.includes("crash"));
});
