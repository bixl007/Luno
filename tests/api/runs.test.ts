import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";
import { claim, finishRun, requestStop } from "@/lib/engine/store";
import { addPerson, everything } from "../helpers/engine";
import { restoreGemini, stubGemini } from "../helpers/gemini";
import { request } from "../helpers/routes";
import { mockRunServer, withId } from "../helpers/runsApi";

// Sending and stopping. What works on a run is replaced by a list of the runs it was asked to work on.

const { db, signInAs, background, left, deletedAccounts, clerk } = mockRunServer();
const worked: { runId: string; startedAt: number }[] = [];
mock.module("../../src/lib/runs/deps", { exports: { work: async (runId: string, startedAt: number) => void worked.push({ runId, startedAt }) } });
let runs: typeof import("@/app/api/runs/route");
let stopRoute: typeof import("@/app/api/runs/[id]/stop/route");
let gemini: ReturnType<typeof stubGemini>;

const MARKER = "zebra-secret";
const ENV = ["DAILY_REPLIES", "DAILY_RESEARCH", "DAILY_RESEARCH_TOTAL", "FILE_STORAGE_MB"];

before(async () => {
  runs = await import("@/app/api/runs/route");
  stopRoute = await import("@/app/api/runs/[id]/stop/route");
});
beforeEach(async () => {
  await db.reset();
  await addPerson(db, "ann");
  await addPerson(db, "bob");
  signInAs("ann");
  worked.length = left.length = deletedAccounts.length = 0;
  clerk.failWith = null;
  gemini = stubGemini({ title: "Trip to Japan" });
});
afterEach(() => {
  restoreGemini();
  mock.restoreAll();
  for (const name of ENV) delete process.env[name];
});
after(() => db.close());

const post = (body: object | string) => runs.POST(request("POST", "/api/runs", typeof body === "string" ? body : { clientKey: randomUUID(), content: "Hi", ...body }));
const stop = (id: string) => stopRoute.POST(request("POST", `/api/runs/${id}/stop`), withId(id));
const one = async <T = any>(sql: string, params?: unknown[]) => (await db.query<T>(sql, params))[0];
const count = async (table: string) => (await one(`SELECT count(*)::int AS n FROM "${table}"`)).n;
/** Every request made to a model, a search source or a web page. */
const outgoing = () => Object.values(gemini).flatMap((calls): unknown[] => calls());
/** Sends and returns the answer's body. */
const sent = async (body: object = {}) => {
  const res = await post(body);
  assert.equal(res.status, 201);
  return res.json();
};
const end = async (runId: string) => {
  const run = (await claim(db, runId))!;
  await finishRun(db, { runId, epoch: run.epoch, seq: run.seq }, { status: "done", content: "Hello", sources: [], events: [{ type: "text", data: { step: 0, text: "Hello" } }] });
};
const expireLease = (runId: string) => db.query(`UPDATE "Run" SET "leaseUntil" = engine_now() - interval '1 second' WHERE id = $1`, [runId]);
const age = (chatId: number, time: string) => db.query(`UPDATE "Chat" SET "updatedAt" = engine_now() AT TIME ZONE 'UTC' - $2::text::interval WHERE id = $1`, [chatId, time]);

test("a send is saved and answered before any work on it starts", async () => {
  const before = Date.now();
  const res = await post({ content: "When should I visit Japan this year?" });

  assert.equal(res.status, 201);
  const body = await res.json();
  assert.deepEqual(body, { runId: body.runId, chatId: 1, questionId: 1, title: "When should I visit Japan…", remaining: 19 });
  assert.equal((await one(`SELECT status FROM "Run" WHERE id = $1`, [body.runId])).status, "queued");
  assert.deepEqual([worked, outgoing()], [[], []]);

  await background();
  assert.deepEqual(worked.map((w) => w.runId), [body.runId]);
  assert.ok(worked[0].startedAt >= before && worked[0].startedAt <= Date.now(), "the hand-over is timed from the start of the request");
});

test("a send to a chat adds the question to its end", async () => {
  const first = await sent();
  await end(first.runId);

  const second = await sent({ chatId: first.chatId, content: "And then?" });

  assert.equal(second.chatId, first.chatId);
  assert.equal(second.title, first.title);
  assert.equal(second.remaining, 18);
  const { parentId } = await one(`SELECT "parentId" FROM "Message" WHERE id = $1`, [second.questionId]);
  assert.equal((await one(`SELECT "runId" FROM "Message" WHERE id = $1`, [parentId])).runId, first.runId);
});

