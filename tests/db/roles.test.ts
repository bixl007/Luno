import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PrismaClient } from "@/generated/prisma";
import { localDatabaseUrl, prisma as cli, withMigratedDatabase } from "../helpers/testDatabase";

// Roles belong to the whole server, so the test uses its own name instead of the file's.
const role = `luno_app_${randomUUID().slice(0, 8)}`;
const script = readFileSync("prisma/roles.sql", "utf8").replaceAll("luno_app", role);

test("a role that already exists with more rights is refused, and nothing is granted", async () => {
  const server = localDatabaseUrl();
  const group = `${role}_group`;
  try {
    await withMigratedDatabase(async (url) => {
      const run = (sql: string) => cli(["db", "execute", "--url", url.href, "--stdin"], url, sql);
      const owner = new PrismaClient({ datasourceUrl: url.href });
      try {
        for (const [give, take] of [
          [`GRANT ${group} TO ${role}`, `REVOKE ${group} FROM ${role}`],
          [`ALTER ROLE ${role} CREATEROLE`, `ALTER ROLE ${role} NOCREATEROLE`],
          [`GRANT CREATE ON SCHEMA public TO ${role}`, `REVOKE CREATE ON SCHEMA public FROM ${role}`],
          [`ALTER TABLE "Memory" OWNER TO ${role}`, `ALTER TABLE "Memory" OWNER TO CURRENT_USER`],
        ]) {
          run(`DROP ROLE IF EXISTS ${group}; CREATE ROLE ${group};
            DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${role}') THEN CREATE ROLE ${role}; END IF; END $$; ${give};`);
          assert.throws(() => run(script), /already exists with rights/, give);
          const [{ granted }] = await owner.$queryRawUnsafe<{ granted: boolean }[]>(`SELECT has_table_privilege('${role}', '"Chat"', 'SELECT') AS granted`);
          assert.equal(granted, false, give);
          run(take);
        }
        run(script);
      } finally {
        await owner.$disconnect();
      }
    });
  } finally {
    cli(["db", "execute", "--url", server.href, "--stdin"], server, `DROP ROLE IF EXISTS ${role}; DROP ROLE IF EXISTS ${group}`);
  }
});

test("the app's role reads and writes rows, now and in later tables, and cannot change tables", async () => {
  const server = localDatabaseUrl();
  try {
    await withMigratedDatabase(async (url) => {
      const run = (sql: string) => cli(["db", "execute", "--url", url.href, "--stdin"], url, sql);
      run(script);
      run(`GRANT ALL ON ALL TABLES IN SCHEMA public TO ${role}`);
      run(script); // can be repeated, and takes back what the role should not have
      run(`ALTER ROLE ${role} LOGIN PASSWORD 'test'; CREATE TABLE "Later" (id serial PRIMARY KEY, note text);`);

      const asApp = new URL(url);
      asApp.username = role;
      asApp.password = "test";
      const app = new PrismaClient({ datasourceUrl: asApp.href });
      try {
        const [{ me }] = await app.$queryRaw<{ me: string }[]>`SELECT current_user::text AS me`;
        assert.equal(me, role);

        // Everything the app does with rows: inserts with sequences, locks, updates, engine_now() and deletes that cascade.
        await app.user.create({ data: { id: "ann", email: "ann@example.com" } });
        const chat = await app.chat.create({ data: { userId: "ann", messages: { create: [{ content: "Hi", userId: "ann", role: "user" }] } }, include: { messages: true } });
        await app.run.create({ data: { id: "r", chatId: chat.id, userId: "ann", questionId: chat.messages[0].id, clientKey: "k", input: {}, events: { create: { seq: 1, epoch: 1, type: "text", data: {} } } } });
        await app.memory.create({ data: { userId: "ann", text: "Likes tea" } });
        await app.usage.createMany({ data: [{ day: new Date("2026-03-01"), key: "replies:ann", userId: "ann" }], skipDuplicates: true });
        await app.$queryRaw`SELECT id FROM "Chat" WHERE id = ${chat.id} FOR UPDATE`;
        await app.chat.update({ where: { id: chat.id }, data: { title: "T" } });
        await app.user.delete({ where: { id: "ann" } });
        assert.deepEqual([await app.message.count(), await app.runEvent.count(), await app.memory.count(), await app.usage.count()], [0, 0, 0, 0]);
        await app.$executeRaw`INSERT INTO "Later" (note) VALUES ('x')`;
        assert.deepEqual(await app.$queryRaw`SELECT id, note FROM "Later"`, [{ id: 1, note: "x" }]);

        for (const sql of [
          `CREATE TABLE extra (id int)`,
          `ALTER TABLE "Chat" ADD COLUMN extra int`,
          `DROP TABLE "Later"`,
          `TRUNCATE "Later"`,
          `TRUNCATE "Usage"`,
          `CREATE INDEX extra ON "Chat" (title)`,
          `CREATE OR REPLACE FUNCTION engine_now() RETURNS timestamptz LANGUAGE sql AS 'SELECT now()'`,
          `CREATE ROLE extra`,
          `SELECT * FROM "_prisma_migrations"`,
        ]) {
          await assert.rejects(app.$executeRawUnsafe(sql), /42501/, sql); // insufficient_privilege
        }
      } finally {
        await app.$disconnect();
      }
    });
  } finally {
    cli(["db", "execute", "--url", server.href, "--stdin"], server, `DROP ROLE IF EXISTS ${role}`);
  }
});
