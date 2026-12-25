import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execute } from "@/lib/engine/execute";
import { append, claim, loadRun, loadSteps, readEvents, requestStop } from "@/lib/engine/store";
import type { EngineDeps, Model, RunEvent, Tool } from "@/lib/engine/types";
import { createTestDb } from "../../helpers/pglite";
import { accepted, addPerson, everything } from "../../helpers/engine";
import { createWorld, depsWith, NOON, faulty, scripted, slowTool, type Act } from "../../helpers/world";

let pg: Awaited<ReturnType<typeof createTestDb>>;
let world: Awaited<ReturnType<typeof createWorld>>;
before(async () => {
  pg = await createTestDb();
  world = await createWorld(pg);
});
beforeEach(async () => {
  await pg.reset();
  world.reset();
  await addPerson(world.db, "ann");
});
after(() => pg.close());

const SORRY = "Something went wrong. Please try again.";
const down = new Error("503 from https://provider.example with details");
const start = (runId: string, deps: EngineDeps) => execute(runId, deps, { startedAt: world.clock.now() });
const events = async (runId: string): Promise<RunEvent[]> => (await readEvents(world.db, runId, 0))!.events;
/** The log in short: "text:Hello", "step:0 started". */
const short = (log: RunEvent[]) =>
  log.map((e) => (e.type === "text" ? `${e.data.step}:${e.data.text}` : e.type === "step" ? `${e.data.step} ${e.data.kind} ${e.data.state}` : e.type === "end" ? `end ${e.data.status}` : e.type));
const answerOf = async (runId: string) => {
  const last = (await events(runId)).at(-1)!;
  assert.ok(last.type === "end", "the last event is the end");
  return last.data;
};
/** Runs one reply with a scripted model to its end. */
async function reply(scripts: Act[][], more: Partial<EngineDeps> = {}) {
  const run = await accepted(world.db);
  const { model, requests } = scripted(world.clock, scripts);
  await world.until(start(run.id, depsWith(world, { model, ...more })));
  assert.deepEqual(await world.busy(), { sleepers: 0, queries: 0 }, "nothing keeps running");
  return { run, requests, log: await events(run.id) };
}

test("a plain answer is written, finished and saved", async () => {
  const { run, log, requests } = await reply([["Hel", 300, "lo", 300, " there"]]);
  assert.deepEqual(short(log), ["0 model started", "0:Hel", "0:lo", "0: there", "0 model finished", "end done"]);
  assert.deepEqual(await loadSteps(world.db, run.id), [{ index: 0, kind: "model", name: "answer", input: null, output: { text: "Hello there", toolCalls: [], model: "scripted" } }]);
  const { message } = await answerOf(run.id);
  assert.deepEqual([message.content, message.sources], ["Hello there", null]);
  assert.deepEqual([requests.length, requests[0].soFar, requests[0].toolsAllowed, requests[0].steps], [1, "", true, []]);
});

test("the last text and the finished mark are saved in one statement", async () => {
  const run = await accepted(world.db);
  const worker = faulty(world);
  const { model } = scripted(world.clock, [["All at once"]]);
  await world.until(start(run.id, depsWith(worker, { model })));
  const log = await events(run.id);
  assert.deepEqual(short(log).slice(1, 3), ["0:All at once", "0 model finished"]);
  assert.equal(worker.texts.filter((sql) => sql.includes('INSERT INTO "RunEvent"')).length, 3); // start, finish, end
});

test("text is saved in pieces of about 200 ms", async () => {
  const { log } = await reply([Array.from({ length: 100 }, (_, i) => [`${i} `, 20]).flat()]);
  const pieces = log.filter((e) => e.type === "text");
  assert.ok(pieces.length >= 9 && pieces.length <= 11, String(pieces.length));
});

