import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { textOf } from "@/lib/engine/transcript";
import type { RunEventBody, SavedMessage } from "@/lib/engine/types";
import { RunFollower, type RunView } from "@/lib/http/runFollower";

const CLOSED = 2;
/** What a browser's EventSource does as far as the follower can see, driven by the test. */
class FakeStream {
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { lastEventId: string; data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {}
  close() { this.readyState = CLOSED; }
  send(seq: number, event: RunEventBody) { this.onmessage?.({ lastEventId: String(seq), data: JSON.stringify(event) }); }
  /** The server answered with an error, after which a browser never tries again. */
  refuse() { this.readyState = CLOSED; this.onerror?.(); }
  /** The connection dropped; the browser reconnects by itself. */
  drop() { this.readyState = 0; this.onerror?.(); }
}

let streams: FakeStream[];
let views: RunView[];
let ends: { status: string; message: SavedMessage }[];
let gone: number;
let checks: string[];
let refreshes: number;
let statusCode: number;
let follower: RunFollower;

const text = (step: number, value: string): RunEventBody => ({ type: "text", data: { step, text: value } });
const step = (n: number, kind: "model" | "tool", state: "started" | "finished", label = "Thinking"): RunEventBody => ({ type: "step", data: { step: n, kind, name: "x", label, state } });
const end = (content: string): RunEventBody => ({
  type: "end",
  data: { status: "done", message: { id: 9, chatId: 1, role: "assistant", content, createdAt: "2026-12-25T00:00:00Z", parentId: 8, runId: "r1", sources: null } },
});
const follow = (steady = true) =>
  (follower = new RunFollower("r1", {
    open: (url) => { const s = new FakeStream(url); streams.push(s); return s; },
    check: async (url) => { checks.push(url); return statusCode; },
    refreshSignIn: async () => void refreshes++,
    steady,
    onView: (view) => views.push(view),
    onEnd: (data) => ends.push(data),
    onGone: () => void gone++,
  }));
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
/** Lets time pass in small pieces, as it does in a browser. */
const pass = async (ms: number) => { for (let i = 0; i < ms; i += 20) { mock.timers.tick(20); await settle(); } };
const shown = () => views.at(-1)?.text;

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  streams = []; views = []; ends = []; checks = []; gone = 0; refreshes = 0; statusCode = 200;
});
afterEach(() => { follower.close(); mock.timers.reset(); });

test("it reads the log from the start and shows its text a little at a time", async () => {
  follow();
  assert.equal(streams[0].url, "/api/runs/r1/events?after=0");
  streams[0].send(1, step(0, "model", "started"));
  streams[0].send(2, text(0, "Hello there, this is a long first piece of text."));
  await pass(1000);

  const lengths = views.map((v) => v.text.length);
  assert.equal(shown(), "Hello there, this is a long first piece of text.");
  assert.ok(lengths.filter((n) => n > 0 && n < 48).length >= 3, `expected several partial texts, got ${lengths}`);
  assert.deepEqual(lengths, [...lengths].sort((a, b) => a - b));
});

test("however long the text that arrives at once, it is shown within half a second", async () => {
  follow();
  streams[0].send(1, text(0, "word ".repeat(4000)));
  await pass(560);
  assert.equal(shown()!.length, 20000);
});

test("without steady reveal all text is shown at once", async () => {
  follow(false);
  streams[0].send(1, text(0, "All of it."));
  await pass(80);
  assert.deepEqual(views.map((v) => v.text), ["All of it."]);
});

test("a partly shown text never ends in half an emoji", async () => {
  follow();
  streams[0].send(1, text(0, "😀".repeat(100)));
  await pass(1000);
  for (const view of views) assert.ok(view.text.isWellFormed());
});

