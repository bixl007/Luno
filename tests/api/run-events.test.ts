import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";
import { claim, finishRun } from "@/lib/engine/store";
import type { RunEvent } from "@/lib/engine/types";
import { accepted, addPerson } from "../helpers/engine";
import { eventsRequest, mockRunServer, parseSse, withId } from "../helpers/runsApi";

// The event stream around the reader, which is replaced by one each test controls.

type Options = { signal: AbortSignal; onClaimable: () => void };
type Follow = (runId: string, after: number, options: Options) => AsyncGenerator<RunEvent>;

const { db, signInAs, background, left } = mockRunServer();
const worked: { runId: string; startedAt: number }[] = [];
let working: Promise<void> = Promise.resolve();
let follow: Follow;
const followed: { runId: string; after: number }[] = [];
mock.module("../../src/lib/runs/deps", {
  exports: {
    work: (runId: string, startedAt: number) => (worked.push({ runId, startedAt }), working),
    follow: (...args: Parameters<Follow>) => (followed.push({ runId: args[0], after: args[1] }), follow(...args)),
  },
});
let route: typeof import("@/app/api/runs/[id]/events/route");

const text = (seq: number, text: string): RunEvent => ({ seq, type: "text", data: { step: 0, text } });
const aborted = (signal: AbortSignal) => new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
/** A run that writes nothing until the reader leaves. */
const quiet: Follow = async function* (_id, _after, { signal }) { await aborted(signal); };

before(async () => {
  route = await import("@/app/api/runs/[id]/events/route");
});
let runId: string;
beforeEach(async () => {
  await db.reset();
  await addPerson(db, "ann");
  signInAs("ann");
  worked.length = left.length = followed.length = 0;
  working = Promise.resolve();
  follow = quiet;
  runId = (await accepted(db, { runId: randomUUID() })).id;
});
after(() => db.close());

const opened: Response[] = [];
// A stream that a failed test left open would keep this process alive.
afterEach(() => Promise.all(opened.splice(0).map((res) => res.body?.locked || res.body?.cancel())));
const open = async (query = "", headers?: Record<string, string>, id = runId) => {
  const res = await route.GET(eventsRequest(id, query, headers), withId(id));
  opened.push(res);
  return res;
};
const setSeq = (seq: number) => db.query(`UPDATE "Run" SET seq = $2 WHERE id = $1`, [runId, seq]);

test("events are sent with their numbers until the run's log ends", async () => {
  follow = async function* () { yield text(1, "Hel"); yield text(2, "lo\n\n😀"); };
  const res = await open();

  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/event-stream; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "no-cache, no-transform");
  assert.deepEqual(parseSse(await res.text()).events, [text(1, "Hel"), text(2, "lo\n\n😀")]);
  assert.deepEqual(followed, [{ runId, after: 0 }]);
});

test("the stream goes on after the last event the browser saw", async () => {
  await setSeq(9);
  follow = async function* () {};
  await (await open("?after=5")).text();
  await (await open("", { "Last-Event-ID": "6" })).text();
  await (await open("?after=5", { "Last-Event-ID": "7" })).text(); // reconnecting repeats the first address
  await (await open("?after=")).text();
  assert.deepEqual(followed.map((f) => f.after), [5, 6, 7, 0]);
});

test("a number that is none, or that the run has not reached, is answered 400", async () => {
  await setSeq(9);
  for (const bad of ["abc", "-1", "1.5", "1e3", "10", "99999999999999999999", "%00"]) assert.equal((await open(`?after=${bad}`)).status, 400, bad);
  assert.equal((await open("", { "Last-Event-ID": "x" })).status, 400);
  assert.deepEqual(followed, []);
});

test("a browser that has everything of an ended run is told not to reconnect", async () => {
  const run = (await claim(db, runId))!;
  const { seq } = (await finishRun(db, { runId, epoch: run.epoch, seq: 0 }, { status: "done", content: "Hi", sources: [], events: [] }))!;
  assert.equal((await open(`?after=${seq}`)).status, 204);
  follow = async function* () {};
  assert.equal((await open(`?after=${seq - 1}`)).status, 200);
});

