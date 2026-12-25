import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execute } from "@/lib/engine/execute";
import { claim, createRun, finishRun, finishStep, finishWaiting, loadRun, loadSteps, readEvents, requestStop, startStep, type Send } from "@/lib/engine/store";
import { textOf } from "@/lib/engine/transcript";
import type { Db, EngineDeps, SavedSource, StepRow, Tool } from "@/lib/engine/types";
import { createTestDb } from "../../helpers/pglite";
import { accepted, addPerson, everything, mark, send, working } from "../../helpers/engine";
import { createWorld, depsWith, faulty, scripted, slowTool, type Act } from "../../helpers/world";

let pg: Awaited<ReturnType<typeof createTestDb>>;
let world: Awaited<ReturnType<typeof createWorld>>;
before(async () => {
  pg = await createTestDb();
  world = await createWorld(pg);
});
beforeEach(async () => {
  await pg.reset();
  world.reset();
  await addPerson(world.db, "ann", { nickname: "Annie" });
  await addPerson(world.db, "bob");
});
after(() => pg.close());

const start = (runId: string, deps: EngineDeps) => world.until(execute(runId, deps, { startedAt: world.clock.now() }));
const events = async (runId: string) => (await readEvents(world.db, runId, 0))!.events;
const memories = () => pg.query(`SELECT "userId", text FROM "Memory" ORDER BY id`);
const changesNothing = async (what: () => Promise<unknown>) => {
  const before = await everything(world.db);
  const result = await what();
  assert.deepEqual(await everything(world.db), before);
  return result;
};
const file = (id: string) => ({ id, name: `${id}.txt`, mimeType: "text/plain", data: "YQ==" });
/** A run that has ended, with its answer. */
async function answered(more: Partial<Send> = {}) {
  const { run, at } = await working(world.db, more);
  const { message } = (await finishRun(world.db, at, { status: "done", content: "Hello", sources: [], events: [] }))!;
  return { run, message };
}

// Memories

test("a memory is saved with its step, once, for the person of the run", async () => {
  const { at } = await working(world.db);
  await startStep(world.db, at, { index: 0, kind: "tool", name: "remember", input: {} }, [mark(0, "started")]);
  const save = () => finishStep(world.db, { ...at, seq: 1 }, { index: 0, output: { result: "ok", memory: "Likes tea" } }, [mark(0, "finished")]);
  assert.ok(await save());
  assert.equal(await save(), null);
  assert.deepEqual(await memories(), [{ userId: "ann", text: "Likes tea" }]);
});

test("only a tool that changes the person's own data can keep a memory, and never from a private chat", async () => {
  const tool = (effect: Tool["effect"]): Tool => ({ effect, label: () => "Remembering", run: async () => ({ result: "ok", memory: effect }) });
  const script: Act[][] = [[{ calls: [["remember", {}], ["look", {}]] }], ["Done"]];
  for (const isPrivate of [true, false]) {
    const run = await accepted(world.db, { isPrivate });
    await start(run.id, depsWith(world, { model: scripted(world.clock, script).model, tools: { remember: tool("own-data"), look: tool("read") } }));
    assert.equal((await loadRun(world.db, run.id))!.status, "done");
    assert.deepEqual(await memories(), isPrivate ? [] : [{ userId: "ann", text: "own-data" }]);
  }
});

// Code that the page runs

const python: Tool = { effect: "browser", label: () => "Running Python", run: async () => Promise.reject(new Error("never called")) };
const asks: Act[] = [{ calls: [["run_python", { code: "print(1)" }]] }];

