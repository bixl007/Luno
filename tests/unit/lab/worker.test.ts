import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import { claim } from "@/lib/engine/store";
import { textOf } from "@/lib/engine/transcript";
import type { Model, RunEvent } from "@/lib/engine/types";
import type { CrashMode } from "@/lib/lab/config";
import { STAND_IN_ANSWERS } from "@/lib/lab/questions";
import { paced, workOnLabRun } from "@/lib/lab/worker";
import { accepted, addPerson, everything } from "../../helpers/engine";
import { stream, stubGemini } from "../../helpers/gemini";
import { createTestDb } from "../../helpers/pglite";
import { createWorld, NOON } from "../../helpers/world";

// One run of the Lab through the real engine, with a clock the test controls.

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

const newRun = async (crashMode: CrashMode, standIn = true) => {
  const { id } = await accepted(world.db);
  await world.db.query(`INSERT INTO "LabRun" ("runId", question, "standIn", "crashMode") VALUES ($1, 2, $3, $2)`, [id, crashMode, standIn]);
  return id;
};
const work = (id: string, name: string, end: () => void = () => assert.fail("the process was ended")) => workOnLabRun(id, world.clock.now(), { db: world.db, clock: world.clock, name, end });
const askForCrash = (id: string) => world.db.query(`UPDATE "LabRun" SET "crashEpoch" = 1 WHERE "runId" = $1`, [id]);
const lab = async (id: string) => (await world.db.query<{ workers: object; crashedAt: Date | null }>(`SELECT workers, "crashedAt" FROM "LabRun" WHERE "runId" = $1`, [id]))[0];
const eventsOf = (id: string) => world.db.query<RunEvent & { epoch: number; createdAt: Date }>(`SELECT * FROM "RunEvent" WHERE "runId" = $1 ORDER BY seq`, [id]);
const answerOf = async (id: string) => (await world.db.query<{ content: string }>(`SELECT content FROM "Message" WHERE "runId" = $1`, [id]))[0]?.content;

test("a run nobody crashes is written by one worker, at reading speed", async () => {
  const id = await newRun("exit");
  await world.until(work(id, "first"));
  assert.equal(await answerOf(id), STAND_IN_ANSWERS[2]);
  assert.deepEqual(await lab(id), { workers: { 1: "first" }, crashedAt: null });
  const seconds = (world.clock.now() - NOON) / 1000;
  assert.ok(seconds > 15 && seconds < 40, `${seconds} s`);
});

for (const mode of ["exit", "halt"] as const) {
  test(`${mode}: the worker that is told to crash writes nothing more, and another one finishes the same answer`, async () => {
    const id = await newRun(mode);
    let ended = 0;
    const first = work(id, "first", () => void ended++);
    await world.pass(5000);
    await askForCrash(id);
    await world.until(first);
    const { crashedAt } = await lab(id);
    assert.ok(crashedAt!.getTime() >= NOON + 5000 && crashedAt!.getTime() < NOON + 7100);
    assert.equal(ended, mode === "exit" ? 1 : 0);

    const left = await everything(world.db);
    await world.pass(7000);
    assert.deepEqual(await everything(world.db), left, "its claim is not given back and nothing is written");
    await world.until(work(id, "too early"));
    await world.pass(1500);
    await world.until(work(id, "second"));

    const events = await eventsOf(id);
    assert.equal(textOf(events), STAND_IN_ANSWERS[2]);
    assert.equal(await answerOf(id), STAND_IN_ANSWERS[2]);
    assert.deepEqual(events.filter((e) => e.type === "takeover" || e.type === "reset" || e.type === "end").map((e) => e.type), ["takeover", "end"]);
    assert.deepEqual(await lab(id), { workers: { 1: "first", 2: "second" }, crashedAt });
    const [takeover, next] = [events.find((e) => e.type === "takeover")!, events.find((e) => e.type === "text" && e.epoch === 2)!];
    assert.ok(next.createdAt.getTime() - takeover.createdAt.getTime() < 1000, "the reading speed does not delay the recovery");
    for (const event of events) assert.equal(event.createdAt < crashedAt!, event.epoch === 1);
  });
}

test("an AI's answer is crashed and continued too: the second call is given the text that was saved", async () => {
  const key = process.env.BOT_API;
  process.env.BOT_API = "made-up";
  const [first, rest] = ["The dough rises because yeast eats sugar and gives off gas. ".repeat(4), "Then the oven sets the bread, and the bubbles stay."];
  const api = stubGemini({ replies: [stream([{ text: first }], [{ text: "This part is never saved." }]), stream([{ text: rest }])] });
  try {
    const id = await newRun("exit", false);
    const work1 = work(id, "first", () => {});
    await world.pass(2000);
    await askForCrash(id);
    await world.until(work1);
    const saved = textOf(await eventsOf(id));
    assert.ok(saved.length > 60 && first.startsWith(saved), saved);
    await world.pass(8000);
    await world.until(work(id, "second"));
    assert.equal(await answerOf(id), saved + rest);
    assert.ok(JSON.stringify(api.chatCalls().at(-1)).includes(JSON.stringify(saved)));
    assert.doesNotMatch(JSON.stringify(api.chatCalls()), /web_search"/, "no tools: the questions need none");
  } finally {
    mock.restoreAll();
    if (key === undefined) delete process.env.BOT_API;
    else process.env.BOT_API = key;
  }
});

test("a run that does not belong to the Lab is never touched, whatever it is told", async () => {
  const { id } = await accepted(world.db);
  const before = await everything(world.db);
  await world.until(work(id, "first"));
  assert.deepEqual(await everything(world.db), before);
});

test("a database that fails is not a crash of the server, and is not thrown", async () => {
  const id = await newRun("exit");
  await workOnLabRun(id, world.clock.now(), { ...world, db: { query: () => Promise.reject(new Error("no")) }, name: "first", end: () => assert.fail() });
  assert.ok(await claim(world.db, id));
});

const request = (signal: AbortSignal) => ({ signal }) as Parameters<Model["stream"]>[0];

test("text is passed on slowly, whole and in order, before the result", async () => {
  const said: string[] = [];
  const fast: Model = { stream: async (_request, onText) => (onText("Hello "), onText("world, 🎉 all of it"), { text: "x", toolCalls: [], model: "m" }) };
  const output = await world.until(paced(fast, world.clock).stream(request(new AbortController().signal), (text) => said.push(text)));
  assert.equal(said.join(""), "Hello world, 🎉 all of it");
  assert.ok(said.length > 3 && Math.max(...said.map((s) => s.length)) <= 6);
  assert.equal(output.model, "m");
});

test("a model that fails still fails, after what it wrote", async () => {
  const said: string[] = [];
  const bad: Model = { stream: async (_request, onText) => { onText("Some text here"); throw new Error("broken"); } };
  await assert.rejects(world.until(paced(bad, world.clock).stream(request(new AbortController().signal), (text) => said.push(text))), /broken/);
  assert.equal(said.join(""), "Some text here");
});

test("nothing more is passed on once the work is told to stop", async () => {
  const stop = new AbortController();
  const said: string[] = [];
  const fast: Model = { stream: async (_request, onText) => (onText("a".repeat(100)), { text: "x", toolCalls: [], model: "m" }) };
  const work = paced(fast, world.clock).stream(request(stop.signal), (text) => (said.push(text), stop.abort()));
  await world.until(work.catch(() => {}));
  assert.equal(said.length, 1);
});