test("the opening calls run first, then the model's, together, and each result is saved as it comes", async () => {
  const slow = slowTool(world.clock, 5000, async ({ q }) => ({ result: `slow ${q}` }));
  const fast = slowTool(world.clock, 1000, async ({ q }) => ({ result: `fast ${q}` }));
  let asked = 0;
  const { run, requests, log } = await reply([["Let me look.", { calls: [["slow", { q: "a" }], ["fast", { q: "b" }]] }], ["Done"]], {
    tools: { slow: slow.tool, fast: fast.tool },
    // Another answer the second time would move the model's step.
    opening: async () => (asked++ ? [] : [{ id: "opening", name: "fast", args: { q: "first" } }]),
  });
  assert.deepEqual(short(log), [
    "0 tool started",
    "0 tool finished",
    "1 model started",
    "1:Let me look.",
    "1 model finished",
    "2 tool started",
    "3 tool started",
    "3 tool finished",
    "2 tool finished",
    "4 model started",
    "4:Done",
    "4 model finished",
    "end done",
  ]);
  assert.deepEqual(log[0].data, { step: 0, kind: "tool", name: "fast", label: "Looking up first", state: "started" });
  assert.deepEqual(requests[0].steps.map((s) => s.output), [{ result: "fast first" }]);
  assert.deepEqual(requests[1].steps.map((s) => [s.index, (s.output as any).result]), [[0, "fast first"], [1, undefined], [2, "slow a"], [3, "fast b"]]);
  assert.deepEqual((await loadSteps(world.db, run.id))[2].input, { id: "call-0", name: "slow", args: { q: "a" } });
  assert.deepEqual((requests[1].steps[1].output as any).raw, ["as it came"]);
  assert.equal((await answerOf(run.id)).message.content, "Let me look.\n\nDone");
});

test("tools are allowed for as many rounds as given, the opening not counted, and calls beyond that are not run", async () => {
  const look = slowTool(world.clock, 10, async () => ({ result: 1 }));
  const call: Act = { calls: [["look", { q: "x" }]] };
  const { requests, log } = await reply([[call], [call], ["Answer", call]], {
    tools: { look: look.tool },
    opening: async () => [{ id: "o", name: "look", args: { q: "o" } }],
  });
  assert.deepEqual(requests.map((r) => r.toolsAllowed), [true, true, false]);
  assert.equal(look.runs.length, 3);
  assert.equal(short(log).at(-1), "end done");
});

test("a tool that is unknown or fails gives the model a failed result without details", async () => {
  const broken: Tool = { effect: "read", label: () => "Trying", run: async () => Promise.reject(down) };
  const { requests, log } = await reply([[{ calls: [["constructor", {}], ["broken", {}]] }], ["Sorry"]], { tools: { broken } });
  const [, unknown, failed] = requests[1].steps.map((s) => s.output as any);
  assert.deepEqual([unknown.failed, failed.failed], [true, true]);
  assert.ok(unknown.result.error && failed.result.error);
  assert.doesNotMatch(JSON.stringify(failed), /provider\.example/);
  assert.deepEqual(short(log).filter((e) => e.endsWith("failed")).sort(), ["1 tool failed", "2 tool failed"]);
});

test("sources are saved once each, the first six in the order they were found", async () => {
  const source = (n: number) => ({ title: `T${n}`, url: `https://example.com/${n}` });
  const look = slowTool(world.clock, 1, async ({ q }) => ({ result: 1, sources: q === "a" ? [1, 2, 3].map(source) : [{ title: "Again", url: source(2).url }, ...[4, 5, 6, 7].map(source)] }));
  const { run } = await reply([[{ calls: [["look", { q: "a" }], ["look", { q: "b" }]] }], ["Done"]], { tools: { look: look.tool } });
  assert.deepEqual((await answerOf(run.id)).message.sources, [1, 2, 3, 4, 5, 6].map(source));
});

test("a reply that failed before any text has no sources", async () => {
  const look = slowTool(world.clock, 1, async () => ({ result: 1, sources: [{ title: "T", url: "https://example.com" }] }));
  const { run } = await reply([[{ calls: [["look", {}]] }], [down], [down], [down]], { tools: { look: look.tool } });
  assert.deepEqual((await answerOf(run.id)).message.sources, null);
});

test("an emoji cut in two is saved whole, and characters Postgres refuses are left out", async () => {
  const { run, log } = await reply([["a \ud83d", 500, "\ude00 b\u0000c", 500, "\ud83d", 500, " d\ud83d"]]);
  const { message } = await answerOf(run.id);
  assert.equal(message.content, "a 😀 bc\ufffd d");
  assert.deepEqual(log.filter((e) => e.type === "text").map((e) => (e.data as any).text).join(""), message.content);
  assert.equal(((await loadSteps(world.db, run.id))[0].output as any).text, message.content);
});

test("a model that fails after some text is asked to go on from there, in the same step", async () => {
  const saved = "The river is long and wide";
  const { run, requests, log } = await reply([[saved, 300, down], [" and very cold."]]);
  assert.deepEqual(requests.map((r) => r.soFar), ["", saved]);
  assert.deepEqual(short(log), ["0 model started", `0:${saved}`, "0: and very cold.", "0 model finished", "end done"]);
  assert.equal((await answerOf(run.id)).message.content, `${saved} and very cold.`);
  assert.equal(((await loadSteps(world.db, run.id))[0].output as any).text, `${saved} and very cold.`);
});