test("code is given to the page, the run waits, and its result is saved once and only from the owner", async () => {
  const run = await accepted(world.db);
  const { model, requests } = scripted(world.clock, [asks, ["It is 1."]]);
  const deps = depsWith(world, { model, tools: { run_python: python } });
  await start(run.id, deps);

  const waiting = (await readEvents(world.db, run.id, 0))!;
  assert.deepEqual([waiting.status, waiting.claimable], ["waiting", false]);
  assert.deepEqual(waiting.events.at(-1)!.data, { step: 1, kind: "tool", name: "run_python", label: "Running Python", state: "waiting", input: { code: "print(1)" } });

  const output = { result: { ok: true, stdout: "1", stderr: "", images: 0 }, images: [] };
  const answer = { runId: run.id, userId: "ann", index: 1, output };
  assert.equal(await changesNothing(() => finishWaiting(world.db, { ...answer, userId: "bob" })), false);
  assert.equal(await changesNothing(() => finishWaiting(world.db, { ...answer, index: 0 })), false);
  assert.equal(await finishWaiting(world.db, answer), true);
  assert.equal(await changesNothing(() => finishWaiting(world.db, answer)), false);
  assert.deepEqual((await events(run.id)).at(-1)!.data, { step: 1, kind: "tool", name: "run_python", label: "Running Python", state: "finished" });

  await start(run.id, deps);
  assert.deepEqual(requests[1].steps[1].output, output);
  const log = await events(run.id);
  assert.deepEqual([textOf(log), log.at(-1)!.type, (await loadRun(world.db, run.id))!.takeovers], ["It is 1.", "end", 0]);
});

test("code and another tool asked for together both run, whichever comes first", async () => {
  // Without an answer from the page the worker ends the code's step itself, after the step of the later tool.
  for (const [names, answers] of [[["run_python", "look"], true], [["look", "run_python"], true], [["run_python", "look"], false]] as const) {
    const run = await accepted(world.db);
    const calls = names.map((name): [string, Record<string, unknown>] => [name, { code: "print(1)", q: "tea" }]);
    const { model, requests } = scripted(world.clock, [[{ calls }], ["Done"]]);
    const look = slowTool(world.clock, 50, async () => ({ result: "found" }));
    const deps = depsWith(world, { model, tools: { run_python: python, look: look.tool } });
    await start(run.id, deps);
    const index = names.indexOf("run_python") + 1;
    assert.equal((await loadRun(world.db, run.id))!.status, "waiting");
    if (answers) assert.ok(await finishWaiting(world.db, { runId: run.id, userId: "ann", index, output: { result: "ran" } }));
    else await world.pass(121_000);
    await start(run.id, deps);
    const saved = (await loadRun(world.db, run.id))!;
    assert.deepEqual([saved.status, saved.takeovers, look.runs.length], ["done", 0, 1]);
    assert.deepEqual(requests[1].steps.map((step) => step.index), [0, 1, 2]);
  }
});

test("a run left with a gap in its saved steps goes on in the right order, or fails in a step of its own", async () => {
  for (const takeovers of [0, 5]) {
    const run = await accepted(world.db);
    const look = slowTool(world.clock, 50, async () => ({ result: "found" }));
    const { model, requests } = scripted(world.clock, [[{ calls: [["run_python", { code: "print(1)" }], ["look", { q: "tea" }]] }], ["Done"]]);
    const tools = { run_python: python, look: look.tool };
    const dying = faulty(world);
    const query: Db["query"] = (sql, params) => (sql.includes("interval '2 minutes'") ? ((dying.dead = true), new Promise(() => {})) : dying.db.query(sql, params));
    void execute(run.id, depsWith({ clock: dying.clock, db: { query } }, { model, tools }), { startedAt: world.clock.now() });
    await world.pass(9000);
    assert.deepEqual((await loadSteps(world.db, run.id)).map((step) => step.index), [0, 2]);
    await pg.query(`UPDATE "Run" SET takeovers = $2 WHERE id = $1`, [run.id, takeovers]);

    const deps = depsWith(world, { model, tools });
    await start(run.id, deps);
    if (takeovers) {
      const texts = (await events(run.id)).filter((event) => event.type === "text");
      assert.deepEqual([(await loadRun(world.db, run.id))!.status, texts.map((event) => event.data.step)], ["failed", [3]]);
      continue;
    }
    assert.ok(await finishWaiting(world.db, { runId: run.id, userId: "ann", index: 1, output: { result: "ran" } }), "the page is asked for the code");
    await start(run.id, deps);
    assert.deepEqual([(await loadRun(world.db, run.id))!.status, look.runs.length], ["done", 1]);
    assert.deepEqual(requests[1].steps.map((step) => step.index), [0, 1, 2]);
  }
});

