import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import {
  append,
  claim,
  createRun,
  findAbandoned,
  finishRun,
  finishStep,
  loadRun,
  loadSteps,
  readEvents,
  release,
  requestStop,
  startStep,
  type Position,
  type Progress,
} from "@/lib/engine/store";
import type { Db } from "@/lib/engine/types";
import { createTestDb } from "../../helpers/pglite";
import { accepted, addPerson, everything, LIMITS, send } from "../../helpers/engine";

let db: Awaited<ReturnType<typeof createTestDb>>;
const NOON = Date.parse("2026-01-01T12:00:00Z");
let now = NOON;
const setClock = async (time: number) => {
  now = time;
  await db.query(`SELECT set_config('test.now', $1, false)`, [new Date(time).toISOString()]);
};
const pass = (ms: number) => setClock(now + ms);

before(async () => {
  db = await createTestDb();
  await db.exec(`CREATE OR REPLACE FUNCTION engine_now() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$ SELECT current_setting('test.now')::timestamptz $$`);
});
beforeEach(async () => {
  await db.reset();
  await setClock(NOON);
  await addPerson(db, "ann");
});
after(() => db.close());

const one = async <T = any>(sql: string, params?: unknown[]) => (await db.query<T>(sql, params))[0];
const text = (step: number, text: string): Progress => ({ type: "text", data: { step, text } });
const mark = (step: number, state: "started" | "finished"): Progress => ({ type: "step", data: { step, kind: "model", name: "answer", label: "", state } });
const changesNothing = async (what: () => Promise<unknown>) => {
  const before = await everything(db);
  const result = await what();
  assert.deepEqual(await everything(db), before);
  return result;
};
/** A run that a worker has just claimed. */
const working = async (more: Parameters<typeof send>[0] = {}) => {
  const run = (await claim(db, (await accepted(db, more)).id))!;
  return { run, at: { runId: run.id, epoch: run.epoch, seq: run.seq } as Position };
};
const setStatus = (runId: string, status: string) => db.query(`UPDATE "Run" SET status = $2 WHERE id = $1`, [runId, status]);

// createRun

test("a first send saves the chat, the question, the run and the count together", async () => {
  await db.query(`UPDATE "User" SET preferences = '{"nickname":"Annie"}'`);
  const result = await createRun(db, send({ runId: "r", clientKey: "k", content: "What is new?", title: "What is new?", model: "qwen" }));

  const chat = await one(`SELECT * FROM "Chat"`);
  const question = await one(`SELECT * FROM "Message"`);
  assert.deepEqual(result, {
    kind: "created",
    run: {
      id: "r",
      chatId: chat.id,
      userId: "ann",
      questionId: question.id,
      status: "queued",
      epoch: 0,
      takeovers: 0,
      seq: 0,
      stopRequested: false,
      input: { model: "qwen", mode: "normal", fileIds: [], preferences: { nickname: "Annie" }, isPrivate: false },
    },
    chat: { id: chat.id, title: "What is new?" },
    remaining: 19,
  });
  assert.deepEqual([chat.userId, chat.leafId, chat.isPrivate], ["ann", question.id, false]);
  assert.deepEqual([question.content, question.role, question.userId, question.parentId, question.attachments], ["What is new?", "user", "ann", null, null]);
  const times = await one(`SELECT c."createdAt"::text AS a, c."updatedAt"::text AS b, m."createdAt"::text AS c FROM "Chat" c, "Message" m`);
  assert.deepEqual(times, { a: "2026-01-01 12:00:00", b: "2026-01-01 12:00:00", c: "2026-01-01 12:00:00" });
  assert.deepEqual(await db.query(`SELECT day::text, key, "userId", count FROM "Usage"`), [{ day: "2026-01-01", key: "replies:ann", userId: "ann", count: 1 }]);
  assert.equal((await one(`SELECT count(*)::int AS n FROM "User" WHERE id = 'luno-ai'`)).n, 1);
});

