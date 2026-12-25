import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { createTestDb, migrations } from "../../helpers/pglite";

let db: Awaited<ReturnType<typeof createTestDb>>;
before(async () => {
  db = await createTestDb();
});
beforeEach(() => db.reset());
after(() => db.close());

const refused = (code: string) => (error: any) => error.code === code;
const NOT_UNIQUE = refused("23505");
const NO_PARENT = refused("23503");
const FAILS_CHECK = refused("23514");

const one = async <T = any>(sql: string, params?: unknown[]) => (await db.query<T>(sql, params))[0];
const addUser = (id: string) => db.query(`INSERT INTO "User" (id, email) VALUES ($1::text, $1::text || '@example.com') ON CONFLICT DO NOTHING`, [id]);
const addChat = async (userId: string): Promise<number> =>
  (await one(`INSERT INTO "Chat" ("userId", "updatedAt") VALUES ($1, now()) RETURNING id`, [userId])).id;
const addMessage = async (chatId: number, userId: string, more: { parentId?: number; runId?: string } = {}): Promise<number> =>
  (
    await one(
      `INSERT INTO "Message" (content, "chatId", "userId", role, "parentId", "runId") VALUES ('Hi', $1, $2, 'user', $3, $4) RETURNING id`,
      [chatId, userId, more.parentId ?? null, more.runId ?? null],
    )
  ).id;
const addRun = (id: string, chatId: number, userId: string, questionId: number, status = "queued", clientKey = id) =>
  db.query(
    `INSERT INTO "Run" (id, "chatId", "userId", "questionId", "clientKey", status, input) VALUES ($1, $2, $3, $4, $5, $6, '{}')`,
    [id, chatId, userId, questionId, clientKey, status],
  );

/** A person with one row in every table: a question, its finished run with a step, an event and a file, and the answer. */
async function seedPerson(id: string) {
  await addUser("luno-ai");
  await addUser(id);
  const chatId = await addChat(id);
  const questionId = await addMessage(chatId, id);
  const runId = `run-${id}`;
  await addRun(runId, chatId, id, questionId, "done");
  const answerId = await addMessage(chatId, "luno-ai", { parentId: questionId, runId });
  await db.query(`UPDATE "Chat" SET "leafId" = $1 WHERE id = $2`, [answerId, chatId]);
  await db.query(`INSERT INTO "RunStep" ("runId", index, kind, name, epoch) VALUES ($1, 0, 'model', 'answer', 1)`, [runId]);
  await db.query(`INSERT INTO "RunEvent" ("runId", seq, epoch, type, data) VALUES ($1, 1, 1, 'text', '{}')`, [runId]);
  await db.query(
    `INSERT INTO "File" (id, "userId", "chatId", name, "mimeType", size, data) VALUES ($1, $2, $3, 'a.txt', 'text/plain', 1, 'a')`,
    [`file-${id}`, id, chatId],
  );
  await db.query(`INSERT INTO "Memory" ("userId", text) VALUES ($1, 'Likes tea')`, [id]);
  await db.query(`INSERT INTO "Usage" (day, key, "userId", count) VALUES ('2026-01-01', 'replies:' || $1::text, $1::text, 3)`, [id]);
  return { chatId, questionId, runId, answerId };
}

const TABLES = ["User", "Chat", "Message", "Run", "RunStep", "RunEvent", "File", "Memory", "Usage"] as const;
const counts = async () => {
  const row: Record<string, number> = {};
  for (const table of TABLES) row[table] = (await one(`SELECT count(*)::int AS n FROM "${table}"`)).n;
  return row;
};