test("a send goes after the message it names, also when another version was opened since, and only in its own chat", async () => {
  const first = await sent();
  await end(first.runId);
  const shown = (await one(`SELECT id FROM "Message" WHERE "runId" = $1`, [first.runId])).id;
  const again = await sent({ retryOf: shown });
  await end(again.runId);

  const next = await sent({ chatId: first.chatId, content: "Shorter", parentId: shown });
  assert.equal((await one(`SELECT "parentId" FROM "Message" WHERE id = $1`, [next.questionId])).parentId, shown);

  const other = await sent();
  assert.equal((await post({ chatId: other.chatId, parentId: shown })).status, 404);
  assert.equal((await post({ parentId: shown })).status, 404, "a new chat has no message to come after");
});

test("a named message from before branches is followed like the last one", async () => {
  const [{ id: chatId }] = await db.query<{ id: number }>(`INSERT INTO "Chat" ("userId", "updatedAt") VALUES ('ann', engine_now() AT TIME ZONE 'UTC') RETURNING id`);
  const old = await db.query<{ id: number }>(`INSERT INTO "Message" (content, "chatId", "userId", role) VALUES ('One', $1, 'ann', 'user'), ('Two', $1, 'ann', 'user') RETURNING id`, [chatId]);

  const next = await sent({ chatId, content: "Three", parentId: old[1].id });
  assert.equal((await one(`SELECT "parentId" FROM "Message" WHERE id = $1`, [next.questionId])).parentId, old[1].id);
});

test("without a session nothing is saved", async () => {
  signInAs(null);
  assert.equal((await post({})).status, 401);
  assert.equal((await stop(randomUUID())).status, 401);
  assert.equal(await count("Run"), 0);
});

test("bad input is answered 400 and nothing is saved", async () => {
  const bodies: (object | string)[] = [
    "not json", "[]",
    { clientKey: undefined }, { clientKey: "1" }, { clientKey: 7 },
    { content: undefined }, { content: "  \n" }, { content: 5 }, { content: ["Hi"] }, { content: "a\u0000b" },
    { chatId: "abc" }, { chatId: 0 }, { chatId: 1.5 }, { chatId: 2 ** 31 }, { chatId: "" },
    { parentId: "abc" }, { parentId: 0 }, { parentId: "" },
    { mode: "fast" }, { isPrivate: "yes" }, { isPrivate: 0 },
    { attachments: "x" }, { attachments: [{ name: "a.zip", mimeType: "application/zip", data: "AAAA" }] },
    ...["YQ", "SGVsbG8", "YQ=", "=", "Y Q="].map((data) => ({ attachments: [{ name: "a.txt", mimeType: "text/plain", data }] })),
  ];
  for (const body of bodies) {
    const res = await post(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(typeof (await res.json()).error, "string");
  }
  assert.deepEqual([await count("Run"), await count("Chat"), await count("Usage"), left.length], [0, 0, 0, 0]);
});

test("a message can be 100,000 characters long, and a longer one is answered 413", async () => {
  const res = await post({ content: "a".repeat(100_001) });
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /100,000 characters/);
  assert.deepEqual([await count("Run"), await count("Chat"), await count("Usage"), left.length], [0, 0, 0, 0]);
  await sent({ content: "a".repeat(100_000) });
});

test("a private message is refused in a normal chat, and accepted in a private one", async () => {
  const normal = await sent();
  await end(normal.runId);
  const secret = await sent({ isPrivate: true });
  await end(secret.runId);
  left.length = 0;
  const rows = await everything(db);

  const res = await post({ chatId: normal.chatId, isPrivate: true });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /private/);
  assert.equal(left.length, 0);
  assert.deepEqual(await everything(db), rows);
  signInAs("bob");
  assert.equal((await post({ chatId: normal.chatId, isPrivate: true })).status, 404, "nothing is said about someone else's chat");
  signInAs("ann");
  await sent({ chatId: secret.chatId, isPrivate: true });
});

test("work is timed from the start of the request, however late it begins", async (t) => {
  const START = Date.parse("2026-01-01T12:00:00Z");
  let now = START;
  t.mock.method(Date, "now", () => now);
  /** The answer to a request, after which 5 seconds pass before what it left is done. */
  const late = async (request: () => Promise<Response>) => {
    now = START;
    worked.length = left.length = 0;
    const res = await request();
    now += 5_000;
    await background();
    return res;
  };
  const clientKey = randomUUID();
  const { runId, chatId } = await sent({ clientKey });
  for (const request of [() => post({ clientKey }), () => post({ chatId }), () => stop(runId)]) {
    await late(request);
    assert.deepEqual(worked, [{ runId, startedAt: START }]);
  }

  await expireLease(runId); // so that the next send, which has a run of its own, finds it abandoned
  const second = await (await late(() => post({}))).json();
  assert.deepEqual(worked.map((w) => w.runId).sort(), [runId, second.runId].sort());
  assert.deepEqual(worked.map((w) => w.startedAt), [START, START]);
});