test("a later send continues the branch on screen and keeps the title", async () => {
  const { run, at } = await working();
  const { message } = (await finishRun(db, at, { status: "done", content: "Hello", sources: [], events: [] }))!;
  await pass(60_000);

  const result = await createRun(db, send({ chatId: run.chatId, content: "And now?", title: "Not used", isPrivate: true }));

  assert.equal(result.kind, "created");
  assert.ok(result.kind === "created");
  assert.deepEqual(result.chat, { id: run.chatId, title: "Hi" });
  assert.equal(result.remaining, 18);
  const chat = await one(`SELECT "leafId", "isPrivate", "updatedAt"::text FROM "Chat"`);
  assert.deepEqual(chat, { leafId: result.run.questionId, isPrivate: false, updatedAt: "2026-01-01 12:01:00" });
  assert.equal((await one(`SELECT "parentId" FROM "Message" WHERE id = $1`, [result.run.questionId])).parentId, message.id);
});

test("a send in a chat that has no branch yet follows its last message", async () => {
  const chat = await one(`INSERT INTO "Chat" ("userId", "updatedAt") VALUES ('ann', '2026-01-01') RETURNING id`);
  await db.query(`INSERT INTO "Message" (content, "chatId", "userId", role) VALUES ('Old question', $1, 'ann', 'user')`, [chat.id]);
  const last = await one(`INSERT INTO "Message" (content, "chatId", "userId", role) VALUES ('Old answer', $1, 'ann', 'assistant') RETURNING id`, [chat.id]);
  await accepted(db); // a newer message in another chat
  const run = await accepted(db, { chatId: chat.id });
  assert.equal((await one(`SELECT "parentId" FROM "Message" WHERE id = $1`, [run.questionId])).parentId, last.id);
});

test("sending again with the same key returns the same run, whatever happened since", async () => {
  const first = send({ limits: { ...LIMITS, replies: 1 } });
  const created = await createRun(db, first);
  assert.ok(created.kind === "created");
  const again = { ...first, runId: "another" };

  assert.deepEqual(await changesNothing(() => createRun(db, again)), { ...created, kind: "existing" });
  assert.equal(((await createRun(db, { ...again, limits: { ...LIMITS, replies: 0 } })) as any).remaining, 0);

  const run = (await claim(db, first.runId))!;
  await finishRun(db, { runId: run.id, epoch: 1, seq: 0 }, { status: "done", content: "Hello", sources: [], events: [] });
  const late = await changesNothing(() => createRun(db, { ...again, chatId: run.chatId }));
  assert.ok((late as any).kind === "existing" && (late as any).run.id === first.runId && (late as any).run.status === "done");
});

test("one person's key does not find another person's run", async () => {
  await addPerson(db, "bob");
  const first = send();
  await createRun(db, first);
  assert.equal((await createRun(db, { ...first, runId: "bobs", userId: "bob" })).kind, "created");
});

test("a chat with a reply in progress refuses a second one and names it", async () => {
  const run = await accepted(db);
  for (const status of ["queued", "running", "waiting"]) {
    await setStatus(run.id, status);
    assert.deepEqual(await changesNothing(() => createRun(db, send({ chatId: run.chatId }))), { kind: "busy", runId: run.id });
  }
  for (const status of ["done", "failed", "stopped"]) {
    await setStatus(run.id, status);
    const next = await accepted(db, { chatId: run.chatId });
    await setStatus(next.id, "done");
  }
});