test("engine_now moves within a statement and is the time new rows get", async () => {
  const row = await one(`SELECT engine_now() AS a, pg_sleep(0.02), engine_now() AS b, pg_typeof(engine_now())::text AS type`);
  assert.ok(row.b > row.a);
  assert.equal(row.type, "timestamp with time zone");

  await db.query("BEGIN");
  try {
    await db.query(`CREATE OR REPLACE FUNCTION engine_now() RETURNS timestamptz LANGUAGE sql AS $$ SELECT timestamptz '2030-01-01 00:00:00Z' $$`);
    const { runId } = await seedPerson("ann");
    const times = await one(
      `SELECT r."createdAt" AS run, s."startedAt" AS step, e."createdAt" AS event
       FROM "Run" r JOIN "RunStep" s ON s."runId" = r.id JOIN "RunEvent" e ON e."runId" = r.id WHERE r.id = $1`,
      [runId],
    );
    for (const [name, time] of Object.entries(times)) assert.equal((time as Date).toISOString(), "2030-01-01T00:00:00.000Z", name);
  } finally {
    await db.query("ROLLBACK");
  }
});

test("a chat has at most one active run, and any number of ended ones", async () => {
  await addUser("ann");
  const chatId = await addChat("ann");
  const questionId = await addMessage(chatId, "ann");
  const active = ["queued", "running", "waiting"];
  for (const status of ["done", "failed", "stopped", "done"]) await addRun(crypto.randomUUID(), chatId, "ann", questionId, status);

  for (const first of active) {
    await addRun("first", chatId, "ann", questionId, first);
    for (const second of active) await assert.rejects(addRun("second", chatId, "ann", questionId, second), NOT_UNIQUE, `${first} then ${second}`);
    await db.query(`UPDATE "Run" SET status = 'done' WHERE id = 'first'`);
    await addRun("second", chatId, "ann", questionId, first);
    await db.query(`DELETE FROM "Run" WHERE id IN ('first', 'second')`);
  }

  await addRun("here", chatId, "ann", questionId);
  const otherChat = await addChat("ann");
  await addRun("there", otherChat, "ann", await addMessage(otherChat, "ann"));
});

test("a run's status is one of the six known ones", async () => {
  const { chatId, questionId } = await seedPerson("ann");
  await assert.rejects(addRun("typo", chatId, "ann", questionId, "runing"), FAILS_CHECK);
});

test("one person's client key makes one run", async () => {
  const ann = await seedPerson("ann");
  const bob = await seedPerson("bob");
  await addRun("a", ann.chatId, "ann", ann.questionId, "done", "key");

  await assert.rejects(addRun("b", ann.chatId, "ann", ann.questionId, "done", "key"), NOT_UNIQUE);
  await addRun("c", bob.chatId, "bob", bob.questionId, "done", "key");
});

test("a run saves at most one answer", async () => {
  const { chatId, questionId, runId } = await seedPerson("ann");
  await assert.rejects(addMessage(chatId, "luno-ai", { parentId: questionId, runId }), NOT_UNIQUE);
});

test("a new chat, its question, its run and the raised count can be saved by one statement", async () => {
  await addUser("ann");
  const send = (runId: string, clientKey: string) =>
    db.query(
      `WITH ids AS MATERIALIZED (
         SELECT nextval(pg_get_serial_sequence('"Chat"', 'id'))::int AS chat, nextval(pg_get_serial_sequence('"Message"', 'id'))::int AS question
       ), chat AS (
         INSERT INTO "Chat" (id, "userId", "leafId", "updatedAt") SELECT chat, 'ann', question, engine_now() AT TIME ZONE 'UTC' FROM ids
       ), question AS (
         INSERT INTO "Message" (id, content, "chatId", "userId", role) SELECT question, 'Hi', chat, 'ann', 'user' FROM ids
       ), counted AS (
         INSERT INTO "Usage" (day, key, "userId", count) VALUES ((engine_now() AT TIME ZONE 'UTC')::date, 'replies:ann', 'ann', 1)
         ON CONFLICT (day, key) DO UPDATE SET count = "Usage".count + 1
       )
       INSERT INTO "Run" (id, "chatId", "userId", "questionId", "clientKey", input) SELECT $1::text, chat, 'ann', question, $2::text, '{}' FROM ids`,
      [runId, clientKey],
    );
  await send("a", "key-a");
  await send("b", "key-b");
  await assert.rejects(send("c", "key-b"), NOT_UNIQUE);

  assert.deepEqual(await counts(), { User: 1, Chat: 2, Message: 2, Run: 2, RunStep: 0, RunEvent: 0, File: 0, Memory: 0, Usage: 1 });
  assert.equal((await one(`SELECT count FROM "Usage"`)).count, 2);
  assert.deepEqual(await one(`SELECT status, epoch, takeovers, seq, "stopRequested", "leaseUntil", "endedAt" FROM "Run" WHERE id = 'a'`), {
    status: "queued",
    epoch: 0,
    takeovers: 0,
    seq: 0,
    stopRequested: false,
    leaseUntil: null,
    endedAt: null,
  });
});

