import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { PrismaClient } from "@/generated/prisma";
import { withMigratedDatabase } from "../helpers/testDatabase";

/** Gives `run` a client on a new, migrated database. */
const withClient = (run: (client: PrismaClient, url: URL) => Promise<void>) =>
  withMigratedDatabase(async (url) => {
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

test("an account can be deleted while a question or a run is being saved in it", () =>
  withClient(async (client) => {
    // Keys are checked in the order they were created: the user before the chat, the order a deletion locks them in.
    // In the other order the two can end in a deadlock.
    for (let round = 0; round < 40; round++) {
      const userId = `user-${round}`;
      const { chatId, questionId } = await addChat(client, userId);
      const save =
        round % 2
          ? client.message.create({ data: { chatId, userId, content: "Hi", role: "user" } })
          : client.run.create({ data: { id: userId, chatId, userId, questionId, clientKey: "key", input: {} } });

      const [saved, deleted] = await Promise.allSettled([save, client.user.deleteMany({ where: { id: userId } })]);

      assert.equal(deleted.status, "fulfilled", `round ${round}`);
      if (saved.status === "rejected") assert.equal(saved.reason.code, "P2003", `round ${round}`);
    }
    assert.equal(await client.chat.count(), 0);
  }));

test("the branch on screen can change while a message is being saved in the chat", () =>
  withClient(async (client) => {
    const { chatId, questionId } = await addChat(client, "ann");
    await client.$transaction(async (open) => {
      await open.message.create({ data: { chatId, userId: "ann", content: "More", role: "user" } });

      await client.$transaction([client.$executeRaw`SET LOCAL lock_timeout = '1s'`, client.chat.update({ where: { id: chatId }, data: { leafId: questionId } })]);
    });
  }));