test("a chat that is missing, someone else's or a private one past its day is not found", async () => {
  await addPerson(db, "bob");
  const bobs = await accepted(db, { userId: "bob" });
  await setStatus(bobs.id, "done");
  const secret = await accepted(db, { isPrivate: true });
  await setStatus(secret.id, "done");
  const open = await accepted(db);
  await setStatus(open.id, "done");
  const find = (chatId: number) => createRun(db, send({ chatId }));

  assert.deepEqual(await changesNothing(() => find(bobs.chatId)), { kind: "notFound" });
  assert.deepEqual(await changesNothing(() => find(987654)), { kind: "notFound" });

  const DAY = 24 * 3600_000;
  await setClock(NOON + DAY);
  assert.deepEqual(await changesNothing(() => find(secret.chatId)), { kind: "notFound" });
  assert.equal((await find(open.chatId)).kind, "created");
  await setClock(NOON + DAY - 1);
  assert.equal((await find(secret.chatId)).kind, "created");
});

test("a person without a row is not created", async () => {
  assert.deepEqual(await changesNothing(() => createRun(db, send({ userId: "gone" }))), { kind: "noUser" });
});

test("the last allowed reply is accepted, the next is refused and leaves nothing, and a new UTC day starts again", async () => {
  await setClock(Date.parse("2026-01-01T23:59:59.999Z"));
  const limits = { ...LIMITS, replies: 2 };
  await accepted(db, { limits });
  const last = await createRun(db, send({ limits }));
  assert.ok(last.kind === "created");
  assert.equal(last.remaining, 0);

  assert.deepEqual(await changesNothing(() => createRun(db, send({ limits }))), { kind: "limit", which: "replies" });
  await db.query(`DELETE FROM "Chat"`);
  assert.deepEqual(await createRun(db, send({ limits })), { kind: "limit", which: "replies" });

  await setClock(Date.parse("2026-01-02T00:00:00Z"));
  const next = await createRun(db, send({ limits }));
  assert.ok(next.kind === "created");
  assert.equal(next.remaining, 1);
  assert.equal((await one(`SELECT count FROM "Usage" WHERE day = '2026-01-02'`)).count, 1);
});

test("the day that is counted is the UTC day, whatever the time zone of the connection", async (t) => {
  await db.query(`SET TimeZone = 'Asia/Tokyo'`);
  t.after(() => db.query(`RESET TimeZone`));
  await setClock(Date.parse("2026-01-01T22:00:00Z")); // already January 2 in Tokyo
  await accepted(db);
  assert.deepEqual(await db.query(`SELECT day::text, count FROM "Usage"`), [{ day: "2026-01-01", count: 1 }]);
  assert.equal((await one(`SELECT "createdAt"::text AS at FROM "Message"`)).at, "2026-01-01 22:00:00");
});

test("a person who is called Luno does not keep the assistant's row from being made", async () => {
  await db.query(`UPDATE "User" SET username = 'Luno'`);
  const { at } = await working();
  assert.ok(await finishRun(db, at, { status: "done", content: "Hello", sources: [], events: [] }));
});

test("a research answer also counts as a reply, and has a limit for each person and one for everyone", async () => {
  await addPerson(db, "bob");
  await addPerson(db, "cy");
  const limits = { ...LIMITS, research: 1, researchForEveryone: 2 };
  await accepted(db, { mode: "research", limits });
  assert.deepEqual(await changesNothing(() => createRun(db, send({ mode: "research", limits }))), { kind: "limit", which: "research" });
  await accepted(db, { userId: "bob", mode: "research", limits });
  assert.deepEqual(await changesNothing(() => createRun(db, send({ userId: "cy", mode: "research", limits }))), { kind: "limit", which: "researchForEveryone" });
  await accepted(db, { userId: "cy", limits });

  assert.deepEqual(await db.query(`SELECT key, "userId", count FROM "Usage" ORDER BY key`), [
    { key: "replies:ann", userId: "ann", count: 1 },
    { key: "replies:bob", userId: "bob", count: 1 },
    { key: "replies:cy", userId: "cy", count: 1 },
    { key: "research", userId: null, count: 2 },
    { key: "research:ann", userId: "ann", count: 1 },
    { key: "research:bob", userId: "bob", count: 1 },
  ]);
});