test("deleting a chat deletes everything in it and nothing else", async () => {
  const { chatId, runId } = await seedPerson("ann");
  await seedPerson("bob");

  await db.query(`DELETE FROM "Chat" WHERE id = $1`, [chatId]);

  assert.deepEqual(await counts(), { User: 3, Chat: 1, Message: 2, Run: 1, RunStep: 1, RunEvent: 1, File: 1, Memory: 2, Usage: 2 });
  assert.equal((await one(`SELECT id FROM "Run"`)).id, "run-bob");
  await assert.rejects(addMessage(chatId, "luno-ai"), NO_PARENT);
  await assert.rejects(db.query(`INSERT INTO "RunEvent" ("runId", seq, epoch, type, data) VALUES ($1, 2, 1, 'text', '{}')`, [runId]), NO_PARENT);
});

test("deleting a person deletes everything they own and nothing else", async () => {
  await seedPerson("ann");
  await seedPerson("bob");
  await db.query(`INSERT INTO "Usage" (day, key, count) VALUES ('2026-01-01', 'research', 1)`);

  await db.query(`DELETE FROM "User" WHERE id = 'ann'`);

  assert.deepEqual(await counts(), { User: 2, Chat: 1, Message: 2, Run: 1, RunStep: 1, RunEvent: 1, File: 1, Memory: 1, Usage: 2 });
  assert.deepEqual(
    (await db.query(`SELECT key FROM "Usage" ORDER BY key`)).map((u) => u.key),
    ["replies:bob", "research"],
  );
});

test("deleting a message or a run leaves the rest of the chat", async () => {
  const { chatId, questionId, answerId } = await seedPerson("ann");
  const next = await addMessage(chatId, "ann", { parentId: answerId });

  await db.query(`DELETE FROM "Message" WHERE id = $1`, [answerId]);
  assert.equal((await one(`SELECT "leafId" FROM "Chat"`)).leafId, null);
  assert.equal((await one(`SELECT "parentId" FROM "Message" WHERE id = $1`, [next])).parentId, null);
  assert.equal((await counts()).Run, 1);

  await addRun("again", chatId, "ann", questionId, "done");
  const answer = await addMessage(chatId, "luno-ai", { parentId: questionId, runId: "again" });
  await db.query(`DELETE FROM "Message" WHERE id = $1`, [questionId]);
  assert.deepEqual(await one(`SELECT "parentId", "runId" FROM "Message" WHERE id = $1`, [answer]), { parentId: null, runId: null });
  assert.equal((await counts()).Run, 0);
});

test("file bytes sent as base64 inside JSON are stored unchanged", async () => {
  const { chatId } = await seedPerson("ann");
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));

  const saved = await one(
    `INSERT INTO "File" (id, "userId", "chatId", name, "mimeType", size, data)
     SELECT f->>'id', 'ann', $1::int, 'b.bin', 'application/octet-stream', octet_length(decode(f->>'data', 'base64')), decode(f->>'data', 'base64')
     FROM jsonb_array_elements($2::jsonb) f RETURNING size, data`,
    [chatId, JSON.stringify([{ id: "f", data: bytes.toString("base64") }])],
  );

  assert.equal(saved.size, 256);
  assert.deepEqual(Buffer.from(saved.data), bytes);
});

