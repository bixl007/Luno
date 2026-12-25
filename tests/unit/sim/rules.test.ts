import assert from "node:assert/strict";
import { test } from "node:test";
import type { Rows, Write } from "../../../sim/journal";
import { check, RULES, type Evidence } from "../../../sim/rules";

// One reply written by two workers, exactly as it should be. Each test spoils one thing in it.

const write = (n: number, writer: string, what: Write["what"], more: Partial<Write> = {}): Write => ({
  n, tx: n, writer, at: n * 1000, run: "r", what, epoch: 1, wasEpoch: 1, status: "running", wasStatus: "running", wasLease: n * 1000 + 5000,
  wasStop: false, onlyStop: false, step: null, finished: null, ...more,
});
const tool = { id: "t1", name: "remember", args: { note: "note-1" } };
const good = (): Evidence => {
  const message = { content: "Hello world" } as any;
  const events: Rows["events"] = [
    { runId: "r", seq: 1, epoch: 1, type: "step", data: { step: 0, kind: "tool", name: "remember", label: "", state: "started" } },
    { runId: "r", seq: 2, epoch: 1, type: "step", data: { step: 0, kind: "tool", name: "remember", label: "", state: "finished" } },
    { runId: "r", seq: 3, epoch: 1, type: "text", data: { step: 1, text: "Hello" } },
    { runId: "r", seq: 4, epoch: 2, type: "takeover", data: { epoch: 2 } },
    { runId: "r", seq: 5, epoch: 2, type: "text", data: { step: 1, text: " world" } },
    { runId: "r", seq: 6, epoch: 2, type: "step", data: { step: 1, kind: "model", name: "answer", label: "", state: "finished" } },
    { runId: "r", seq: 7, epoch: 2, type: "end", data: { status: "done", message } },
  ];
  return {
    rows: {
      runs: [{ id: "r", clientKey: "k", questionId: 1, status: "done", epoch: 2, takeovers: 1, seq: 7, stopRequested: false, ended: true }],
      events,
      steps: [
        { runId: "r", index: 0, kind: "tool", name: "remember", input: tool, output: { result: { remember: "note-1" } }, finishedAt: 2000 },
        { runId: "r", index: 1, kind: "model", name: "answer", input: null, output: { text: "Hello world", toolCalls: [] }, finishedAt: 9000 },
      ],
      answers: [{ runId: "r", content: "Hello world", parentId: 1, sources: null }],
      memories: [{ text: "note-1" }],
      writes: [
        write(1, "a", "run", { wasEpoch: 0, wasStatus: "queued" }),
        write(2, "a", "step", { step: 0, finished: true }),
        write(3, "a", "event"),
        write(5, "b", "run", { epoch: 2, wasLease: 4000 }),
        write(6, "b", "event", { epoch: 2 }),
        write(9, "b", "step", { epoch: 2, step: 1, finished: true }),
        write(10, "b", "run", { epoch: 2, wasEpoch: 2, status: "done", tx: 100 }),
        write(11, "b", "event", { epoch: 2, tx: 100 }),
      ],
    },
    pages: [{ name: "p", runId: "r", state: "ended", seen: structuredClone(events).map(({ runId, epoch, ...event }) => event as any) }],
    calls: [
      { runId: "r", worker: "a", at: 1500, step: "t1" },
      { runId: "r", worker: "a", at: 2500, step: "model 0", soFar: "", whole: "Hello world" },
      { runId: "r", worker: "b", at: 6000, step: "model 0", soFar: "Hello", whole: "Hello world", completedAt: 8900, lastPieceWithEnd: true },
    ],
    sends: [{ key: "k", runId: "r" }],
    deleted: new Set(),
    stopped: new Set(),
    hanging: [],
    crashed: [],
    hurt: new Set(["a"]),
  };
};
const broken = (spoil: (e: Evidence) => void) => {
  const evidence = good();
  spoil(evidence);
  return [...new Set(check(evidence).violations.map((v) => v.rule))];
};