test("files are stored with the send up to the person's cap, and text can still be sent when it is full", async () => {
  await addPerson(db, "bob");
  const file = (id: string, bytes: Buffer) => ({ id, name: `${id}.bin`, mimeType: "image/png", data: bytes.toString("base64") });
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  const run = await accepted(db, { files: [file("a", bytes), file("b", Buffer.alloc(700))] });

  const saved = await one(`SELECT * FROM "File" WHERE id = 'a'`);
  assert.deepEqual({ ...saved, data: Buffer.from(saved.data) }, { id: "a", userId: "ann", chatId: run.chatId, name: "a.bin", mimeType: "image/png", size: 256, data: bytes });
  assert.deepEqual(run.input.fileIds, ["a", "b"]);
  assert.deepEqual((await one(`SELECT attachments FROM "Message" WHERE id = $1`, [run.questionId])).attachments, [
    { name: "a.bin", mimeType: "image/png" },
    { name: "b.bin", mimeType: "image/png" },
  ]);

  assert.deepEqual(await changesNothing(() => createRun(db, send({ files: [file("c", Buffer.alloc(45))] }))), { kind: "storage" });
  await accepted(db, { files: [file("d", Buffer.alloc(44))] }); // 1000 bytes: exactly the cap
  await accepted(db, { limits: { ...LIMITS, storageBytes: 10 } });
  await accepted(db, { userId: "bob", files: [file("e", Buffer.alloc(1000))] });
});

test("whether a run is private comes from its chat, not from the send", async () => {
  const run = await accepted(db, { isPrivate: true });
  assert.equal(run.input.isPrivate, true);
  assert.equal((await one(`SELECT "isPrivate" FROM "Chat"`)).isPrivate, true);
  await setStatus(run.id, "done");
  assert.equal((await accepted(db, { chatId: run.chatId, isPrivate: false })).input.isPrivate, true);
});

test("text Postgres cannot store is cleaned, and everything else is kept as it was", async () => {
  const run = await accepted(db, { content: "a\u0000b \ud83d c 😀 \\u0000 \\ud83d \"q\"" });
  assert.equal((await one(`SELECT content FROM "Message" WHERE id = $1`, [run.questionId])).content, "ab \ufffd c 😀 \\u0000 \\ud83d \"q\"");
});

test("a send whose answer was lost is found again instead of saved twice, and one that failed saves nothing", async () => {
  const flaky = (failures: number, afterwards: boolean): Db => ({
    query: async (sql, params) => {
      const rows = !afterwards && failures > 0 ? [] : await db.query<any>(sql, params);
      if (failures-- > 0) throw new Error("connection lost");
      return rows;
    },
  });
  const lost = send();
  const found = await createRun(flaky(1, true), lost);
  assert.ok(found.kind === "existing" && found.run.id === lost.runId);
  assert.equal((await one(`SELECT count FROM "Usage"`)).count, 1);

  assert.equal((await createRun(flaky(1, false), send())).kind, "created");
  await changesNothing(() => assert.rejects(createRun(flaky(99, false), send()), /connection lost/));
});

// claim

test("a queued run is claimed once, and again only after its lease ran out", async () => {
  const { id } = await accepted(db);
  const first = (await claim(db, id))!;
  assert.deepEqual([first.status, first.epoch, first.takeovers], ["running", 1, 0]);
  assert.equal(await claim(db, id), null);
  await pass(8000);
  assert.equal(await claim(db, id), null);
  await pass(1);
  const second = (await claim(db, id))!;
  assert.deepEqual([second.status, second.epoch, second.takeovers], ["running", 2, 1]);
  assert.equal(await claim(db, id), null);
});

test("a waiting run is claimed when its time is over or Stop was pressed, and that is not a takeover", async () => {
  for (const stop of [false, true]) {
    const { run } = await working();
    await db.query(`UPDATE "Run" SET status = 'waiting', "leaseUntil" = engine_now() + interval '2 minutes' WHERE id = $1`, [run.id]);
    assert.equal(await claim(db, run.id), null);
    if (stop) await requestStop(db, run.id, "ann");
    else await pass(120_001);
    const next = (await claim(db, run.id))!;
    assert.deepEqual([next.status, next.epoch, next.takeovers, next.stopRequested], ["running", 2, 0, stop]);
  }
});