test("a repeated send finds the first one, counts once and continues it", async () => {
  const clientKey = randomUUID();
  const first = await sent({ clientKey });
  left.length = 0; // the first server was lost before it began

  const again = await post({ clientKey });

  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), first);
  await background();
  assert.deepEqual(worked.map((w) => w.runId), [first.runId]);
  assert.deepEqual([await count("Run"), await count("Message"), (await one(`SELECT count FROM "Usage"`)).count], [1, 1, 1]);
  assert.deepEqual(outgoing(), [], "the title belongs to the first send");
});

test("a double click makes one question and one run", async () => {
  const body = { clientKey: randomUUID() };
  const answers = await Promise.all([post(body), post(body), post(body)]);

  assert.deepEqual(answers.map((r) => r.status).sort(), [200, 200, 201]);
  assert.equal(new Set(await Promise.all(answers.map(async (r) => (await r.json()).runId))).size, 1);
  assert.deepEqual([await count("Run"), await count("Message")], [1, 1]);
});

test("a second tab is answered 409 with the active run, which is continued", async () => {
  const first = await sent();
  await end(first.runId);
  const active = await sent({ chatId: first.chatId });
  await background();
  worked.length = 0;

  const res = await post({ chatId: first.chatId, content: "From another tab" });

  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.runId, active.runId);
  assert.equal(typeof body.error, "string");
  await background();
  assert.deepEqual(worked.map((w) => w.runId), [active.runId]);
  assert.equal(await count("Message"), 3);
});

test("someone else's chat, a missing one and an expired private one are answered 404", async () => {
  const mine = await sent({ isPrivate: true });
  await end(mine.runId);
  signInAs("bob");
  const theirs = await sent();
  signInAs("ann");
  await age(mine.chatId, "24 hours");
  const rows = await count("Message");

  for (const chatId of [theirs.chatId, 999, mine.chatId]) assert.equal((await post({ chatId })).status, 404, String(chatId));
  assert.equal(await count("Message"), rows);
});

test("the daily limit is answered 429 and does not reach other people", async () => {
  process.env.DAILY_REPLIES = "1";
  assert.equal((await sent()).remaining, 0);

  const res = await post({});
  assert.equal(res.status, 429);
  assert.match((await res.json()).error, /midnight UTC/);
  signInAs("bob");
  await sent();
});

test("research answers have their own limits", async () => {
  process.env.DAILY_RESEARCH_TOTAL = "2";
  await sent({ mode: "research" });
  assert.equal((await post({ mode: "research" })).status, 429);
  await sent();
  signInAs("bob");
  await sent({ mode: "research" });
  await addPerson(db, "cat");
  signInAs("cat");
  assert.equal((await post({ mode: "research" })).status, 429, "used up by the others");
});

test("files are stored until the person's space is full", async () => {
  process.env.FILE_STORAGE_MB = "0.00001"; // 10 bytes
  const file = (data: string) => ({ attachments: [{ name: "a.txt", mimeType: "text/plain", data }] });
  const { title } = await sent({ content: "", ...file(Buffer.from("12345678").toString("base64")) });
  assert.equal(title, "a.txt");
  assert.equal(Buffer.from((await one(`SELECT data FROM "File"`)).data).toString(), "12345678");

  const res = await post(file(Buffer.from("123").toString("base64")));
  assert.equal(res.status, 413);
  assert.equal(await count("Run"), 1);
});

test("only a model from the list is remembered", async () => {
  const known = await sent({ model: "gemini-3.8-flash" });
  const unknown = await sent({ model: MARKER });
  const modelOf = async (id: string) => (await one(`SELECT input->'model' AS model FROM "Run" WHERE id = $1`, [id])).model;
  assert.equal(await modelOf(known.runId), "gemini-3.8-flash");
  assert.equal(await modelOf(unknown.runId), null);
});