test("without an answer from the page in 2 minutes the reply goes on, and a late one is refused", async () => {
  const run = await accepted(world.db);
  const { model, requests } = scripted(world.clock, [asks, ["I could not run it."]]);
  const deps = depsWith(world, { model, tools: { run_python: python } });
  await start(run.id, deps);
  await world.pass(119_000);
  assert.equal(await claim(world.db, run.id), null);
  await world.pass(1001);
  await start(run.id, deps);
  assert.equal((requests[1].steps[1].output as any).failed, true);
  assert.equal((await loadRun(world.db, run.id))!.status, "done");
  assert.equal(await changesNothing(() => finishWaiting(world.db, { runId: run.id, userId: "ann", index: 1, output: { result: 1 } })), false);
});

test("two pieces of code run one after the other, and Stop ends a run that waits", async () => {
  const run = await accepted(world.db);
  const { model } = scripted(world.clock, [[{ calls: [["run_python", { code: "a" }], ["run_python", { code: "b" }], ["run_python", {}]] }]]);
  const deps = depsWith(world, { model, tools: { run_python: python } });
  await start(run.id, deps);
  assert.equal(await finishWaiting(world.db, { runId: run.id, userId: "ann", index: 1, output: { result: "a" } }), true);
  await start(run.id, deps);
  assert.deepEqual((await loadSteps(world.db, run.id)).map((s) => s.output && ((s.output as any).result ?? "model")), ["model", "a", null]);
  assert.deepEqual(await requestStop(world.db, run.id, "ann"), { claimable: true });
  await start(run.id, deps);
  assert.equal((await loadRun(world.db, run.id))!.status, "stopped");
});

// Sources and preferences

test("the answer's sources come from finish(), and the copy of the preferences goes when the run ends", async () => {
  const run = await accepted(world.db);
  assert.deepEqual(run.input.preferences, { nickname: "Annie" });
  const source: SavedSource = { n: 1, title: "T", url: "https://example.com", site: "example.com", excerpt: "E", claims: [{ quote: "It is 1 [1].", status: "found" }] };
  const seen: unknown[] = [];
  const look = slowTool(world.clock, 1, async () => ({ result: 1, sources: [{ title: "Other", url: "https://other.example" }] }));
  const { model } = scripted(world.clock, [[{ calls: [["look", {}]] }], ["It is 1 [1]."]]);
  await start(run.id, depsWith(world, { model, tools: { look: look.tool }, finish: (_, steps, text) => (seen.push(steps.length, text), [source]) }));
  const end = (await events(run.id)).at(-1)!;
  assert.ok(end.type === "end");
  assert.deepEqual([end.data.message.sources, seen], [[source], [3, "It is 1 [1]."]]);
  assert.deepEqual((await loadRun(world.db, run.id))!.input, { mode: "normal", fileIds: [], isPrivate: false });
});

// Another answer, an edited question, a fork

test("another answer belongs to the same question, uses its files again and becomes the branch on screen", async () => {
  const { run, message } = await answered({ files: [file("f")] });
  const again = await accepted(world.db, { chatId: run.chatId, content: "", questionId: run.questionId, fileIds: ["f"] });
  assert.deepEqual([again.questionId, again.input.fileIds], [run.questionId, ["f"]]);
  await claim(world.db, again.id);
  const second = (await finishRun(world.db, { runId: again.id, epoch: 1, seq: 0 }, { status: "done", content: "Hi", sources: [], events: [] }))!;
  assert.deepEqual([second.message.parentId, message.parentId], [run.questionId, run.questionId]);
  const [chat] = await pg.query(`SELECT "leafId", (SELECT count(*)::int FROM "Message") AS messages, (SELECT count(*)::int FROM "File") AS files, (SELECT count FROM "Usage") AS counted FROM "Chat"`);
  assert.deepEqual(chat, { leafId: second.message.id, messages: 3, files: 1, counted: 2 });
});