test("text that was not saved yet when the model failed is kept too", async () => {
  const { requests } = await reply([["The quick brown fox jumps", down], [" and good."]]);
  assert.equal(requests[1].soFar, "The quick brown fox jumps");
});

test("the start of a continuation is held back until it can be joined", async () => {
  const saved = "Intro. The river is long and wide";
  const { run, log } = await reply([[saved, 300, down], ["The river is long", 1000, " and wide", 1000, ", and cold.", "x".repeat(200), 1000, "!"]]);
  const pieces = log.filter((e) => e.type === "text").map((e) => (e.data as any).text);
  assert.deepEqual(pieces, [saved, `, and cold.${"x".repeat(200)}`, "!"]);
  assert.equal((await answerOf(run.id)).message.content, `${saved}, and cold.${"x".repeat(200)}!`);
});

test("exactly 200 characters of a continuation are held back", async () => {
  const saved = "The river is long and wide";
  const { log } = await reply([[saved, 300, down], [..."x".repeat(199), 1000, "y", 1000, "z"]]);
  const pieces = log.filter((e) => e.type === "text");
  assert.deepEqual(pieces.map((e) => (e.data as any).text), [saved, `${"x".repeat(199)}y`, "z"]);
});

test("a model that starts again, or says nothing, has its step written afresh", async () => {
  const saved = "Here are three good reasons to visit Lisbon in the spring";
  for (const second of [[`${saved.slice(0, 40)} now${"x".repeat(200)}`, 5000, "never read"], [], ["  "]] as Act[][]) {
    const { run, requests, log } = await reply([[saved, 300, down], second, ["A fresh answer."]]);
    assert.deepEqual(requests.map((r) => r.soFar), ["", saved, ""]);
    assert.deepEqual(short(log), ["0 model started", `0:${saved}`, "reset", "0:A fresh answer.", "0 model finished", "end done"]);
    assert.equal((await answerOf(run.id)).message.content, "A fresh answer.");
  }
});

test("a text that is too short to be recognised is written again instead of continued", async () => {
  for (const saved of ["The capital of", "ha ha ha ha ha ha ha ha ha"]) {
    const { run, requests, log } = await reply([[saved, 300, down], ["The capital of France is Paris."]]);
    assert.deepEqual(requests.map((r) => r.soFar), ["", ""]);
    assert.deepEqual(short(log).slice(1, 4), [`0:${saved}`, "reset", "0:The capital of France is Paris."]);
    assert.equal((await answerOf(run.id)).message.content, "The capital of France is Paris.");
  }
});

test("a continuation that only calls a tool keeps the text", async () => {
  const look = slowTool(world.clock, 1, async () => ({ result: 1 }));
  const { run, log } = await reply([["Let me check that for you", 300, down], [{ calls: [["look", {}]] }], ["Done"]], { tools: { look: look.tool } });
  assert.ok(!short(log).includes("reset"));
  assert.equal((await answerOf(run.id)).message.content, "Let me check that for you\n\nDone");
});

test("a step that fails three times ends the run, keeping the text and adding a friendly line", async () => {
  // The second try writes enough to be joined; the third does not, so its text is dropped.
  const more = " and more".repeat(25);
  const { run, requests, log } = await reply([["Half an answer to that", 300, down], [more, 300, down], ["Half", 300, down]]);
  assert.equal(requests.length, 3);
  assert.deepEqual(short(log).slice(-3), ["0 model failed", `1:${SORRY}`, "end failed"]);
  const { status, message } = await answerOf(run.id);
  assert.deepEqual([status, message.content], ["failed", `Half an answer to that${more}\n\n${SORRY}`]);
  assert.doesNotMatch(JSON.stringify(log), /provider\.example/);
});

test("a model that failed is asked again after a pause that grows, which Stop cuts short", async () => {
  const asked: number[] = [];
  const failing: Model = { stream: async () => (asked.push(world.clock.now()), Promise.reject(down)) };
  const run = await accepted(world.db);
  await world.until(start(run.id, depsWith(world, { model: failing })));
  assert.deepEqual(asked.slice(1).map((time, i) => time - asked[i]), [1000, 2000]);

  asked.length = 0;
  const stopped = await accepted(world.db);
  const work = start(stopped.id, depsWith(world, { model: failing }));
  await world.pass(500);
  await requestStop(world.db, stopped.id, "ann");
  await world.until(work);
  assert.equal((await answerOf(stopped.id)).status, "stopped");
  assert.ok(asked.length <= 2);
});