test("only the owner can read a run, and not in an expired private chat", async () => {
  signInAs(null);
  assert.equal((await open()).status, 401);
  await addPerson(db, "bob");
  signInAs("bob");
  for (const id of [runId, randomUUID(), "1", "a\u0000b"]) assert.equal((await open("", undefined, id)).status, 404, id);
  signInAs("ann");
  await db.query(`UPDATE "Chat" SET "isPrivate" = true, "updatedAt" = engine_now() AT TIME ZONE 'UTC' - interval '24 hours'`);
  assert.equal((await open()).status, 404);
  assert.deepEqual(followed, []);
});

test("a run without a worker is continued, once at a time, and goes on when the browser leaves", async (t) => {
  let done = () => {};
  working = new Promise((resolve) => (done = resolve));
  let options!: Options;
  follow = async function* (_id, _after, given) { options = given; await aborted(given.signal); };
  let now = Date.parse("2026-01-01T12:00:00Z");
  const start = now;
  t.mock.method(Date, "now", () => now);
  const res = await open();

  now += 60_000;
  options.onClaimable();
  options.onClaimable();
  assert.deepEqual(worked, [{ runId, startedAt: start }], "timed from the start of the request");
  await res.body!.cancel();
  assert.equal(options.signal.aborted, true);
  assert.equal(left.length, 1, "the server is kept until the work is done");

  done();
  await background();
  options.onClaimable();
  assert.equal(worked.length, 2, "a run that lost its worker again is continued again");
});

test("a quiet stream sends comments, and closes itself before the server's time is over", async (t) => {
  const { signal } = await quietRun(t);
  const res = await open();
  const reading = res.text();
  t.mock.timers.tick(61_000);
  t.mock.timers.tick(198_000);
  assert.equal(signal().aborted, false);
  t.mock.timers.tick(1_000);
  assert.equal(signal().aborted, true);

  const { comments, events } = parseSse(await reading);
  assert.ok(comments.length >= 4, `${comments.length} comments`);
  assert.deepEqual(events, []);
});

test("the stream closes in time also when the reader never comes back", async (t) => {
  follow = async function* () { yield text(1, "Hi"); await new Promise(() => {}); };
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const reading = (await open()).text();
  await new Promise(setImmediate);
  t.mock.timers.tick(260_000);

  const late = new Promise((resolve) => setImmediate(() => setImmediate(() => resolve("still open"))));
  const read = await Promise.race([reading, late]);
  assert.notEqual(read, "still open");
  assert.deepEqual(parseSse(read as string).events, [text(1, "Hi")]);
  t.mock.timers.tick(600_000); // nothing writes to it any more
});

test("nothing is left running after the browser leaves", async (t) => {
  const { signal } = await quietRun(t);
  const res = await open();
  const reader = res.body!.getReader();
  await reader.read();
  await reader.cancel();

  assert.equal(signal().aborted, true);
  await new Promise(setImmediate);
  t.mock.timers.tick(600_000); // a heartbeat that still ran would write to the closed stream and throw
});

test("a stream whose reader fails closes, so that the browser connects again", async (t) => {
  const lines: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => void lines.push(args.join(" ")));
  follow = async function* () { yield text(1, "Hi"); throw Object.assign(new Error("zebra-secret"), { code: "P1001" }); };
  assert.deepEqual(parseSse(await (await open()).text()).events, [text(1, "Hi")]);
  assert.ok(lines.some((line) => line.includes("P1001")));
  assert.ok(!lines.join().includes("zebra-secret"));
});

/** Mocks the timers and follows a run that stays quiet. */
async function quietRun(t: { mock: typeof mock }) {
  let signal!: AbortSignal;
  follow = async function* (_id, _after, options) { signal = options.signal; await aborted(signal); };
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  return { signal: () => signal };
}
