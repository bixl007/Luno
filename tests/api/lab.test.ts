import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, mock, test } from "node:test";
import { append, claim, finishRun, loadRun, type Progress } from "@/lib/engine/store";
import { newVisitor } from "@/lib/lab/visitor";
import { request } from "../helpers/routes";
import { mockRunServer, parseSse, withId } from "../helpers/runsApi";

// The Lab's routes. The worker is replaced: the tests write to the log themselves.

const { db, left, background } = mockRunServer();
const worked: string[] = [];
let onWork: (runId: string) => Promise<unknown> = async () => {};
mock.module("../../src/lib/lab/worker", { exports: { workOnLabRun: async (runId: string) => (worked.push(runId), void (await onWork(runId))) } });
let runs: typeof import("@/app/api/lab/runs/route");
let events: typeof import("@/app/api/lab/runs/[id]/events/route");
let crash: typeof import("@/app/api/lab/runs/[id]/crash/route");
let recorded: typeof import("@/app/api/lab/recording/route");
let lab: typeof import("@/lib/lab/runs");

before(async () => {
  runs = await import("@/app/api/lab/runs/route");
  events = await import("@/app/api/lab/runs/[id]/events/route");
  crash = await import("@/app/api/lab/runs/[id]/crash/route");
  recorded = await import("@/app/api/lab/recording/route");
  lab = await import("@/lib/lab/runs");
});
beforeEach(async () => {
  await db.reset();
  await db.query(`DELETE FROM "Usage"`);
  worked.length = left.length = 0;
  onWork = async () => {};
  Object.assign(process.env, { LAB_ENABLED: "1", LAB_SECRET: "a-test-secret-of-at-least-32-characters", LAB_CRASH: "exit", LAB_DAILY_RUNS: "3" });
  for (const key of ["BOT_API", "GROQ_API_KEY", "OPENROUTER_API_KEY"]) delete process.env[key];
});
after(() => db.close());

const cookie = (value: string) => ({ Cookie: `lab_visitor=${value}` });
const start = (body: unknown, as?: string) => runs.POST(request("POST", "/api/lab/runs", body, as ? cookie(as) : {}));
const follow = (id: string, as: string, query = "", headers = {}) => events.GET(request("GET", `/api/lab/runs/${id}/events${query}`, undefined, { ...cookie(as), ...headers }), withId(id));
const crashIt = (id: string, as: string) => crash.POST(request("POST", `/api/lab/runs/${id}/crash`, undefined, cookie(as)), withId(id));
const given = (res: Response) => /lab_visitor=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1];

const watch = () => recorded.GET(request("GET", "/api/lab/recording"));

/** A visitor and their new run. */
async function visit(question = 0) {
  const res = await start({ question });
  assert.equal(res.status, 201);
  const { run } = await res.json();
  return { id: run.id as string, run, cookie: decodeURIComponent(given(res)!) };
}
const text = (text: string): Progress => ({ type: "text", data: { step: 0, text } });
/** Writes a run to its end, with a crash after the first piece unless told otherwise. */
async function write(id: string, crashed = true) {
  await claim(db, id);
  await append(db, { runId: id, epoch: 1, seq: 0 }, [text("Hel")]);
  let at = { runId: id, epoch: 1, seq: 1 };
  if (crashed) {
    await db.query(`UPDATE "LabRun" SET "crashEpoch" = 1, "crashedAt" = engine_now(), workers = '{"1": "first", "2": "second"}' WHERE "runId" = $1`, [id]);
    await db.query(`UPDATE "Run" SET "leaseUntil" = engine_now() - interval '1 second' WHERE id = $1`, [id]);
    await claim(db, id);
    await append(db, { runId: id, epoch: 2, seq: 1 }, [{ type: "takeover", data: { epoch: 2 } }]);
    at = { runId: id, epoch: 2, seq: 2 };
  }
  await finishRun(db, at, { status: "done", content: "Hello", sources: [], events: [text("lo")] });
}

test("without LAB_ENABLED=1 every Lab route answers 404 and changes nothing", async () => {
  const { id, cookie } = await visit();
  await claim(db, id);
  for (const value of [undefined, "", "0", "true"]) {
    if (value === undefined) delete process.env.LAB_ENABLED;
    else process.env.LAB_ENABLED = value;
    assert.deepEqual([(await start({ question: 0 }, cookie)).status, (await follow(id, cookie)).status, (await crashIt(id, cookie)).status, (await watch()).status], [404, 404, 404, 404], String(value));
  }
  assert.deepEqual(await db.query(`SELECT "crashEpoch" FROM "LabRun"`), [{ crashEpoch: null }]);
});

