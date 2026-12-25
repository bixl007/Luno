import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PREFERENCES } from "@/lib/preferences";
import { createTestDb } from "../helpers/pglite";
import { mockServerDeps, request } from "../helpers/routes";

// The export is plain SQL, so these tests run it on the real schema instead of the in-memory fake.
const { db: fake, signInAs } = mockServerDeps();
let db: Awaited<ReturnType<typeof createTestDb>>;
let route: typeof import("@/app/api/account/export/route");
let failOn = "";
const queries: string[] = [];

before(async () => {
  db = await createTestDb();
  Object.assign(fake.prisma, {
    $queryRawUnsafe: async (sql: string, ...params: unknown[]) => {
      queries.push(sql);
      if (failOn && sql.includes(failOn)) throw new Error("zebra-7731");
      return db.query(sql, params);
    },
  });
  route = await import("@/app/api/account/export/route");
});
after(() => db.close());
beforeEach(async () => {
  await db.reset();
  failOn = "";
  queries.length = 0;
  signInAs("ann");
});

const download = () => route.GET(request("GET", "/api/account/export"));
const exported = async () => JSON.parse(await (await download()).text());

async function addPerson(id: string) {
  await db.query(`INSERT INTO "User" (id, email, username, preferences) VALUES ($1::text, $1::text || '@example.com', $1::text, '{"nickname":"Nick"}')`, [id]);
  await db.query(`INSERT INTO "Memory" ("userId", text) VALUES ($1::text, $1::text || ' likes tea')`, [id]);
}
/** A chat last used `minutesAgo`, with one message and one file that both hold its title. */
async function addChat(userId: string, title: string, { isPrivate = false, minutesAgo = 0 } = {}) {
  const [{ id }] = await db.query<{ id: number }>(
    `INSERT INTO "Chat" (title, "userId", "isPrivate", "updatedAt") VALUES ($1::text, $2::text, $3::boolean, engine_now() AT TIME ZONE 'UTC' - $4::int * interval '1 minute') RETURNING id`,
    [title, userId, isPrivate, minutesAgo]);
  await db.query(`INSERT INTO "Message" (content, "chatId", "userId", role, "createdAt") VALUES ($1::text, $2::int, $3::text, 'user', '2026-03-01 22:00:00.5')`, [title, id, userId]);
  await db.query(`INSERT INTO "File" (id, "userId", "chatId", name, "mimeType", size, data) VALUES ($1::text, $2::text, $3::int, 'a.txt', 'text/plain', 200, convert_to(rpad($1::text, 200), 'UTF8'))`, [title, userId, id]);
  return id;
}

test("the download needs a session", async () => {
  signInAs(null);

  assert.equal((await download()).status, 401);
  assert.deepEqual(queries, []);
});

test("everything the person has is in one JSON file, and nothing of anyone else", async () => {
  await addPerson("ann");
  await addPerson("bob");
  const id = await addChat("ann", "Trip");
  await addChat("bob", "Secret");
  await db.query(`INSERT INTO "User" (id, email) VALUES ('luno-ai', 'luno-ai@local')`);
  const [{ question }] = await db.query<{ question: number }>(`SELECT id AS question FROM "Message" WHERE "chatId" = $1::int`, [id]);
  await db.query(
    `INSERT INTO "Message" (content, "chatId", "userId", role, "parentId", sources) VALUES ('Go 😀', $1::int, 'luno-ai', 'assistant', $2::int, '[{"title":"A","url":"https://a.com"}]')`,
    [id, question]);

  const res = await download();
  const text = await res.text();
  const data = JSON.parse(text);

  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
  assert.match(res.headers.get("content-disposition")!, /^attachment; filename="luno-data-\d{4}-\d\d-\d\d\.json"$/);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.doesNotMatch(text, /bob|Secret/);
  assert.deepEqual(Object.keys(data), ["exportedAt", "account", "settings", "memories", "chats", "messages", "files"]);
  assert.deepEqual([data.account.email, data.account.username], ["ann@example.com", "ann"]);
  assert.equal(data.settings.nickname, "Nick");
  assert.deepEqual(data.memories.map((m: any) => m.text), ["ann likes tea"]);
  assert.deepEqual(data.chats.map((c: any) => [c.id, c.title, c.isPrivate]), [[id, "Trip", false]]);
  assert.deepEqual(data.messages.map((m: any) => [m.chatId, m.parentId, m.role, m.content]), [[id, null, "user", "Trip"], [id, question, "assistant", "Go 😀"]]);
  assert.equal(data.messages[0].createdAt, "2026-03-01T22:00:00.500Z");
  assert.equal(data.messages[1].sources[0].url, "https://a.com");
  assert.deepEqual([data.files[0].chatId, data.files[0].name, data.files[0].mimeType], [id, "a.txt", "text/plain"]);
  assert.match(data.files[0].data, /^[A-Za-z0-9+/=]+$/);
  assert.equal(Buffer.from(data.files[0].data, "base64").toString(), "Trip".padEnd(200));
});