test("a run that ended or does not exist cannot be claimed", async () => {
  const { id } = await accepted(db);
  await db.query(`UPDATE "Run" SET "stopRequested" = true`);
  await pass(60_000);
  for (const status of ["done", "failed", "stopped"]) {
    await setStatus(id, status);
    assert.equal(await claim(db, id), null, status);
  }
  assert.equal(await claim(db, "missing"), null);
});

// append

test("events are numbered on from the last one and read back in order", async () => {
  const { at } = await working();
  const pieces = Array.from({ length: 12 }, (_, i) => text(0, `${i} `));
  assert.deepEqual(await append(db, at, pieces), { seq: 12, stopRequested: false });
  assert.deepEqual(await append(db, { ...at, seq: 12 }, [text(0, "end"), { type: "reset", data: { step: 0 } }]), { seq: 14, stopRequested: false });

  const log = (await readEvents(db, at.runId, 0))!;
  assert.deepEqual(log.events, [
    ...pieces.map((event, i) => ({ seq: i + 1, ...event })),
    { seq: 13, ...text(0, "end") },
    { seq: 14, type: "reset", data: { step: 0 } },
  ]);
  assert.deepEqual((await readEvents(db, at.runId, 13))!.events.map((e) => e.seq), [14]);
  assert.deepEqual([...new Set((await db.query(`SELECT epoch FROM "RunEvent"`)).map((e) => e.epoch))], [1]);
});

test("writing the same batch again changes nothing", async () => {
  const { at } = await working();
  await append(db, at, [text(0, "once")]);
  assert.equal(await changesNothing(() => append(db, at, [text(0, "once")])), null);
});

test("a write keeps the lease for 8 more seconds, also one without events", async () => {
  const { at } = await working();
  await pass(5000);
  await append(db, at, []);
  await pass(8000);
  assert.equal(await claim(db, at.runId), null);
  await append(db, at, [text(0, "a")]);
  await pass(8000);
  assert.equal(await claim(db, at.runId), null);
});

test("a worker that slept past its lease can go on until it is replaced, and then writes nothing", async () => {
  const { at } = await working();
  await startStep(db, at, { index: 0, kind: "model", name: "answer", input: null }, [mark(0, "started")]);
  const old = { ...at, seq: 1 };
  await pass(60_000);
  assert.deepEqual(await append(db, old, []), { seq: 1, stopRequested: false });
  await pass(60_000);
  await claim(db, at.runId);

  for (const write of [
    () => append(db, old, []),
    () => append(db, old, [text(0, "late")]),
    () => startStep(db, old, { index: 1, kind: "tool", name: "web_search", input: {} }, [mark(1, "started")]),
    () => finishStep(db, old, { index: 0, output: { text: "late", toolCalls: [], model: "m" } }, [mark(0, "finished")]),
    () => finishRun(db, old, { status: "done", content: "late", sources: [], events: [] }),
  ])
    assert.equal(await changesNothing(write), null);
  assert.equal(await changesNothing(() => release(db, old)), false);
});

test("nothing is written to a run that is not running", async () => {
  const { at } = await working();
  await startStep(db, at, { index: 0, kind: "model", name: "answer", input: null }, [mark(0, "started")]);
  const here = { ...at, seq: 1 };
  for (const status of ["queued", "waiting", "done", "failed", "stopped"]) {
    await setStatus(at.runId, status);
    for (const write of [
      () => append(db, here, [text(0, "x")]),
      () => startStep(db, here, { index: 1, kind: "tool", name: "t", input: {} }, [mark(1, "started")]),
      () => finishStep(db, here, { index: 0, output: { text: "", toolCalls: [], model: "m" } }, [mark(0, "finished")]),
      () => finishRun(db, here, { status: "done", content: "x", sources: [], events: [] }),
    ])
      assert.equal(await changesNothing(write), null, status);
    assert.equal(await changesNothing(() => release(db, here)), false);
  }
});