test("errors the reply goes on after are handed to the log, a refused write once", async () => {
  const run = await accepted(world.db);
  const lines: string[] = [];
  let refuse = 0;
  const flaky = { ...world, db: { query: async (sql: string, params?: unknown[]) => (refuse-- > 0 ? Promise.reject(new Error("refused")) : world.db.query<any>(sql, params)) } };
  const broken: Tool = { effect: "read", label: () => "Trying", run: async () => ((refuse = 6), Promise.reject(down)) };
  const { model } = scripted(world.clock, [[{ calls: [["broken", {}]] }], [down], ["Done"]]);
  const log = (what: string, error: unknown) => void lines.push(`${what}: ${(error as Error).message}`);
  await world.until(start(run.id, depsWith(flaky, { model, tools: { broken }, opening: async () => Promise.reject(new Error("no opening")), log })));
  assert.equal((await answerOf(run.id)).status, "done");
  assert.deepEqual(lines, ["Opening failed: no opening", `Tool broken failed: ${down.message}`, "Saving failed: refused", `Model call failed: ${down.message}`]);
});

test("a reply that the provider stopped because of its content is not asked for again", async () => {
  const blocked = Object.assign(new Error("blocked"), { code: "ERR_BLOCKED" });
  const { run, requests } = await reply([["The first part", blocked]]);
  assert.equal(requests.length, 1);
  const { status, message } = await answerOf(run.id);
  assert.deepEqual([status, message.content], ["failed", `The first part\n\n${SORRY}`]);
});

test("an answer that is empty or only blanks is a failed try, and leaves no text", async () => {
  const again = await reply([[], ["\n \u0000 ", 500], ["Here"]]);
  assert.deepEqual(short(again.log), ["0 model started", "0:Here", "0 model finished", "end done"]);
  const never = await reply([[], [" "], ["\n"]]);
  assert.equal((await answerOf(never.run.id)).message.content, SORRY);
});

test("a model that is silent for 60 seconds is stopped and tried again, one that keeps writing is not", async () => {
  const { requests, run } = await reply([["Slow and quiet", 59_000, " but still", 59_000, " alive", 61_000, "never read"], [" again"]]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].signal.aborted, true);
  assert.equal((await answerOf(run.id)).message.content, "Slow and quiet but still alive again");
});

test("a silent worker keeps its run", async () => {
  const run = await accepted(world.db);
  const { model } = scripted(world.clock, [[55_000, "Hi"]]);
  const work = start(run.id, depsWith(world, { model }));
  await world.pass(1000);
  for (let i = 0; i < 50; i++) {
    assert.equal(await claim(world.db, run.id), null);
    await world.pass(1000);
  }
  await world.until(work);
  assert.equal((await loadRun(world.db, run.id))!.takeovers, 0);
});

test("a run someone else holds, or that ended, is left alone", async () => {
  const run = await accepted(world.db);
  await claim(world.db, run.id);
  const { model, requests } = scripted(world.clock, []);
  const before = await everything(world.db);
  await world.until(start(run.id, depsWith(world, { model })));
  await world.until(start("missing", depsWith(world, { model })));
  assert.deepEqual([await everything(world.db), requests.length], [before, 0]);
});

// Stop

test("Stop is noticed within about 2 seconds, keeps what was written and stops the model", async () => {
  for (const script of [["Some text", 100_000], [100_000]] as Act[][]) {
    const run = await accepted(world.db);
    const { model, requests } = scripted(world.clock, [script]);
    const work = start(run.id, depsWith(world, { model }));
    await world.pass(5000);
    assert.deepEqual(await requestStop(world.db, run.id, "ann"), { claimable: false });
    const pressed = world.clock.now();
    await world.until(work);
    assert.ok(world.clock.now() - pressed <= 2200, String(world.clock.now() - pressed));
    assert.equal(requests[0].signal.aborted, true);
    const { status, message } = await answerOf(run.id);
    assert.deepEqual([status, message.content], ["stopped", typeof script[0] === "string" ? "Some text" : ""]);
    assert.deepEqual(await world.busy(), { sleepers: 0, queries: 0 });
  }
});

test("Stop during a tool ends the run without its result", async () => {
  const run = await accepted(world.db);
  const look = slowTool(world.clock, 100_000, async () => ({ result: 1 }));
  const { model } = scripted(world.clock, [["Looking", { calls: [["look", {}], ["look", {}]] }]]);
  const work = start(run.id, depsWith(world, { model, tools: { look: look.tool } }));
  await world.pass(5000);
  await requestStop(world.db, run.id, "ann");
  await world.until(work);
  const { status, message } = await answerOf(run.id);
  assert.deepEqual([status, message.content], ["stopped", "Looking"]);
  assert.deepEqual(await world.busy(), { sleepers: 0, queries: 0 });
});