test("a new person's row is made once Clerk knows them", async () => {
  signInAs("new");
  await sent();
  assert.ok(await one(`SELECT id FROM "User" WHERE id = 'new'`));

  deletedAccounts.push("gone");
  signInAs("gone");
  assert.equal((await post({})).status, 401);
  assert.equal(await one(`SELECT id FROM "User" WHERE id = 'gone'`), undefined);

  clerk.failWith = Object.assign(new Error("down"), { status: 500 });
  signInAs("unlucky");
  assert.equal((await post({})).status, 503);
});

test("a new chat gets a written title, which does not count as activity", async () => {
  const { chatId } = await sent({ content: "When should I visit Japan this year?" });
  await age(chatId, "1 hour");
  const { updatedAt } = await one(`SELECT "updatedAt" FROM "Chat"`);
  await background();

  assert.deepEqual([gemini.titleCalls().length, outgoing().length], [1, 1]);
  assert.deepEqual(await one(`SELECT title, "updatedAt" FROM "Chat"`), { title: "Trip to Japan", updatedAt });
});

test("a title the person chose in the meantime is kept", async () => {
  await sent();
  await db.query(`UPDATE "Chat" SET title = 'Mine'`);
  await background();
  assert.equal((await one(`SELECT title FROM "Chat"`)).title, "Mine");
});

test("a follow-up asks for no title", async () => {
  const { runId, chatId } = await sent();
  await background();
  await end(runId);
  gemini = stubGemini();
  await sent({ chatId });
  await background();
  assert.deepEqual(outgoing(), []);
});

test("a private chat makes no request for a title", async () => {
  const requests: string[] = [];
  mock.method(globalThis, "fetch", async (url: unknown) => { requests.push(String(url)); throw new Error("offline"); });

  const { runId, chatId } = await sent({ isPrivate: true, content: MARKER });
  await background();
  await end(runId);
  await sent({ chatId, content: MARKER }); // private because the chat is
  await background();

  assert.deepEqual([outgoing(), requests], [[], []]);
  assert.equal(worked.length, 2);
  assert.deepEqual((await db.query(`SELECT input->'isPrivate' AS p FROM "Run"`)).map((r) => r.p), [true, true]);
});

test("a send continues one abandoned run of anyone", async () => {
  signInAs("bob");
  const lost = await sent();
  left.length = 0;
  await expireLease(lost.runId);
  signInAs("ann");

  const { runId } = await sent();
  await background();

  assert.deepEqual(worked.map((w) => w.runId).sort(), [lost.runId, runId].sort());
});

test("an abandoned run of a private chat past its time is not continued", async () => {
  // Older chats fill the clean-up, so that this one is still there when the abandoned run is looked for.
  await db.query(`INSERT INTO "Chat" ("userId", "isPrivate", "updatedAt") SELECT 'bob', true, engine_now() AT TIME ZONE 'UTC' - interval '3 days' FROM generate_series(1, 200)`);
  const lost = await sent({ isPrivate: true });
  left.length = 0;
  await expireLease(lost.runId);
  await age(lost.chatId, "25 hours");

  const { runId } = await sent();
  await background();

  assert.deepEqual(worked.map((w) => w.runId), [runId]);
  assert.ok(await one(`SELECT 1 AS here FROM "Run" WHERE id = $1`, [lost.runId]), "the clean-up had not reached it");
});

test("repeating the send of a private chat past its time neither finds nor renews it", async () => {
  const clientKey = randomUUID();
  const { chatId, runId } = await sent({ clientKey, isPrivate: true, content: MARKER });
  left.length = 0;
  await expireLease(runId);
  await age(chatId, "25 hours");
  const rows = await everything(db);

  const res = await post({ clientKey });
  assert.equal(res.status, 404);
  assert.ok(!(await res.text()).includes(MARKER));
  await background();
  assert.deepEqual(worked, []);
  assert.deepEqual(await everything(db), rows);
});

test("a send deletes private chats 24 hours after their last message, and no others", async () => {
  const make = async (isPrivate: boolean, time: string) => {
    const { chatId, runId } = await sent({ isPrivate });
    await end(runId);
    await age(chatId, time);
    return chatId;
  };
  const gone = await make(true, "24 hours");
  const kept = [await make(true, "23 hours 59 minutes"), await make(false, "900 days")];
  const working = await sent({ isPrivate: true });
  await claim(db, working.runId); // a reply is being written right now
  await age(working.chatId, "25 hours");
  left.length = 0;

  const { chatId } = await sent();
  await background();

  assert.deepEqual((await db.query(`SELECT id FROM "Chat" ORDER BY id`)).map((c) => c.id), [...kept, working.chatId, chatId]);
  assert.equal(await one(`SELECT 1 FROM "Message" WHERE "chatId" = $1`, [gone]), undefined);
});