test("a write tells the worker that Stop was pressed", async () => {
  const { at } = await working();
  await requestStop(db, at.runId, "ann");
  assert.deepEqual(await append(db, at, []), { seq: 0, stopRequested: true });
});

test("events and results Postgres cannot store as they are get cleaned, object keys too", async () => {
  const { at } = await working();
  await append(db, at, [text(0, "a\u0000\ude00b")]);
  assert.deepEqual((await readEvents(db, at.runId, 0))!.events[0].data, { step: 0, text: "a\ufffdb" });
  await startStep(db, { ...at, seq: 1 }, { index: 0, kind: "tool", name: "t", input: { "k\u0000": "\u0000" } }, [mark(0, "started")]);
  await finishStep(db, { ...at, seq: 2 }, { index: 0, output: { result: ["\ud800", "😀"] } }, [mark(0, "finished")]);
  assert.deepEqual(await loadSteps(db, at.runId), [{ index: 0, kind: "tool", name: "t", input: { k: "" }, output: { result: ["\ufffd", "😀"] } }]);
});

// steps

test("a step is started and finished together with its events", async () => {
  const { at } = await working();
  const output = { text: "Hello", toolCalls: [], model: "m", raw: [{ thoughtSignature: "abc" }] };
  assert.deepEqual(await startStep(db, at, { index: 0, kind: "model", name: "answer", input: { round: 0 } }, [mark(0, "started")]), { seq: 1, stopRequested: false });
  assert.deepEqual(await loadSteps(db, at.runId), [{ index: 0, kind: "model", name: "answer", input: { round: 0 }, output: null }]);
  await pass(1000);
  assert.deepEqual(await finishStep(db, { ...at, seq: 1 }, { index: 0, output }, [text(0, "lo"), mark(0, "finished")]), { seq: 3, stopRequested: false });
  assert.deepEqual(await loadSteps(db, at.runId), [{ index: 0, kind: "model", name: "answer", input: { round: 0 }, output }]);
  assert.deepEqual((await readEvents(db, at.runId, 1))!.events.map((e) => e.type), ["text", "step"]);
  assert.deepEqual(await one(`SELECT epoch, "finishedAt" - "startedAt" = interval '1 second' AS second FROM "RunStep"`), { epoch: 1, second: true });
});

test("a finished step is neither started nor finished again", async () => {
  const { at } = await working();
  const step = { index: 0, kind: "tool", name: "t", input: {} } as const;
  await startStep(db, at, step, [mark(0, "started")]);
  await finishStep(db, { ...at, seq: 1 }, { index: 0, output: { result: 1 } }, [mark(0, "finished")]);
  const here = { ...at, seq: 2 };
  assert.equal(await changesNothing(() => startStep(db, here, step, [mark(0, "started")])), null);
  assert.equal(await changesNothing(() => finishStep(db, here, { index: 0, output: { result: 2 } }, [mark(0, "finished")])), null);
});

test("the next worker starts an unfinished step again and only then can finish it", async () => {
  const { at } = await working();
  await startStep(db, at, { index: 0, kind: "tool", name: "t", input: { try: 1 } }, [mark(0, "started")]);
  await pass(8001);
  await claim(db, at.runId);
  const next = { ...at, epoch: 2, seq: 1 };
  const finish = (seq: number) => finishStep(db, { ...next, seq }, { index: 0, output: { result: 1 } }, [mark(0, "finished")]);

  assert.equal(await changesNothing(() => finish(1)), null);
  await startStep(db, next, { index: 0, kind: "tool", name: "t", input: { try: 2 } }, [mark(0, "started")]);
  assert.deepEqual(await one(`SELECT input, epoch FROM "RunStep"`), { input: { try: 2 }, epoch: 2 });
  assert.equal((await finish(2))!.seq, 3);
});