test("a stopped run without a worker is ended by the next one, without asking the model", async () => {
  for (const status of ["queued", "waiting", "running"]) {
    const run = await accepted(world.db);
    if (status !== "queued") {
      await claim(world.db, run.id);
      await pg.query(`UPDATE "Run" SET status = $2, "leaseUntil" = engine_now() + interval '1 minute' WHERE id = $1`, [run.id, status]);
      if (status === "running") await world.pass(60_001);
    }
    assert.deepEqual(await requestStop(world.db, run.id, "ann"), { claimable: true });
    const { model, requests } = scripted(world.clock, []);
    await world.until(start(run.id, depsWith(world, { model })));
    assert.deepEqual([(await answerOf(run.id)).status, requests.length], ["stopped", 0], status);
  }
});

test("text that a model still writes after Stop is not added", async () => {
  const run = await accepted(world.db);
  const model: Model = {
    stream: async ({ signal }, onText) => {
      onText("Some text");
      await world.clock.sleep(100_000, signal);
      onText(" too late");
      throw signal.reason;
    },
  };
  const work = start(run.id, depsWith(world, { model }));
  await world.pass(3000);
  await requestStop(world.db, run.id, "ann");
  await world.until(work);
  assert.equal((await answerOf(run.id)).message.content, "Some text");
});

test("the worker waits for every tool to stop before it is done", async () => {
  const run = await accepted(world.db);
  let running = 0;
  const windingDown = (ms: number): Tool => ({
    effect: "read",
    label: () => "Working",
    run: async (_, { signal }) => {
      running++;
      await world.clock.sleep(100_000, signal);
      await world.clock.sleep(ms);
      running--;
      throw signal.reason;
    },
  });
  const { model } = scripted(world.clock, [[{ calls: [["quick", {}], ["slow", {}]] }]]);
  const work = start(run.id, depsWith(world, { model, tools: { quick: windingDown(0), slow: windingDown(500) } }));
  await world.pass(3000);
  await requestStop(world.db, run.id, "ann");
  await world.until(work);
  assert.equal(running, 0);
});

for (const what of ["opening", "model", "tool"] as const) {
  test(`${what === "opening" ? "an" : "a"} ${what} that never settles does not keep the run after Stop or at a hand-over`, async () => {
    const never = new Promise<never>(() => {});
    const { model } = scripted(world.clock, [["Working on it", { calls: [["look", {}]] }]]);
    const deps = (): EngineDeps =>
      depsWith(world, {
        opening: () => (what === "opening" ? never : Promise.resolve([])),
        model: what === "tool" ? model : { stream: () => never },
        tools: { look: { effect: "read", label: () => "Looking", run: () => never } },
      });

    const stopped = await accepted(world.db);
    const work = start(stopped.id, deps());
    await world.pass(3000);
    await requestStop(world.db, stopped.id, "ann");
    const pressed = world.clock.now();
    await world.until(work);
    assert.equal((await answerOf(stopped.id)).status, "stopped");
    assert.ok(world.clock.now() - pressed <= 3500, String(world.clock.now() - pressed));

    const handedOver = await accepted(world.db);
    const from = world.clock.now();
    const other = scripted(world.clock, [["Working on it", { calls: [["look", {}]] }]]);
    await world.until(execute(handedOver.id, { ...deps(), ...(what === "tool" ? { model: other.model } : {}) }, { startedAt: from - 267_000 }));
    assert.ok(world.clock.now() - from <= 4500, String(world.clock.now() - from));
    assert.equal((await loadRun(world.db, handedOver.id))!.status, "queued");
    assert.deepEqual(await world.busy(), { sleepers: 0, queries: 0 });
  });
}

test("a reply goes on without an opening that gives no answer, and with a model after one that never settled", async () => {
  const { run } = await reply([["Hi"]], { opening: () => new Promise(() => {}) });
  assert.equal((await answerOf(run.id)).message.content, "Hi");
  assert.ok(world.clock.now() - NOON < 10_000);

  const next = await accepted(world.db);
  const { model } = scripted(world.clock, [["A fresh answer."]]);
  let calls = 0;
  let late: ((text: string) => void) | undefined;
  const stuck: Model = { stream: (request, onText) => (calls++ ? model.stream(request, onText) : ((late = onText), new Promise(() => {}))) };
  const work = start(next.id, depsWith(world, { model: { stream: (request, onText) => (late?.("from the old call"), stuck.stream(request, onText)) } }));
  await world.until(work);
  assert.equal((await answerOf(next.id)).message.content, "A fresh answer.");
});

