import { test, beforeEach, afterEach, after, mock } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { PYTHON_LIMITS, runPython } from "@/lib/python/runPython";

// The frame is played by the test here; the real one is tested in tests/browser/.
const { window } = new JSDOM("<!doctype html><body></body>", { url: "https://luno.example/" });
Object.assign(globalThis, { window, document: window.document });
beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"] }));
afterEach(() => {
  mock.timers.reset();
  window.document.body.innerHTML = "";
});
after(() => window.close());

const frames = () => [...window.document.querySelectorAll("iframe")];

/** Lets the newest frame load, and gives what it was sent and a way to answer. */
function open(frame = frames().at(-1)!) {
  const source = frame.contentWindow!;
  const sent: { token: string; code: string }[] = [];
  source.postMessage = ((message: never) => void sent.push(message)) as never;
  frame.dispatchEvent(new window.Event("load"));
  const say = (data: unknown, from: unknown = source) =>
    window.dispatchEvent(new window.MessageEvent("message", { data, source: from as never }));
  return { frame, sent, say, tell: (message: object) => say({ token: sent[0].token, ...message }) };
}

/** A PNG's first bytes, with its size in pixels. */
function png(width = 640, height = 480, bytes = 100) {
  const image = new Uint8Array(bytes);
  image.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(image.buffer).setUint32(16, width);
  new DataView(image.buffer).setUint32(20, height);
  return image;
}
const result = { type: "result", ok: true, stdout: "hi\n", stderr: "", images: [] };
const settled = async (run: Promise<unknown>) => (await Promise.race([run.then(() => true, () => true), new Promise((r) => setImmediate(() => r(false)))])) as boolean;

test("the code goes to a hidden frame that may only run scripts, and the frame is removed with the result", async () => {
  const progress: string[] = [];
  const run = runPython("print('hi')", { onProgress: (text) => progress.push(text) });
  const { frame, sent, tell } = open();

  assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
  assert.equal(frame.getAttribute("src"), "/python-sandbox.html");
  assert.equal(frame.hidden, true);
  assert.equal(sent[0].code, "print('hi')");
  assert.match(sent[0].token, /^[0-9a-f-]{36}$/);
  tell({ type: "progress", text: "Loading numpy" });
  tell({ type: "running" });
  mock.timers.tick(1_500);
  tell({ ...result, images: [png()], seconds: 0, extra: "x" });

  assert.deepEqual(await run, { ok: true, stdout: "hi\n", stderr: "", images: [png()], seconds: 1.5 });
  assert.deepEqual(progress, ["Loading numpy", "Running"]);
  assert.equal(frames().length, 0);
});

test("messages from another window, without the run's token or of another shape are ignored", async () => {
  const run = runPython("1");
  const { sent, say, tell } = open();
  const { token } = sent[0];
  tell({ type: "running" });

  say({ token, ...result }, window);
  say({ token, ...result }, null);
  say({ ...result });
  say({ ...result, token: "guess" });
  for (const data of [null, "result", 7, [token]]) say(data);
  tell({ type: "other" });
  for (const wrong of [{ ok: "yes" }, { stdout: 5 }, { stderr: {} }, { images: "x" }, { images: { length: 1 } }, { error: 5 }]) tell({ ...result, ...wrong });
  assert.equal(await settled(run), false);

  tell({ ...result, stdout: "real" });
  assert.equal((await run).stdout, "real");
});

test("a result is not accepted before the code was started", async () => {
  const run = runPython("1");
  const { tell } = open();

  tell(result);
  assert.equal(await settled(run), false);
  tell({ type: "running" });
  tell(result);
  assert.equal((await run).ok, true);
});

test("text and pictures are cut to size, and only sensible PNG pictures are kept", async () => {
  const run = runPython("1");
  const { tell } = open();
  const { text, error, images, imageBytes } = PYTHON_LIMITS;
  tell({ type: "running" });
  tell({
    ...result, ok: false, stdout: "a".repeat(text - 1) + "😀", stderr: "b".repeat(text * 2), error: "x".repeat(error) + "ValueError: last line",
    images: [png(640, 480, imageBytes + 1), png(20_000, 20_000), png(0, 5), new Uint8Array(100), png().subarray(0, 10), "png", null, ...Array.from({ length: images + 3 }, () => png())],
  });
  const { stdout, stderr, error: message, images: kept } = await run;

  assert.equal(stdout, "a".repeat(text - 1));
  assert.equal(stderr.length, text);
  assert.equal(message!.length, error);
  assert.match(message!, /ValueError: last line$/);
  assert.deepEqual(kept, Array.from({ length: images }, () => png()));

  const large = runPython("2"); // the limit on bytes is for all pictures together
  const other = open();
  other.tell({ type: "running" });
  other.tell({ ...result, images: [png(9, 9, imageBytes - 150), png(), png()] });
  assert.equal((await large).images.length, 2);
});

test("the code has 20 seconds from its start, however long loading took, and a second start gives no more", async () => {
  const run = runPython("while True: pass");
  const { tell } = open();
  mock.timers.tick(80_000);
  tell({ type: "running" });
  mock.timers.tick(19_000);
  tell({ type: "running" });
  assert.equal(await settled(run), false);
  mock.timers.tick(1_000);

  assert.deepEqual(await run, { ok: false, stdout: "", stderr: "", images: [], error: "Stopped: the code ran for more than 20 seconds.", seconds: 20 });
  assert.equal(frames().length, 0);
});

test("Python that does not load is given up, at once when the frame says so and after 90 seconds when it says nothing", async () => {
  const failed = runPython("1");
  open().tell({ type: "failed" });
  const silent = runPython("1");
  open();
  mock.timers.tick(90_000);

  for (const run of [failed, silent]) {
    assert.deepEqual(await run, { ok: false, stdout: "", stderr: "", images: [], error: "Python could not be loaded, so the code did not run.", seconds: 0 });
  }
  assert.equal(frames().length, 0);
});

test("cancelling removes the frame and rejects with the reason, also when it was cancelled before the start", async () => {
  const stop = new AbortController();
  const run = runPython("1", { signal: stop.signal });
  const { tell } = open();
  tell({ type: "running" });
  stop.abort(new Error("stopped"));

  await assert.rejects(run, /stopped/);
  assert.equal(frames().length, 0);
  await assert.rejects(runPython("1", { signal: stop.signal }), /stopped/);
  assert.equal(frames().length, 0);
});

test("two runs have their own frame and token, and one cannot answer for the other", async () => {
  const first = runPython("1");
  const a = open();
  const second = runPython("2");
  const b = open();
  assert.notEqual(a.sent[0].token, b.sent[0].token);
  a.tell({ type: "running" });
  b.tell({ type: "running" });

  a.say({ ...result, token: b.sent[0].token, stdout: "forged" });
  b.tell({ ...result, stdout: "b" });
  assert.equal((await second).stdout, "b");
  assert.equal(await settled(first), false);
  assert.deepEqual(frames(), [a.frame]);
  a.tell({ ...result, stdout: "a" });
  assert.equal((await first).stdout, "a");
});

test("characters the database cannot store are taken out of the texts, so the result can be sent", async () => {
  const run = runPython("1");
  const { tell } = open();
  tell({ type: "running" });
  tell({ ...result, stdout: "a\0b", stderr: "c\ud83dd", error: "e\0\ude00f" });

  const { stdout, stderr, error } = await run;
  assert.deepEqual([stdout, stderr, error], ["ab", "c\ufffdd", "e\ufffdf"]);
});