test("the end is reported at once with the saved message, and closes the stream and every timer", async () => {
  follow();
  streams[0].send(1, text(0, "A long text that has not been shown yet"));
  streams[0].send(2, end("A long text that has not been shown yet"));

  assert.equal(ends.length, 1);
  assert.equal(ends[0].message.content, "A long text that has not been shown yet");
  assert.equal(streams[0].readyState, CLOSED);
  await pass(60_000);
  assert.deepEqual(views, []);
  assert.equal(streams.length, 1);
});

test("events seen before are ignored, so a reconnect neither doubles nor loses text", async () => {
  follow(false);
  const log = [text(0, "One "), text(0, "two "), text(0, "three "), text(0, "four")];
  streams[0].send(1, log[0]);
  streams[0].send(2, log[1]);
  streams[0].drop();
  assert.equal(checks.length, 0, "the browser reconnects by itself after a drop");
  for (const [i, event] of log.entries()) streams[0].send(i + 1, event);
  await pass(200);
  assert.equal(shown(), textOf(log));
});

test("after an error response it refreshes the sign-in and reads on from the last event", async () => {
  follow(false);
  streams[0].send(1, text(0, "Before. "));
  streams[0].send(2, text(0, "Still before. "));
  streams[0].refuse();
  await pass(100);
  assert.equal(views.at(-1)!.status, "Reconnecting…");
  await pass(1500);

  assert.equal(refreshes, 1);
  assert.equal(streams.length, 2);
  assert.equal(streams[1].url, "/api/runs/r1/events?after=2");
  streams[1].onopen?.();
  streams[1].send(3, text(0, "After."));
  await pass(200);
  assert.deepEqual(views.at(-1), { text: "Before. Still before. After.", status: null, activity: [] });
});

test("it waits longer after each failure, up to 15 seconds, and starts over once events arrive", async () => {
  follow();
  statusCode = 503;
  streams[0].refuse();
  const at: number[] = [];
  const start = Date.now();
  while (Date.now() - start < 80_000) {
    const before = checks.length;
    await pass(20);
    if (checks.length > before) at.push(Date.now() - start);
  }
  const waits = at.map((t, i) => Math.round((t - (at[i - 1] ?? 0)) / 1000));
  assert.deepEqual(waits.slice(0, 7), [1, 2, 4, 8, 15, 15, 15]);
  assert.equal(streams.length, 1, "no stream is opened while the server refuses");

  statusCode = 200;
  await pass(15_000);
  streams[1].send(1, text(0, "Back"));
  streams[1].refuse();
  await pass(1100);
  assert.equal(streams.length, 3);
});

test("a sign-in that cannot be refreshed does not stop the retries", async () => {
  follower = new RunFollower("r1", {
    open: (url) => { const s = new FakeStream(url); streams.push(s); return s; },
    check: async () => 200,
    refreshSignIn: () => Promise.reject(new Error("offline")),
    steady: true, onView: () => {}, onEnd: () => {}, onGone: () => {},
  });
  streams[0].refuse();
  await pass(1100);
  assert.equal(streams.length, 2);
});

for (const [answer, meaning] of [[204, "has ended and has no more events"], [400, "cannot be continued from here"], [404, "no longer exists"]] as const) {
  test(`it stops for good when the reply ${meaning}`, async () => {
    follow();
    statusCode = answer;
    streams[0].refuse();
    await pass(60_000);
    assert.equal(gone, 1);
    assert.equal(checks.length, 1);
    assert.equal(streams.length, 1);
  });
}

test("closing it in the middle of a retry opens nothing and reports nothing", async () => {
  let answer = (_: number) => {};
  follower = new RunFollower("r1", {
    open: (url) => { const s = new FakeStream(url); streams.push(s); return s; },
    check: () => new Promise((resolve) => { answer = resolve; }),
    refreshSignIn: async () => {},
    steady: true, onView: (v) => views.push(v), onEnd: () => {}, onGone: () => void gone++,
  });
  streams[0].refuse();
  await pass(1100);
  const before = views.length;
  follower.close();
  answer(404);
  await pass(60_000);
  assert.equal(gone, 0);
  assert.equal(streams.length, 1);
  assert.equal(views.length, before);
});