test("a send deletes the text events of runs that ended over 7 days ago, a limited number at a time", async () => {
  const old = await sent();
  await end(old.runId);
  const recent = await sent();
  await end(recent.runId);
  const unfinished = await sent();
  await db.query(`INSERT INTO "RunEvent" ("runId", seq, epoch, type, data) VALUES ($1, 1, 1, 'text', '{}')`, [unfinished.runId]);
  await db.query(`INSERT INTO "RunEvent" ("runId", seq, epoch, type, data) SELECT $1, n, 1, 'text', '{}' FROM generate_series(100, 1200) n`, [old.runId]);
  await db.query(`UPDATE "RunEvent" SET "createdAt" = engine_now() - interval '8 days' WHERE "runId" IN ($1, $2)`, [old.runId, unfinished.runId]);
  await db.query(`UPDATE "Run" SET "endedAt" = engine_now() - interval '8 days' WHERE id = $1`, [old.runId]);
  left.length = 0;
  const texts = async (id: string) => (await one(`SELECT count(*)::int AS n FROM "RunEvent" WHERE "runId" = $1 AND type = 'text'`, [id])).n;

  await sent();
  await background();
  assert.equal(await texts(old.runId), 102, "1000 of 1102 are gone");
  await sent();
  await background();

  assert.deepEqual([await texts(old.runId), await texts(recent.runId), await texts(unfinished.runId)], [0, 1, 1]);
  assert.ok(await one(`SELECT 1 AS here FROM "RunEvent" WHERE "runId" = $1 AND type = 'end'`, [old.runId]));
});

test("a failing clean-up does not stop the reply, and logs hold no text people wrote", async () => {
  const output: string[] = [];
  for (const method of ["log", "info", "warn", "error"] as const) mock.method(console, method, (...args: unknown[]) => void output.push(args.map((a) => (a instanceof Error ? a.stack : String(a))).join(" ")));
  const { runId } = await sent({ content: MARKER });
  const query = db.query;
  db.query = async () => { throw Object.assign(new Error(`failed: ${MARKER}`), { code: "P2010" }); };
  try {
    await background();
    const res = await post({ content: MARKER });
    assert.equal(res.status, 500);
    assert.ok(!(await res.text()).includes(MARKER));
  } finally {
    db.query = query;
  }
  assert.deepEqual(worked.map((w) => w.runId), [runId]);
  assert.ok(output.some((line) => line.includes("P2010")));
  assert.deepEqual(output.filter((line) => line.includes(MARKER)), []);
});

test("Stop asks a live worker, and ends the run itself when there is none", async () => {
  const ways: [string, (id: string) => Promise<unknown>, boolean][] = [
    ["queued", async () => {}, true],
    ["running", (id) => claim(db, id), false],
    ["abandoned", async (id) => { await claim(db, id); await expireLease(id); }, true],
    ["waiting", async (id) => { await claim(db, id); await db.query(`UPDATE "Run" SET status = 'waiting' WHERE id = $1`, [id]); }, true],
  ];
  for (const [name, arrange, itself] of ways) {
    const { runId } = await sent();
    left.length = worked.length = 0;
    await arrange(runId);
    for (let press = 0; press < 2; press++) assert.equal((await stop(runId)).status, 200, name);
    assert.equal((await one(`SELECT "stopRequested" FROM "Run" WHERE id = $1`, [runId])).stopRequested, true, name);
    await background();
    assert.deepEqual(worked.map((w) => w.runId), itself ? [runId, runId] : [], name);
  }
});

test("stopping an ended run changes nothing", async () => {
  const { runId } = await sent();
  left.length = 0;
  await end(runId);
  const rows = await everything(db);
  assert.equal((await stop(runId)).status, 200);
  assert.equal(left.length, 0);
  assert.deepEqual(await everything(db), rows);
});

test("nobody can stop someone else's run, a missing one or one in an expired private chat", async () => {
  const { runId } = await sent();
  const expired = await sent({ isPrivate: true });
  await age(expired.chatId, "24 hours");
  left.length = 0;
  const rows = await everything(db);

  assert.equal((await stop(expired.runId)).status, 404);
  signInAs("bob");
  for (const id of [runId, randomUUID(), "1", "a\u0000b", "' OR 1=1"]) assert.equal((await stop(id)).status, 404, id);
  assert.equal(left.length, 0);
  assert.deepEqual(await everything(db), rows);
  assert.deepEqual(await requestStop(db, runId, "bob"), null);
});