// finishRun

test("a finished run saves its answer and writes the end last, with the message as it was saved", async () => {
  const { run, at } = await working({ content: "Hi there" });
  await append(db, at, [text(0, "Hel")]);
  await pass(60_000);
  const sources = [{ title: "BBC", url: "https://bbc.com" }];
  const finished = (await finishRun(db, { ...at, seq: 1 }, { status: "done", content: "Hello", sources, events: [text(0, "lo")] }))!;

  const row = await one(`SELECT id, content, "chatId", "userId", role, "parentId", "runId", sources, "createdAt"::text FROM "Message" WHERE "runId" = $1`, [run.id]);
  assert.deepEqual(row, { id: finished.message.id, content: "Hello", chatId: run.chatId, userId: "luno-ai", role: "assistant", parentId: run.questionId, runId: run.id, sources, createdAt: "2026-01-01 12:01:00" });
  const { createdAt, ...message } = finished.message;
  assert.equal(Date.parse(createdAt), NOON + 60_000);
  assert.deepEqual(message, { id: row.id, chatId: run.chatId, role: "assistant", content: "Hello", parentId: run.questionId, runId: run.id, sources });

  assert.equal(finished.seq, 3);
  const log = (await readEvents(db, run.id, 1))!;
  assert.deepEqual(log, { status: "done", claimable: false, events: [{ seq: 2, ...text(0, "lo") }, { seq: 3, type: "end", data: { status: "done", message: finished.message } }] });
  assert.deepEqual(await one(`SELECT status, seq, "leaseUntil", "endedAt" = engine_now() AS now FROM "Run"`), { status: "done", seq: 3, leaseUntil: null, now: true });
  assert.deepEqual(await one(`SELECT "leafId", "updatedAt"::text, context FROM "Chat"`), { leafId: row.id, updatedAt: "2026-01-01 12:01:00", context: "User: Hi there\nAI: Hello" });
});

test("a run ends once", async () => {
  const { at } = await working();
  const finish = (seq: number) => finishRun(db, { ...at, seq }, { status: "done", content: "Hello", sources: [], events: [] });
  const { seq } = (await finish(at.seq))!;
  for (const from of [at.seq, seq]) assert.equal(await changesNothing(() => finish(from)), null);
});

test("a run is not ended by a worker that does not know its last event", async () => {
  const { at } = await working();
  await append(db, at, [text(0, "a"), text(0, "b")]);
  for (const seq of [0, 1, 3]) assert.equal(await changesNothing(() => finishRun(db, { ...at, seq }, { status: "done", content: "a", sources: [], events: [] })), null);
});

test("a failed or stopped run saves its message too, even an empty one", async () => {
  for (const [status, content] of [["failed", "Please try again."], ["stopped", ""]] as const) {
    const { run, at } = await working();
    const { message } = (await finishRun(db, at, { status, content, sources: [], events: [] }))!;
    assert.deepEqual([message.content, message.sources], [content, null]);
    assert.equal((await loadRun(db, run.id))!.status, status);
    assert.equal((await one(`SELECT "leafId" FROM "Chat" WHERE id = $1`, [run.chatId])).leafId, message.id);
  }
});

test("the text history grows by one exchange in the format the older version reads", async () => {
  const file = (name: string) => ({ id: name, name, mimeType: "text/plain", data: "YQ==" });
  const first = await working({ content: "Read these", files: [file("a.txt"), file("b.txt")] });
  await finishRun(db, first.at, { status: "done", content: "Done", sources: [], events: [] });
  const second = await working({ chatId: first.run.chatId, content: "Thanks" });
  await finishRun(db, second.at, { status: "done", content: "Sure", sources: [], events: [] });
  assert.equal((await one(`SELECT context FROM "Chat"`)).context, "User: Read these\n(Attached: a.txt, b.txt)\nAI: Done\nUser: Thanks\nAI: Sure");
});