test("a reset keeps the old text on screen until new text replaces it", async () => {
  follow();
  streams[0].send(1, text(0, "A first try at the answer"));
  await pass(600);
  streams[0].send(2, { type: "reset", data: { step: 0 } });
  await pass(600);
  assert.equal(shown(), "A first try at the answer");
  assert.equal(views.at(-1)!.status, "Luno is thinking…");

  streams[0].send(3, text(0, "Something else"));
  await pass(600);
  assert.equal(shown(), "Something else");
  assert.ok(views.slice(1).every((v) => v.text !== ""), "the text is never blank in between");
});

test("a rewrite that begins like the old text does not shrink it", async () => {
  follow();
  streams[0].send(1, text(0, "The sky is blue because"));
  await pass(600);
  streams[0].send(2, { type: "reset", data: { step: 0 } });
  streams[0].send(3, text(0, "The sky is"));
  await pass(600);
  streams[0].send(4, text(0, " blue because of scattering."));
  await pass(600);
  const lengths = views.map((v) => v.text.length);
  assert.equal(shown(), "The sky is blue because of scattering.");
  assert.deepEqual(lengths, [...lengths].sort((a, b) => a - b));
});

test("the status says what is happening while no text is arriving", async () => {
  follow(false);
  const status = async (seq: number, event: RunEventBody) => {
    streams[0].send(seq, event);
    await pass(80);
    return views.at(-1)!.status;
  };
  assert.equal(await status(1, step(0, "model", "started")), "Luno is thinking…");
  assert.equal(await status(2, step(1, "tool", "started", "Searching the web")), "Searching the web…");
  assert.equal(await status(3, step(2, "tool", "started", "Checking the weather in Oslo")), "Checking the weather in Oslo…");
  assert.equal(await status(4, step(2, "tool", "finished")), "Searching the web…");
  assert.equal(await status(5, { type: "takeover", data: { epoch: 2 } }), "Picking up where it left off…");
  assert.equal(await status(6, step(3, "model", "started")), "Picking up where it left off…", "until there is text again");
  assert.equal(await status(7, text(3, "Here it is")), null);
  assert.equal(await status(8, step(3, "model", "finished")), null);
});

test("a reply that stands still in the middle of its text says that it is not finished", async () => {
  follow(false);
  streams[0].send(1, text(0, "Half a sent"));
  await pass(1000);
  assert.equal(views.at(-1)!.status, null);
  await pass(2000);
  assert.deepEqual(views.at(-1), { text: "Half a sent", status: "Luno is thinking…", activity: [] });
  streams[0].send(2, text(0, "ence."));
  await pass(100);
  assert.deepEqual(views.at(-1), { text: "Half a sentence.", status: null, activity: [] });
});

test("the activity lists each tool once with its latest state, the code to run, and a change of server", async () => {
  follow(false);
  const tool = (n: number, state: "started" | "waiting" | "finished", input?: { code: string }): RunEventBody => ({ type: "step", data: { step: n, kind: "tool", name: "x", label: `Step ${n}`, state, input } });
  streams[0].send(1, step(0, "model", "started"));
  streams[0].send(2, tool(1, "started"));
  streams[0].send(3, tool(1, "finished"));
  streams[0].send(4, { type: "takeover", data: { epoch: 2 } });
  streams[0].send(5, tool(2, "waiting", { code: "print(1)" }));
  await pass(100);
  assert.deepEqual(views.at(-1)!.activity.map(({ label, state, code }) => [label, state, code]), [
    ["Step 1", "finished", undefined],
    ["Server stopped. Continued on another one", "finished", undefined],
    ["Step 2", "waiting", "print(1)"],
  ]);
  assert.equal(views.at(-1)!.status, "Step 2…");
});
