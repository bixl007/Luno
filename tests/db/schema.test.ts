import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { PrismaClient } from "@/generated/prisma";
import { migrations } from "../helpers/pglite";
import { prisma as cli, withMigratedDatabase } from "../helpers/testDatabase";

/** Gives `run` a client on a new, migrated database. */
const withClient = (run: (client: PrismaClient, url: URL) => Promise<void>, parameters: Record<string, string> = {}) =>
  withMigratedDatabase(async (url) => {
    for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
    const client = new PrismaClient({ datasourceUrl: url.href });
    try {
      await run(client, url);
    } finally {
      await client.$disconnect();
    }
  });

/** A chat with a question and Luno's answer, made with the calls the routes make. */
async function addChat(client: PrismaClient, userId: string) {
  await client.user.upsert({ where: { id: "luno-ai" }, update: {}, create: { id: "luno-ai", email: "luno-ai@local", username: "Luno" } });
  await client.user.upsert({ where: { id: userId }, update: {}, create: { id: userId, email: `${userId}@example.com` } });
  const chat = await client.chat.create({
    data: { userId, title: "T", messages: { create: [{ content: "Hi", userId, role: "user", attachments: [{ name: "a.txt", mimeType: "text/plain" }] }] } },
    include: { messages: true },
  });
  const answer = await client.message.create({ data: { chatId: chat.id, userId: "luno-ai", content: "Hello", role: "assistant" } });
  return { chatId: chat.id, questionId: chat.messages[0].id, answerId: answer.id };
}

test("two sends at the same moment make one active run", () =>
  withClient(async (client) => {
    const { chatId, questionId } = await addChat(client, "ann");
    const send = () => client.run.create({ data: { id: randomUUID(), chatId, userId: "ann", questionId, clientKey: randomUUID(), input: {} } });

    const results = await Promise.allSettled(Array.from({ length: 10 }, send));

    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    for (const r of results) if (r.status === "rejected") assert.equal(r.reason.code, "P2002");
  }));

test("a day counted by SQL is the same day through Prisma, whatever the time zone of the connection", () =>
  withClient(
    async (client) => {
      // 22:00 UTC is already the next day in this connection's time zone.
      await client.$executeRawUnsafe(
        `CREATE OR REPLACE FUNCTION engine_now() RETURNS timestamptz LANGUAGE sql AS $$ SELECT timestamptz '2026-03-01 22:00:00Z' $$`,
      );
      const [{ zone }] = await client.$queryRawUnsafe<{ zone: string }[]>(`SELECT current_setting('TimeZone') AS zone`);
      assert.equal(zone, "Asia/Tokyo");

      const day = new Date("2026-03-01");
      for (const count of [1, 2]) {
        const [row] = await client.$queryRawUnsafe<{ day: Date; count: number }[]>(
          `INSERT INTO "Usage" (day, key, count) VALUES ((engine_now() AT TIME ZONE 'UTC')::date, $1::text, 1)
           ON CONFLICT (day, key) DO UPDATE SET count = "Usage".count + 1 RETURNING day, count`,
          "research",
        );
        assert.deepEqual(row, { day, count });
      }
      assert.equal((await client.usage.findUnique({ where: { day_key: { day, key: "research" } } }))?.count, 2);
    },
    { options: "-c TimeZone=Asia/Tokyo" },
  ));

test("file bytes come back from Prisma unchanged", () =>
  withClient(async (client) => {
    const { chatId } = await addChat(client, "ann");
    const data = Uint8Array.from({ length: 1024 * 1024 }, (_, i) => i % 256);

    await client.file.create({ data: { id: "f", userId: "ann", chatId, name: "b.bin", mimeType: "application/octet-stream", size: data.length, data } });

    const saved = await client.file.findUniqueOrThrow({ where: { id: "f" } });
    assert.ok(Buffer.from(saved.data).equals(data));
  }));