test("the branch on screen moves to the answer only if it still ends at the question", async () => {
  const { run, at } = await working();
  const other = await one(`INSERT INTO "Message" (content, "chatId", "userId", role) VALUES ('Other', $1, 'ann', 'user') RETURNING id`, [run.chatId]);
  await db.query(`UPDATE "Chat" SET "leafId" = $1`, [other.id]);
  await finishRun(db, at, { status: "done", content: "Hello", sources: [], events: [] });
  assert.equal((await one(`SELECT "leafId" FROM "Chat"`)).leafId, other.id);
});

// release, stop, reading

test("a run that is handed over can be claimed at once, and that is not a takeover", async () => {
  const { run, at } = await working();
  assert.equal(await release(db, at), true);
  assert.equal((await loadRun(db, run.id))!.status, "queued");
  const next = (await claim(db, run.id))!;
  assert.deepEqual([next.epoch, next.takeovers], [2, 0]);
});

test("Stop is noted once for the owner only, and says whether someone has to end the run", async () => {
  const { id } = await accepted(db);
  assert.equal(await changesNothing(() => requestStop(db, id, "bob")), null);
  assert.equal(await changesNothing(() => requestStop(db, "missing", "ann")), null);

  assert.deepEqual(await requestStop(db, id, "ann"), { claimable: true });
  assert.equal((await loadRun(db, id))!.stopRequested, true);
  await claim(db, id);
  assert.deepEqual(await requestStop(db, id, "ann"), { claimable: false });
  await pass(8001);
  assert.deepEqual(await requestStop(db, id, "ann"), { claimable: true });
  await setStatus(id, "waiting");
  await setClock(NOON);
  assert.deepEqual(await requestStop(db, id, "ann"), { claimable: true });

  await db.query(`UPDATE "Run" SET "stopRequested" = false, status = 'done'`);
  assert.deepEqual(await changesNothing(() => requestStop(db, id, "ann")), { claimable: false });
});

test("reading says whether the run can be claimed, exactly when claiming works", async () => {
  const { id } = await accepted(db);
  const claimable = async () => (await readEvents(db, id, 0))!.claimable;
  assert.equal(await claimable(), true);
  await claim(db, id);
  assert.equal(await claimable(), false);
  await pass(8001);
  assert.equal(await claimable(), true);
  await setStatus(id, "done");
  assert.equal(await claimable(), false);
  assert.equal(await readEvents(db, "missing", 0), null);
});

test("an abandoned run is one nobody took or kept, the longest abandoned first", async () => {
  assert.equal(await findAbandoned(db), null);
  const queued = await accepted(db);
  await pass(1000);
  const { run: held, at } = await working();
  assert.equal(await findAbandoned(db), null, "a new run is left to the worker that is about to take it");
  await pass(7001);
  assert.equal(await findAbandoned(db), queued.id);
  await claim(db, queued.id);
  assert.equal(await findAbandoned(db), null);
  await append(db, at, []);
  await release(db, at);
  await pass(1);
  assert.equal(await findAbandoned(db), held.id);
  await db.query(`UPDATE "Run" SET status = 'done'`);
  assert.equal(await findAbandoned(db), null);
});

test("a run whose chat was deleted accepts nothing and nothing comes back", async () => {
  const { run, at } = await working();
  await db.query(`DELETE FROM "Chat" WHERE id = $1`, [run.chatId]);
  for (const write of [
    () => claim(db, run.id),
    () => loadRun(db, run.id),
    () => append(db, at, [text(0, "x")]),
    () => startStep(db, at, { index: 0, kind: "tool", name: "t", input: {} }, [mark(0, "started")]),
    () => finishRun(db, at, { status: "done", content: "x", sources: [], events: [] }),
  ])
    assert.equal(await changesNothing(write), null);
  assert.equal(await changesNothing(() => release(db, at)), false);
});