test("a tool that answers an abort with a failed result is run again by the next worker", async () => {
  const run = await accepted(world.db);
  let runs = 0;
  const look: Tool = {
    effect: "read",
    label: () => "Looking",
    run: async (_, { signal }) => {
      runs++;
      await world.clock.sleep(5000, signal);
      return signal.aborted ? { result: { error: "cancelled" }, failed: true } : { result: "found" };
    },
  };
  const { model } = scripted(world.clock, [[{ calls: [["look", {}]] }], ["Done"]]);
  await world.until(execute(run.id, depsWith(world, { model, tools: { look } }), { startedAt: world.clock.now() - 268_000 }));
  assert.equal((await loadSteps(world.db, run.id))[1].output, null);
  await world.until(start(run.id, depsWith(world, { model, tools: { look } })));
  assert.equal(runs, 2);
  assert.deepEqual((await loadSteps(world.db, run.id))[1].output, { result: "found" });
});

test("a label that fails does not fail the reply", async () => {
  const look = slowTool(world.clock, 1, async () => ({ result: "found" }));
  look.tool.label = () => {
    throw new Error("odd arguments");
  };
  const { run, requests } = await reply([[{ calls: [["look", {}]] }], ["Done"]], { tools: { look: look.tool } });
  assert.deepEqual(requests[1].steps[1].output, { result: "found" });
  assert.equal((await answerOf(run.id)).status, "done");
});

test("a worker does not end while one of its writes is still running", async () => {
  const run = await accepted(world.db);
  const worker = faulty(world, () => world.clock.sleep(4000), 6); // ending the run takes long enough for a renewal
  const { model } = scripted(world.clock, [["Hi"]]);
  let calls = 0;
  await world.until(start(run.id, depsWith(worker, { model })).then(() => void (calls = worker.calls)));
  await world.pass(5000);
  assert.ok(worker.calls > 6);
  assert.equal(calls, worker.calls);
});

// Handing over

test("270 seconds after its function started a worker hands the run over, and the next one goes on from the text", async () => {
  const run = await accepted(world.db);
  const first = scripted(world.clock, [[900, ...Array.from({ length: 400 }, (_, i) => [`${i} `, 1000]).flat()]]);
  const began = world.clock.now();
  await world.until(execute(run.id, depsWith(world, { model: first.model }), { startedAt: began - 100_050 }));
  assert.equal(world.clock.now() - began, 169_950); // 50 ms after a piece of text that was not saved yet
  assert.deepEqual([(await loadRun(world.db, run.id))!.status, first.requests[0].signal.aborted], ["queued", true]);
  assert.deepEqual(await world.busy(), { sleepers: 0, queries: 0 });

  const second = scripted(world.clock, [["and done."]]);
  await world.until(start(run.id, depsWith(world, { model: second.model })));
  const text = second.requests[0].soFar;
  assert.ok(text.startsWith("0 1 2 ") && text.endsWith("169 "), text.slice(-20));
  assert.equal((await answerOf(run.id)).message.content, `${text}and done.`);
  assert.ok(!short(await events(run.id)).includes("takeover"));
});

test("a function without time left does not take a run", async () => {
  const run = await accepted(world.db);
  const { model } = scripted(world.clock, []);
  await world.until(execute(run.id, depsWith(world, { model }), { startedAt: world.clock.now() - 270_000 }));
  assert.equal((await loadRun(world.db, run.id))!.epoch, 0);
});

// Taking over

test("a takeover is written by the new worker, also one that an earlier worker died before writing", async () => {
  const run = await accepted(world.db);
  await claim(world.db, run.id);
  await world.pass(8001);
  await claim(world.db, run.id);
  await world.pass(8001);
  const { model } = scripted(world.clock, [["Hi"]]);
  await world.until(start(run.id, depsWith(world, { model })));
  const log = await events(run.id);
  assert.deepEqual(short(log), ["takeover", "takeover", "0 model started", "0:Hi", "0 model finished", "end done"]);
  assert.deepEqual(log[0].data, { epoch: 3 });
});

test("a run whose workers keep dying ends as failed after 5 takeovers", async () => {
  const run = await accepted(world.db);
  for (let i = 0; i < 6; i++) {
    await claim(world.db, run.id);
    await world.pass(8001);
  }
  const { model, requests } = scripted(world.clock, []);
  await world.until(start(run.id, depsWith(world, { model })));
  assert.deepEqual([(await answerOf(run.id)).status, (await answerOf(run.id)).message.content, requests.length], ["failed", SORRY, 0]);

  const other = await accepted(world.db);
  for (let i = 0; i < 5; i++) {
    await claim(world.db, other.id);
    await world.pass(8001);
  }
  await world.until(start(other.id, depsWith(world, { model: scripted(world.clock, [["Made it"]]).model })));
  assert.equal((await answerOf(other.id)).status, "done");
});