test("an edited question stands beside the old one, also when that was the first, and lists the files it uses again", async () => {
  const first = await answered({ files: [file("f")] });
  const next = await answered({ chatId: first.run.chatId });
  const place = async (questionId: number) => (await pg.query(`SELECT "parentId", content, attachments FROM "Message" WHERE id = $1`, [questionId]))[0];

  const edited = await answered({ chatId: first.run.chatId, content: "Edited", parentId: null, fileIds: ["f"], files: [file("g")] });
  assert.deepEqual(await place(edited.run.questionId), { parentId: null, content: "Edited", attachments: [{ name: "g.txt", mimeType: "text/plain" }, { name: "f.txt", mimeType: "text/plain" }] });
  assert.deepEqual(edited.run.input.fileIds, ["g", "f"]);

  const later = await answered({ chatId: first.run.chatId, content: "Later", parentId: first.message.id });
  assert.equal((await place(later.run.questionId)).parentId, (await place(next.run.questionId)).parentId);
});

test("a fork goes on after the copied steps, with their text and labels in its log", async () => {
  const run = await accepted(world.db);
  const look = slowTool(world.clock, 1, async ({ q }) => ({ result: q }));
  const deps = (script: Act[][]) => depsWith(world, { ...scripted(world.clock, script), tools: { look: look.tool } });
  await start(run.id, deps([["Let me look.", { calls: [["look", { q: "tea" }]] }], ["Old answer"]]));
  const steps = (await loadSteps(world.db, run.id)).slice(0, 2);
  (steps[1].output as any).result = "changed";

  const fork = await accepted(world.db, { chatId: run.chatId, questionId: run.questionId, steps, forkOf: run.id, forkStep: 1 });
  const { model, requests } = scripted(world.clock, [["New answer"]]);
  await start(fork.id, depsWith(world, { model, tools: { look: look.tool } }));
  assert.deepEqual([look.runs.length, (requests[0].steps[1].output as any).result], [1, "changed"]);
  const log = await events(fork.id);
  assert.equal(textOf(log), "Let me look.\n\nNew answer");
  assert.deepEqual(log.map((e) => e.seq), log.map((_, i) => i + 1));
  assert.deepEqual(log.filter((e) => e.type === "step" && e.data.step === 1).map((e) => (e.data as any).label), ["Looking up tea", "Looking up tea"]);
  assert.deepEqual(await pg.query(`SELECT "forkOf", "forkStep" FROM "Run" WHERE id = $1`, [fork.id]), [{ forkOf: run.id, forkStep: 1 }]);
});

test("a question, a message, a run or a file of someone else or another chat cannot be used", async () => {
  const mine = await answered();
  const other = await answered({ files: [file("elsewhere")] });
  const bobs = await answered({ userId: "bob", files: [file("bobs")] });
  const steps: StepRow[] = [{ index: 0, kind: "model", name: "answer", input: null, output: { text: "x", toolCalls: [], model: "m" } }];
  const attempt = (more: Partial<Send>) => changesNothing(() => createRun(world.db, send({ chatId: mine.run.chatId, ...more })));

  for (const from of [other, bobs]) {
    assert.deepEqual(await attempt({ questionId: from.run.questionId }), { kind: "notFound" });
    assert.deepEqual(await attempt({ parentId: from.message.id }), { kind: "notFound" });
    assert.deepEqual(await attempt({ questionId: mine.run.questionId, steps, forkOf: from.run.id, forkStep: 0 }), { kind: "notFound" });
    assert.deepEqual(await attempt({ chatId: undefined, questionId: from.run.questionId }), { kind: "notFound" });
  }
  assert.deepEqual(await attempt({ questionId: mine.message.id }), { kind: "notFound" }, "an answer is not a question");
  assert.deepEqual(await attempt({ chatId: bobs.run.chatId, questionId: bobs.run.questionId }), { kind: "notFound" });

  const run = await accepted(world.db, { chatId: mine.run.chatId, fileIds: ["bobs", "elsewhere"] });
  assert.deepEqual(run.input.fileIds, []);
});