test("a visitor starts one of the fixed questions and is given a cookie", async () => {
  const res = await start({ question: 1 });
  assert.equal(res.status, 201);
  const { run } = await res.json();
  assert.deepEqual(run, { id: run.id, question: 1, standIn: true, crashMode: "exit", crashedAt: null });
  assert.match(res.headers.get("set-cookie")!, /HttpOnly/i);
  assert.match(res.headers.get("set-cookie")!, /SameSite=strict/i);
  assert.doesNotMatch(res.headers.get("set-cookie")!, /Secure/i, "over http a browser may refuse it");
  const [question] = await db.query<{ content: string }>(`SELECT content FROM "Message"`);
  assert.match(question.content, /^Why is the sky blue at noon and red at sunset\? /);
  await background();
  assert.deepEqual(worked, [run.id]);
});

test("over https the cookie is only sent over https", async () => {
  const res = await runs.POST(request("POST", "https://lab.example/api/lab/runs", { question: 0 }));
  assert.match(res.headers.get("set-cookie")!, /Secure/i);
});

test("with an AI key the answer is not a stand-in", async () => {
  process.env.GROQ_API_KEY = "made-up";
  assert.equal((await visit()).run.standIn, false);
});

test("only the four questions are accepted, and no text", async () => {
  for (const body of [{}, { question: 4 }, { question: -1 }, { question: 1.5 }, { question: "1" }, { question: "Hi" }, { question: null }, [], "no json"]) assert.equal((await start(body)).status, 400, JSON.stringify(body));
  await start({ question: 0, content: "My own question", model: "x" });
  assert.deepEqual((await db.query<{ content: string }>(`SELECT content FROM "Message"`)).map((m) => m.content.includes("My own")), [false]);
});

test("a visitor with an answer in progress gets that one again, and it is not counted", async () => {
  const { id, cookie } = await visit(0);
  const res = await start({ question: 2 }, cookie);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).run.id, id);
  assert.equal(given(res), undefined);
  assert.deepEqual(await db.query(`SELECT key, count FROM "Usage" WHERE key = 'lab'`), [{ key: "lab", count: 1 }]);
});

test("a forged cookie is a new visitor", async () => {
  const { id, cookie } = await visit();
  const res = await start({ question: 0 }, `${cookie.split(".")[0]}.forged`);
  assert.equal(res.status, 201);
  assert.notEqual((await res.json()).run.id, id);
});

test("the cap counts all visitors together, also when they come at once", async () => {
  const answers = await Promise.all(Array.from({ length: 6 }, () => start({ question: 0 })));
  assert.deepEqual(answers.map((r) => r.status).sort(), [201, 201, 201, 429, 429, 429]);
  assert.equal((await db.query(`SELECT 1 FROM "Run"`)).length, 3);
  process.env.LAB_DAILY_RUNS = "0";
  await db.query(`DELETE FROM "Usage"`);
  assert.equal((await start({ question: 0 })).status, 429);
});

test("after the cap there is a recording of a real run that crashed and was finished", async () => {
  process.env.LAB_DAILY_RUNS = "0";
  assert.equal((await (await start({ question: 0 })).json()).recording, null);

  process.env.LAB_DAILY_RUNS = "9";
  const crashed = await visit(1);
  await write(crashed.id);
  await write((await visit(0)).id, false); // never crashed
  await visit(0); // not finished
  process.env.LAB_DAILY_RUNS = "0";
  const res = await start({ question: 0 });
  assert.equal(res.status, 429);
  const { recording } = await res.json();
  assert.equal(recording.run.id, crashed.id);
  assert.deepEqual([recording.run.question, recording.run.standIn, recording.run.crashMode], [1, true, "exit"]);
  assert.deepEqual(recording.events.map((e: any) => [e.seq, e.type, e.epoch, e.worker]), [[1, "text", 1, "first"], [2, "takeover", 2, "second"], [3, "text", 2, "second"], [4, "end", 2, "second"]]);
  for (const { at } of recording.events) assert.ok(Date.parse(at) > 0);
  assert.doesNotMatch(JSON.stringify(recording), new RegExp(crashed.cookie.split(".")[0]), "it does not name the visitor");
});

test("a recording of the chosen question is preferred to a newer one", async () => {
  process.env.LAB_DAILY_RUNS = "9";
  const chosen = await visit(3);
  await write(chosen.id);
  await write((await visit(1)).id);
  process.env.LAB_DAILY_RUNS = "0";
  assert.equal((await (await start({ question: 3 })).json()).recording.run.id, chosen.id);
});

test("anyone can watch the newest recording, also while there are live runs left", async () => {
  assert.deepEqual([(await watch()).status, await (await watch()).json()], [200, { recording: null }]);
  await write((await visit(1)).id);
  const newest = await visit(2);
  await write(newest.id);
  assert.equal((await (await watch()).json()).recording.run.id, newest.id);
  assert.deepEqual(await db.query(`SELECT count FROM "Usage" WHERE key = 'lab'`), [{ count: 2 }], "watching is not counted");
});

test("a run whose crash left nothing to write is not a recording", async () => {
  const { id } = await visit();
  await write(id);
  await db.query(`DELETE FROM "RunEvent" WHERE type = 'text' AND epoch = 2`);
  assert.equal((await (await watch()).json()).recording, null);
});