test("a person with nothing saved gets a complete file with empty lists", async () => {
  const data = await exported();

  assert.equal(data.account, null);
  assert.deepEqual(data.settings, DEFAULT_PREFERENCES);
  assert.deepEqual([data.memories, data.chats, data.messages, data.files], [[], [], [], []]);
});

test("a private chat is in the file for 24 hours after its last message and not after", async () => {
  await addPerson("ann");
  await addChat("ann", "fresh", { isPrivate: true, minutesAgo: 24 * 60 - 1 });
  await addChat("ann", "over", { isPrivate: true, minutesAgo: 24 * 60 });
  await addChat("ann", "old, not private", { minutesAgo: 30_000 });

  const data = await exported();

  const kept = ["fresh", "old, not private"];
  assert.deepEqual(data.chats.map((c: any) => c.title), kept);
  assert.deepEqual(data.messages.map((m: any) => m.content), kept);
  assert.deepEqual(data.files.map((f: any) => Buffer.from(f.data, "base64").toString().trim()), kept);
});

test("a long history is read in parts, and every row comes once", async () => {
  await addPerson("ann");
  const id = await addChat("ann", "a");
  await db.query(`INSERT INTO "Message" (content, "chatId", "userId", role) SELECT n::text, $1::int, 'ann', 'user' FROM generate_series(1, 1200) n`, [id]);
  await db.query(`INSERT INTO "File" (id, "userId", "chatId", name, "mimeType", size, data) SELECT 'f' || n, 'ann', $1::int, 'f', 'text/plain', 1, 'x' FROM generate_series(1, 12) n`, [id]);

  const data = await exported();

  for (const [rows, count] of [[data.messages, 1201], [data.files, 13]]) {
    assert.equal(rows.length, count);
    assert.equal(new Set(rows.map((row: any) => row.id)).size, count);
  }
  assert.ok(queries.filter((sql) => sql.includes('FROM "Message"')).length >= 3);
  assert.ok(queries.filter((sql) => sql.includes('FROM "File"')).length >= 3);
});

test("very long messages are read a few at a time", async () => {
  await addPerson("ann");
  const id = await addChat("ann", "a");
  await db.query(`INSERT INTO "Message" (content, "chatId", "userId", role) SELECT repeat(n::text, 3000000), $1::int, 'ann', 'user' FROM generate_series(1, 5) n`, [id]);
  const res = await download();

  let largest = 0;
  const pieces: Uint8Array[] = [];
  for await (const piece of res.body as any) {
    largest = Math.max(largest, piece.length);
    pieces.push(piece);
  }

  assert.deepEqual(JSON.parse(Buffer.concat(pieces).toString()).messages.map((m: any) => m.content.length), [1, ...Array(5).fill(3_000_000)]);
  assert.ok(largest < 7_000_000, `${largest} bytes at once`);
});

test("a database failure half way breaks the download off instead of ending it as if it were complete", async (t) => {
  await addPerson("ann");
  await addChat("ann", "a");
  failOn = 'FROM "File"';
  const logged = t.mock.method(console, "error", () => {});

  const res = await download();
  await assert.rejects(res.text(), (error: Error) => !error.message.includes("zebra"));
  assert.deepEqual(logged.mock.calls.map((call) => call.arguments), [["Exporting account data failed:", "Error"]]);
});