test("a correct reply breaks no rule, and every rule looked at something", () => {
  const { violations, checked } = check(good());
  assert.deepEqual(violations, []);
  assert.equal(RULES.length, 6);
  assert.ok(checked.length === 6 && checked.every((n) => n > 0), String(checked));
});

const spoiled: [string, number, (e: Evidence) => void][] = [
  ["a run that never ended", 1, (e) => Object.assign(e.rows.runs[0], { status: "running", ended: false })],
  ["an accepted send without a run", 1, (e) => e.sends.push({ key: "k2", runId: "gone" })],
  ["one send that made two runs", 1, (e) => e.sends.push({ key: "k", runId: "other" })],
  ["a deleted send that came back as another run", 1, (e) => ((e.sends = [{ key: "k", runId: "deleted" }]), e.deleted.add("deleted"))],
  ["two answers", 1, (e) => e.rows.answers.push(e.rows.answers[0])],
  ["a run that ended twice", 1, (e) => e.rows.writes.push(write(12, "b", "run", { epoch: 2, wasEpoch: 2, status: "done", wasStatus: "done", tx: 100 }))],
  ["work that never settles", 1, (e) => e.hanging.push("worker 3")],
  ["a worker that threw an error although it had the run", 1, (e) => e.crashed.push("worker 3: TypeError")],
  ["a worker that was replaced although nothing had happened to it", 1, (e) => e.hurt.clear()],
  ["a failure without a reason", 1, (e) => ((e.rows.runs[0].status = "failed"), ((e.rows.events.at(-1) as any).data.status = "failed"))],
  ["a gap in the numbers", 2, (e) => e.rows.events.splice(3, 1)],
  ["no end", 2, (e) => (e.rows.events.pop(), (e.rows.runs[0].seq = 6))],
  ["an end that is not last", 2, (e) => (e.rows.events.push({ ...e.rows.events[2], seq: 8 }), (e.rows.runs[0].seq = 8))],
  ["a write by a worker that was replaced", 3, (e) => e.rows.writes.splice(5, 0, write(7, "a", "event", { epoch: 2 }))],
  ["a write with an old epoch", 3, (e) => (e.rows.writes[4].epoch = 1)],
  ["a claim that does not raise the epoch", 3, (e) => (e.rows.writes[3].epoch = 1)],
  ["a claim while the lease still ran", 3, (e) => (e.rows.writes[3].wasLease = 60_000)],
  ["a write after the end", 3, (e) => e.rows.writes.push(write(12, "b", "event", { epoch: 2 }))],
  ["a finished step that a later worker runs again", 4, (e) => e.calls.push({ runId: "r", worker: "b", at: 6000, step: "t1" })],
  ["a finished step that goes on in the log", 4, (e) => (e.rows.events[4].data = { step: 0, text: "x" })],
  ["a finished answer that looked half-written", 4, (e) => (Object.assign(e.calls[1], { completedAt: 3000, lastPieceWithEnd: true }), (e.calls[2].soFar = "Hello world"))],
  ["a page that missed an event", 5, (e) => e.pages[0].seen.splice(2, 1)],
  ["a page that saw an event twice", 5, (e) => e.pages[0].seen.splice(2, 0, e.pages[0].seen[2])],
  ["a page that never got the end", 5, (e) => ((e.pages[0].state = "open"), e.pages[0].seen.pop())],
  ["a message that is not the log's text", 5, (e) => (e.rows.answers[0].content = "Hello  world")],
  ["a step that is not what the model wrote", 5, (e) => e.calls.slice(1).forEach((call) => (call.whole = "Hello, world"))],
  ["a memory saved twice", 6, (e) => e.rows.memories.push({ text: "note-1" })],
  ["a memory that was lost", 6, (e) => e.rows.memories.pop()],
  ["a memory of a step that did not finish", 6, (e) => e.rows.memories.push({ text: "note-2" })],
];
for (const [name, rule, spoil] of spoiled) test(`${name} breaks rule ${rule}`, () => assert.ok(broken(spoil).includes(rule), String(broken(spoil))));