test("a recording is kept for a moment by whoever stands in between, its absence is not", async () => {
  assert.equal((await watch()).headers.get("cache-control"), "no-store");
  await write((await visit()).id);
  assert.equal((await watch()).headers.get("cache-control"), "public, max-age=10, s-maxage=60");
});

test("a visitor follows their own run, with who wrote each event and when", async () => {
  const { id, cookie } = await visit();
  await write(id);
  const res = await follow(id, cookie, "?after=1");
  assert.equal(res.headers.get("content-type"), "text/event-stream; charset=utf-8");
  const { events } = parseSse(await res.text());
  assert.deepEqual(events.map((e) => [e.seq, e.type, e.epoch, e.worker]), [[2, "takeover", 2, "second"], [3, "text", 2, "second"], [4, "end", 2, "second"]]);
  assert.ok(events.every((e) => new Date(e.at).toISOString() === e.at));
  assert.equal((await follow(id, cookie, "?after=1", { "Last-Event-ID": "4" })).status, 204);
  for (const bad of ["5", "-1", "x"]) assert.equal((await follow(id, cookie, `?after=${bad}`)).status, 400);
});

test("a run without a worker is continued by the server that shows it, once at a time", async () => {
  const { id, cookie } = await visit();
  left.length = 0;
  let calls = 0;
  onWork = async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    if (++calls === 1) return; // could not take it
    await write(id, false);
  };
  await (await follow(id, cookie)).text();
  assert.equal(calls, 2);
  assert.equal(left.length, 1, "the server is kept until the work is done");
});

test("nobody else can follow or crash a run", async () => {
  const { id, cookie } = await visit();
  await claim(db, id);
  const other = await visit();
  for (const who of [other.cookie, newVisitor().cookie, "", `${cookie.split(".")[0]}.x`]) {
    assert.equal((await follow(id, who)).status, 404);
    assert.equal((await crashIt(id, who)).status, 404);
  }
  for (const strange of [randomUUID(), "1", "a\u0000b"]) assert.deepEqual([(await follow(strange, cookie)).status, (await crashIt(strange, cookie)).status], [404, 404]);
  assert.deepEqual(await db.query(`SELECT 1 FROM "LabRun" WHERE "crashEpoch" IS NOT NULL`), []);
});

test("a crash is asked of the worker that has the run, and answered when it happened", async () => {
  const { id, cookie } = await visit();
  await claim(db, id);
  const pressed = Promise.all(Array.from({ length: 10 }, () => crashIt(id, cookie)));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(await db.query(`SELECT "crashEpoch", "crashedAt" FROM "LabRun"`), [{ crashEpoch: 1, crashedAt: null }]);
  await db.query(`UPDATE "LabRun" SET "crashedAt" = '2026-01-01T12:00:00Z'`);
  for (const res of await pressed) assert.deepEqual([res.status, await res.json()], [200, { crashedAt: "2026-01-01T12:00:00.000Z" }]);
});

test("a run is crashed once: asking again after another worker has it changes nothing", async () => {
  const { id, cookie } = await visit();
  await claim(db, id);
  await db.query(`UPDATE "LabRun" SET "crashEpoch" = 1, "crashedAt" = '2026-01-01T12:00:00Z'`);
  await db.query(`UPDATE "Run" SET "leaseUntil" = engine_now() - interval '1 second'`);
  await claim(db, id);
  assert.equal((await crashIt(id, cookie)).status, 200);
  assert.deepEqual(await db.query(`SELECT "crashEpoch" FROM "LabRun"`), [{ crashEpoch: 1 }]);
});

test("a worker that was gone before it could crash is not waited for: the next one is asked", async () => {
  const { id, cookie } = await visit();
  await claim(db, id);
  await db.query(`UPDATE "LabRun" SET "crashEpoch" = 1`);
  await db.query(`UPDATE "Run" SET epoch = 2`);
  const pressed = crashIt(id, cookie);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(await db.query(`SELECT "crashEpoch" FROM "LabRun"`), [{ crashEpoch: 2 }]);
  await db.query(`UPDATE "LabRun" SET "crashedAt" = engine_now()`);
  assert.equal((await pressed).status, 200);
});

test("an answer that has not begun or has ended cannot be crashed", async () => {
  const { id, cookie } = await visit();
  assert.equal((await crashIt(id, cookie)).status, 409);
  await write(id, false);
  assert.equal((await crashIt(id, cookie)).status, 409);
  assert.equal((await loadRun(db, id))!.status, "done");
  assert.deepEqual(await db.query(`SELECT "crashEpoch" FROM "LabRun"`), [{ crashEpoch: null }]);
});

test("the page finds a visitor's answer in progress, and only that", async () => {
  const { id, cookie, run } = await visit();
  const visitor = cookie.split(".")[0];
  assert.deepEqual(await lab.activeRun(visitor), run);
  await write(id, false);
  assert.equal(await lab.activeRun(visitor), null);
});