test("deletes and clean-up do not have to read whole tables", async () => {
  // Foreign keys with no index that starts with their column: each delete of the row they point to scans the table.
  const unindexed = await db.query(
    `SELECT c.conrelid::regclass::text || '.' || a.attname AS key
     FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype = 'f' AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1] AND i.indpred IS NULL)
     ORDER BY 1`,
  );
  // Only deleting an account uses these two, once.
  assert.deepEqual(unindexed.map((u) => u.key), ['"Message".userId', '"Usage".userId']);

  await db.query("SET enable_seqscan = off");
  const plan = async (sql: string) => (await db.query(`EXPLAIN ${sql}`)).map((row) => row["QUERY PLAN"]).join("\n");
  assert.match(
    await plan(`SELECT id FROM "Run" WHERE status = 'queued' OR (status IN ('running', 'waiting') AND "leaseUntil" < engine_now()) ORDER BY "leaseUntil" LIMIT 1`),
    /Run_active_leaseUntil_idx/,
  );
  // The time is read once, by a subselect: compared directly, a clock that keeps moving makes Postgres check every row.
  assert.match(
    await plan(`SELECT "runId", seq FROM "RunEvent" WHERE type = 'text' AND "createdAt" < (SELECT engine_now() - interval '7 days') ORDER BY "createdAt" LIMIT 500`),
    /RunEvent_text_createdAt_idx.*\n.*Index Cond/,
  );
  assert.match(
    await plan(`SELECT id FROM "Chat" WHERE "isPrivate" AND "updatedAt" < (SELECT (engine_now() AT TIME ZONE 'UTC') - interval '24 hours') ORDER BY "updatedAt"`),
    /Chat_private_updatedAt_idx.*\n.*Index Cond/,
  );
  await db.query("RESET enable_seqscan");
});

test("rows from before the runs migration keep their content, and code that does not know the new columns still works", async (t) => {
  const last = migrations.findIndex((m) => m.name.endsWith("_add_runs"));
  assert.ok(last > 0);
  const old = await createTestDb(migrations.slice(0, last));
  t.after(() => old.close());
  const useAsBefore = async (userId: string) => {
    await old.query(`INSERT INTO "User" (id, email) VALUES ($1::text, $1::text), ('luno-ai', 'luno-ai@local') ON CONFLICT DO NOTHING`, [userId]);
    const [chat] = await old.query(`INSERT INTO "Chat" (title, context, "updatedAt", "userId") VALUES ('T', 'User: Hi', now(), $1) RETURNING id`, [userId]);
    await old.query(
      `INSERT INTO "Message" (content, "chatId", "userId", role, attachments) VALUES ('Hi', $1, $2, 'user', '[{"name":"a.txt"}]'), ('Hello', $1, 'luno-ai', 'assistant', NULL)`,
      [chat.id, userId],
    );
    return chat.id;
  };
  const kept = await useAsBefore("ann");
  const messages = `SELECT id, content, "createdAt", "chatId", "userId", role, attachments FROM "Message" ORDER BY id`;
  const before = await old.query(messages);

  await old.exec(migrations[last].sql);

  assert.deepEqual(await old.query(messages), before);
  assert.deepEqual(await old.query(`SELECT title, context, "leafId", pinned, "isPrivate" FROM "Chat"`), [
    { title: "T", context: "User: Hi", leafId: null, pinned: false, isPrivate: false },
  ]);
  const removed = await useAsBefore("bob");
  await old.query(`DELETE FROM "Message" WHERE "chatId" = $1`, [removed]);
  await old.query(`DELETE FROM "Chat" WHERE id = $1`, [removed]);
  assert.deepEqual((await old.query(`SELECT id FROM "Chat"`)).map((c) => c.id), [kept]);
});
