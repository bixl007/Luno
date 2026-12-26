import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { claim, createRun, finishRun } from "@/lib/engine/store";
import type { Db } from "@/lib/engine/types";
import { accepted, addPerson, send } from "../helpers/engine";
import { withMigratedDatabase } from "../helpers/testDatabase";

// The runs API's own SQL through the app's Prisma client, and the clean-up against a send at the same moment.
test("reading chats and cleaning up on a real Postgres", () =>
  withMigratedDatabase(async (url) => {
    process.env.DATABASE_URL = url.href; // read by the app's client, which is loaded next
    const { default: client } = await import("@/lib/db/prisma");
    const { db } = await import("@/lib/db/sql");
    const { changeChat, findRun, listChats, openChat } = await import("@/lib/runs/chats");
    const { readTimeline } = await import("@/lib/runs/steps");
    const { tidyUp } = await import("@/lib/runs/cleanup");
    const errors: string[] = [];
    console.error = (...args: unknown[]) => void errors.push(args.join(" "));
    const age = (chatId: number) => db.query(`UPDATE "Chat" SET "updatedAt" = engine_now() AT TIME ZONE 'UTC' - interval '25 hours' WHERE id = $1::int`, [chatId]);
    try {
      await addPerson(db, "ann");
      const run = await accepted(db, { runId: randomUUID(), isPrivate: true });
      const [listed] = await listChats("ann", "hI");
      assert.deepEqual([listed.id, listed.title, listed.isPrivate, listed.updatedAt instanceof Date], [run.chatId, "Hi", true, true]);
      assert.ok(await changeChat(run.chatId, "ann", { pinned: true, leafId: run.questionId }));
      assert.equal((await readTimeline(run.id, "ann"))!.status, "queued");
      assert.deepEqual(await findRun(run.id, "ann"), { status: "queued", seq: 0 });
      assert.equal(await findRun(run.id, "bob"), null);
      const { epoch } = (await claim(db, run.id))!;
      const { message } = (await finishRun(db, { runId: run.id, epoch, seq: 0 }, { status: "done", content: "Hello", sources: [], events: [{ type: "text", data: { step: 0, text: "Hello" } }] }))!;
      const opened = (await openChat(run.chatId, "ann"))!;
      assert.equal(opened.activeRun, null);
      assert.equal(Date.parse(opened.messages[1].createdAt), Date.parse(message.createdAt));

      // A chat turns 24 hours old while its next message is being saved: the send holds the chat, the clean-up passes by.
      await age(run.chatId);
      await client.$transaction(async (tx) => {
        const through: Db = { query: (sql, params = []) => tx.$queryRawUnsafe(sql, ...params) };
        await through.query(`UPDATE "Chat" SET "updatedAt" = engine_now() AT TIME ZONE 'UTC' WHERE id = $1::int`, [run.chatId]);
        const next = await createRun(through, send({ runId: randomUUID(), chatId: run.chatId }));
        assert.ok(next.kind === "created");
        await tidyUp(Date.now());
        const held = (await claim(through, next.run.id))!; // ended, so that no later clean-up finds it abandoned
        await finishRun(through, { runId: held.id, epoch: held.epoch, seq: 0 }, { status: "done", content: "Hello", sources: [], events: [] });
      });
      assert.equal((await openChat(run.chatId, "ann"))!.messages.length, 4);

      // Sends and clean-ups at the same moments: a chat is either deleted or used, never both.
      for (let round = 0; round < 40; round++) {
        const { chatId, id } = await accepted(db, { runId: randomUUID(), isPrivate: true, limits: { replies: 1000, research: 1, researchForEveryone: 1, storageBytes: 1000 } });
        const held = (await claim(db, id))!;
        await finishRun(db, { runId: id, epoch: held.epoch, seq: 0 }, { status: "done", content: "Hello", sources: [], events: [] });
        await age(chatId);
        const touch = db.query<{ id: number }>(`UPDATE "Chat" SET "updatedAt" = engine_now() AT TIME ZONE 'UTC' WHERE id = $1::int RETURNING id`, [chatId]);
        const [touched] = await Promise.all([touch, tidyUp(Date.now()), tidyUp(Date.now())]);
        assert.equal((await openChat(chatId, "ann")) !== null, touched.length === 1, `round ${round}`);
      }

      await db.query(`UPDATE "RunEvent" SET "createdAt" = engine_now() - interval '8 days'`);
      await db.query(`UPDATE "Run" SET "endedAt" = engine_now() - interval '8 days' WHERE "endedAt" IS NOT NULL`);
      await db.query(`INSERT INTO "User" (id, email) VALUES ('keys', 'keys@example.com')`);
      await db.query(`INSERT INTO "SendKey" ("userId", "clientKey", "createdAt") VALUES ('keys', 'old', engine_now() - interval '25 hours'), ('keys', 'new', engine_now() - interval '23 hours')`);
      await tidyUp(Date.now());
      assert.deepEqual(await db.query(`SELECT "clientKey" FROM "SendKey" WHERE "userId" = 'keys'`), [{ clientKey: "new" }]);
      assert.deepEqual(await db.query(`SELECT 1 FROM "RunEvent" WHERE type = 'text'`), []);
      assert.deepEqual(errors, []);
    } finally {
      await client.$disconnect();
    }
  }));