test("deleting an account removes the person's rows from every table", () =>
  withClient(async (client, url) => {
    process.env.DATABASE_URL = url.href; // read by the app's own client, which is loaded next
    const { deleteUserData } = await import("@/lib/db/deleteUser");
    const { default: appClient } = await import("@/lib/db/prisma");
    for (const userId of ["ann", "bob"]) {
      const { chatId, questionId, answerId } = await addChat(client, userId);
      const id = `run-${userId}`;
      await client.run.create({
        data: { id, chatId, userId, questionId, clientKey: "key", input: {}, steps: { create: { index: 0, kind: "model", name: "m", epoch: 1 } }, events: { create: { seq: 1, epoch: 1, type: "text", data: {} } } },
      });
      await client.message.update({ where: { id: answerId }, data: { runId: id, parentId: questionId } });
      await client.chat.update({ where: { id: chatId }, data: { leafId: answerId } });
      await client.file.create({ data: { id: `file-${userId}`, userId, chatId, name: "a", mimeType: "text/plain", size: 1, data: new Uint8Array(1) } });
      await client.memory.create({ data: { userId, text: "Likes tea" } });
      await client.usage.create({ data: { day: new Date("2026-03-01"), key: `replies:${userId}`, userId, count: 1 } });
    }
    const counts = async () => [
      await client.user.count(),
      await client.chat.count(),
      await client.message.count(),
      await client.run.count(),
      await client.runStep.count(),
      await client.runEvent.count(),
      await client.file.count(),
      await client.memory.count(),
      await client.usage.count(),
    ];
    assert.deepEqual(await counts(), [3, 2, 4, 2, 2, 2, 2, 2, 2]);

    try {
      await deleteUserData("ann");
      await deleteUserData("ann");
      await assert.rejects(deleteUserData("luno-ai"));
    } finally {
      await appClient.$disconnect();
    }

    assert.deepEqual(await counts(), [2, 1, 2, 1, 1, 1, 1, 1, 1]);
  }));

test("the runs migration upgrades a database that already has chats", () =>
  withClient(async (client, url) => {
    // An older database, built beside the migrated one in its own Postgres schema.
    const old = new URL(url);
    old.searchParams.set("schema", "old");
    const last = migrations.findIndex((m) => m.name.endsWith("_add_runs"));
    cli(["db", "execute", "--url", url.href, "--stdin"], url, `CREATE SCHEMA old`);
    for (const { name, sql } of migrations.slice(0, last)) {
      cli(["db", "execute", "--url", old.href, "--stdin"], old, sql);
      cli(["migrate", "resolve", "--applied", name], old);
    }
    cli(
      ["db", "execute", "--url", old.href, "--stdin"],
      old,
      `INSERT INTO "User" (id, email) VALUES ('ann', 'ann@example.com'), ('luno-ai', 'luno-ai@local');
       INSERT INTO "Chat" (title, context, "updatedAt", "userId") SELECT 'Chat ' || n, 'User: Hi', now(), 'ann' FROM generate_series(1, 500) n;
       INSERT INTO "Message" (content, "chatId", "userId", role) SELECT 'Hi ' || n, 1 + n % 500, CASE n % 2 WHEN 0 THEN 'ann' ELSE 'luno-ai' END, 'user' FROM generate_series(1, 20000) n;`,
    );

    cli(["migrate", "deploy"], old);

    cli(["migrate", "diff", "--from-url", old.href, "--to-schema-datamodel", "prisma/schema.prisma", "--exit-code"], old);
    const upgraded = new PrismaClient({ datasourceUrl: old.href });
    try {
      assert.equal(await upgraded.message.count({ where: { parentId: null, runId: null } }), 20000);
      assert.equal(await upgraded.chat.count({ where: { leafId: null, pinned: false, isPrivate: false, context: "User: Hi" } }), 500);
      await upgraded.chat.delete({ where: { id: 1 } });
      assert.equal(await upgraded.message.count(), 20000 - 40);
    } finally {
      await upgraded.$disconnect();
    }
  }));