test("a step that was running when the takeovers ran out is marked as failed", async () => {
  const run = await accepted(world.db);
  const worker = faulty(world, "dies after", 6); // after the tool of the first turn was begun
  const look = slowTool(world.clock, 100, async () => ({ result: 1 }));
  void start(run.id, depsWith(worker, { model: scripted(world.clock, [[{ calls: [["look", { q: "x" }]] }]]).model, tools: { look: look.tool } }));
  await world.pass(9000);
  await pg.query(`UPDATE "Run" SET takeovers = 5`);
  await world.until(start(run.id, depsWith(world, { model: scripted(world.clock, []).model, tools: { look: look.tool } })));
  assert.deepEqual(short(await events(run.id)).slice(-3), ["1 tool failed", `2:${SORRY}`, "end failed"]);
});

test("a run that is handed over for ever ends as failed after 20 claims", async () => {
  const run = await accepted(world.db);
  await pg.query(`UPDATE "Run" SET epoch = 19`);
  await world.until(execute(run.id, depsWith(world, { model: scripted(world.clock, [["a ", 200_000]]).model }), { startedAt: world.clock.now() - 240_000 }));
  assert.equal((await loadRun(world.db, run.id))!.status, "queued");
  const { model, requests } = scripted(world.clock, []);
  await world.until(start(run.id, depsWith(world, { model })));
  assert.equal(requests.length, 0);
  const { status, message } = await answerOf(run.id);
  assert.deepEqual([status, message.content], ["failed", `a \n\n${SORRY}`]);
});

test("an answer that was complete is saved as done, however often the run was taken", async () => {
  const run = await accepted(world.db);
  const worker = faulty(world, "dies before", 6); // claim, steps, events, start, finish, and then the end
  void start(run.id, depsWith(worker, { model: scripted(world.clock, [["Whole"]]).model }));
  await world.pass(9000);
  assert.deepEqual(short(await events(run.id)), ["0 model started", "0:Whole", "0 model finished"]);
  await pg.query(`UPDATE "Run" SET takeovers = 9, epoch = 30`);
  await requestStop(world.db, run.id, "ann");
  const { model, requests } = scripted(world.clock, []);
  await world.until(start(run.id, depsWith(world, { model })));
  const { status, message } = await answerOf(run.id);
  assert.deepEqual([status, message.content, requests.length], ["done", "Whole", 0]);
});

test("a worker that is replaced while it sleeps stops the model and writes nothing more", async () => {
  const run = await accepted(world.db);
  const worker = faulty(world, "freezes", 5);
  const old = scripted(world.clock, [["Old", 100_000, "older"]]);
  const oldWork = start(run.id, depsWith(worker, { model: old.model }));
  await world.pass(15_000);
  await world.until(start(run.id, depsWith(world, { model: scripted(world.clock, [["New"]]).model })));
  const saved = await everything(world.db);
  await world.until(oldWork);
  assert.equal(old.requests[0].signal.aborted, true);
  assert.deepEqual(await everything(world.db), saved);
  assert.deepEqual(await world.busy(), { sleepers: 0, queries: 0 });
});

test("a replaced worker stops at its next write, whatever the new one has saved by then", async () => {
  for (const saved of [0, 1]) {
    const run = await accepted(world.db);
    const { model, requests } = scripted(world.clock, [["Old", 5000, "er", 100_000]]);
    const work = start(run.id, depsWith(world, { model }));
    await world.pass(4900);
    await pg.query(`UPDATE "Run" SET "leaseUntil" = engine_now() - interval '1 second' WHERE id = $1`, [run.id]);
    const next = (await claim(world.db, run.id))!;
    // As many events as the old worker is about to save, so that the numbers alone look right.
    if (saved) await append(world.db, { runId: run.id, epoch: next.epoch, seq: next.seq }, [{ type: "takeover", data: { epoch: 2 } }]);
    const from = world.clock.now();
    await world.until(work);
    assert.ok(world.clock.now() - from <= 2200, String(world.clock.now() - from));
    assert.equal(requests[0].signal.aborted, true);
  }
});

test("a database call that never returns does not keep a worker from handing over or stopping", async () => {
  const never = new Promise<never>(() => {});
  for (const stop of [false, true]) {
    const run = await accepted(world.db);
    let calls = 0;
    const stuck = { ...world, db: { query: async (sql: string, params?: unknown[]) => (++calls === 6 ? never : world.db.query<any>(sql, params)) } };
    const { model, requests } = scripted(world.clock, [["Some text", 400_000]]);
    const work = execute(run.id, depsWith(stuck, { model }), { startedAt: world.clock.now() - 230_000 });
    await world.pass(6000);
    if (stop) await requestStop(world.db, run.id, "ann");
    await world.until(work);
    assert.equal(requests[0].signal.aborted, true);
    assert.deepEqual([(await loadRun(world.db, run.id))!.status, (await loadRun(world.db, run.id))!.epoch], [stop ? "stopped" : "queued", 1]);
    assert.deepEqual(short(await events(run.id)).slice(0, 2), ["0 model started", "0:Some text"]);
  }
});

test("when the chat or the account is deleted the worker stops quietly and nothing comes back", async () => {
  for (const [what, left] of [[`DELETE FROM "Chat"`, 2], [`DELETE FROM "User" WHERE id = 'ann'`, 1]] as const) {
    const run = await accepted(world.db);
    const { model, requests } = scripted(world.clock, [["Hello", 100_000]]);
    const work = start(run.id, depsWith(world, { model }));
    await world.pass(5000);
    await pg.query(what);
    await world.until(work);
    assert.equal(requests[0].signal.aborted, true);
    const all = await everything(world.db);
    assert.deepEqual([all.User.length, all.Chat, all.Message, all.Run, all.RunStep, all.RunEvent], [left, [], [], [], [], []]);
  }
});

test("a worker that cannot reach the database gives up, and the run can be continued later", async () => {
  const run = await accepted(world.db);
  let down = false;
  const flaky = { ...world, db: { query: async (sql: string, params?: unknown[]) => (down ? Promise.reject(new Error("no database")) : world.db.query<any>(sql, params)) } };
  const { model, requests } = scripted(world.clock, [["Hello to all of you", 100, " out there", 100_000]]);
  const work = start(run.id, depsWith(flaky, { model }));
  await world.pass(3000);
  down = true;
  const from = world.clock.now();
  await world.until(work);
  assert.ok(world.clock.now() - from < 30_000);
  assert.equal(requests[0].signal.aborted, true);
  assert.deepEqual(await world.busy(), { sleepers: 0, queries: 0 });

  await world.until(start(run.id, depsWith(world, { model: scripted(world.clock, [[" again"]]).model })));
  assert.equal((await answerOf(run.id)).message.content, "Hello to all of you out there again");
});

test("a database that refuses for a few seconds loses nothing", async () => {
  const run = await accepted(world.db);
  let down = false;
  const flaky = { ...world, db: { query: async (sql: string, params?: unknown[]) => (down ? Promise.reject(new Error("no database")) : world.db.query<any>(sql, params)) } };
  const work = start(run.id, depsWith(flaky, { model: scripted(world.clock, [["a", 1000, "b", 1000, "c", 1000, "d", 1000, "e"]]).model }));
  await world.pass(1500);
  down = true;
  await world.pass(5000);
  down = false;
  await world.until(work);
  assert.equal((await answerOf(run.id)).message.content, "abcde");
  assert.equal((await loadRun(world.db, run.id))!.epoch, 1);
});

test("an opening that was begun is taken from the saved steps, whatever opening() says later", async () => {
  // The first worker dies during its opening, or after it.
  for (const calls of [4, 5, 6, 7]) {
    for (const later of [async () => [], async () => Promise.reject(down), async () => [{ id: "x", name: "look", args: { q: "else" } }]]) {
      const run = await accepted(world.db);
      const look: Tool = {
        effect: "read",
        label: () => "Looking",
        run: async ({ q }, { signal }) => {
          await world.clock.sleep(q === "a" ? 300 : 100, signal);
          return { result: q };
        },
      };
      const opening = async () => ["a", "b"].map((q) => ({ id: q, name: "look", args: { q } }));
      const worker = faulty(world, "dies after", calls); // claim, steps, events, start a, start b, finish b, finish a
      void start(run.id, depsWith(worker, { model: scripted(world.clock, []).model, opening, tools: { look } }));
      await world.pass(9000);
      const from = world.clock.now();
      const { model, requests } = scripted(world.clock, [["Done"]]);
      await world.until(start(run.id, depsWith(world, { model, opening: later, tools: { look } })));
      const { status } = await answerOf(run.id);
      const used = requests[0].steps.map((s) => (s.output as any).result);
      assert.deepEqual([status, used], ["done", calls === 4 ? ["a"] : ["a", "b"]], `died after call ${calls}`);
      assert.ok(world.clock.now() - from < 2000);
    }
  }
});

test("an opening that fails does not fail the reply", async () => {
  const { run } = await reply([["Hi"]], { opening: async () => Promise.reject(down) });
  assert.equal((await answerOf(run.id)).status, "done");
});
