import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { Prisma, PrismaClient } from "@/generated/prisma";
import { moveOldMessages, type Database } from "@/lib/db/moveOldMessages";
import { claim, finishRun } from "@/lib/engine/store";
import type { Db } from "@/lib/engine/types";
import { accepted, addPerson, everything } from "../helpers/engine";
import { withMigratedDatabase } from "../helpers/testDatabase";

// What PGlite cannot show, because it has one connection: moving while others write and delete. Also the script itself.

const LIST = "\n\n---\n**Sources**\n- [Page](https://page.example/a_(b))";
const NOTHING = { chats: 0, linked: 0, beside: 0, sources: 0, unread: 0, busy: 0 };

test("moving old messages on a real Postgres", (t) =>
  withMigratedDatabase(async (url) => {
    const address = url.href;
    url.searchParams.set("connection_limit", "20");
    const client = new PrismaClient({ datasourceUrl: url.href });
    const through = (on: Prisma.TransactionClient): Db => ({ query: (sql, params = []) => on.$queryRawUnsafe(sql, ...params) });
    const db: Database = { ...through(client), transaction: (run) => client.$transaction((tx) => run(through(tx)), { maxWait: 10_000, timeout: 20_000 }) };

    /** Saves a question and an answer the way the earlier version does, with its own Prisma calls. */
    const oldTurn = async (chatId: number, userId = "ann", on: Prisma.TransactionClient = client) => {
      const question = await on.message.create({ data: { chatId, userId, content: "private words", role: "user" } });
      const answer = await on.message.create({ data: { chatId, userId: "luno-ai", content: `more words${LIST}`, role: "assistant" } });
      return [question.id, answer.id];
    };
    const addChat = async (userId = "ann") => (await client.chat.create({ data: { userId, title: "secret title" } })).id;
    const branch = async (chatId: number) => {
      const { leafId, messages } = await client.chat.findUniqueOrThrow({ where: { id: chatId }, include: { messages: true } });
      const ids: number[] = [];
      for (let id = leafId; id; id = messages.find((m) => m.id === id)!.parentId) {
        assert.ok(!ids.includes(id), "the messages form a circle");
        ids.unshift(id);
      }
      return ids;
    };
    const waiting = async (n: number) => {
      for (const until = Date.now() + 5000; ; await new Promise((resolve) => setTimeout(resolve, 5))) {
        const [{ found }] = await db.query<{ found: number }>(`SELECT count(*)::int AS found FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        if (found >= n) return;
        if (Date.now() > until) throw new Error(`only ${found} of ${n} statements wait`);
      }
    };
    const step = (name: string, run: () => Promise<void>) =>
      t.test(name, async () => {
        await client.$executeRawUnsafe('TRUNCATE "User" RESTART IDENTITY CASCADE');
        await addPerson(db, "ann");
        await addPerson(db, "luno-ai");
        await run();
      });

    try {
      await step("the script counts, moves with --yes and prints nothing people wrote and no address", async () => {
        const script = (...args: string[]) => {
          const done = spawnSync("npx", ["--no-install", "tsx", "scripts/move-old-messages.ts", ...args], { env: { ...process.env, DATABASE_URL: address }, encoding: "utf8" });
          return { status: done.status, text: done.stdout + done.stderr };
        };
        const chat = await addChat();
        const ids = [...(await oldTurn(chat)), ...(await oldTurn(chat))];
        const before = await everything(db);

        const counted = script();
        assert.equal(counted.status, 0, counted.text);
        assert.match(counted.text, /Chats to change: 1\nMessages to link to the one before them: 3\n[^]*Source lists to move out of the text: 2\n/);
        assert.equal(script("-yes").status, 1);
        assert.deepEqual(await everything(db), before);

        const moved = script("--yes");
        assert.equal(moved.status, 0, moved.text);
        assert.match(moved.text, /Chats changed: 1\nMessages linked to the one before them: 3\n/);
        const messages = await client.message.findMany({ orderBy: { id: "asc" } });
        assert.deepEqual(messages.map((m) => m.parentId), [null, ...ids.slice(0, 3)]);
        assert.deepEqual([messages[1].content, messages[1].sources], ["more words", [{ title: "Page", url: "https://page.example/a_(b)" }]]);
        const after = await everything(db);
        assert.match(script("--yes").text, /Chats changed: 0\n/);
        assert.deepEqual(await everything(db), after);

        for (const { text } of [counted, moved]) {
          assert.match(text, new RegExp(`^Database host: ${url.hostname}$`, "m"));
          for (const hidden of [address, url.password && `:${url.password}@`, url.pathname.slice(1), "words", "secret", "page.example"]) assert.ok(!text.includes(hidden), hidden);
        }
      });

      await step("a chat is read after the messages that were being saved to it", async () => {
        const chat = await addChat();
        const ids = await oldTurn(chat);
        let move: ReturnType<typeof moveOldMessages>;
        await client.$transaction(async (tx) => {
          ids.push(...(await oldTurn(chat, "ann", tx)));
          move = moveOldMessages(db, true);
          move.catch(() => {}); // reported below
          await waiting(1);
          ids.push(...(await oldTurn(chat, "ann", tx)));
        });
        assert.deepEqual(await move!, { ...NOTHING, chats: 1, linked: 5, sources: 3 });
        assert.deepEqual((await client.message.findMany({ orderBy: { id: "asc" } })).map((m) => m.parentId), [null, ...ids.slice(0, 5)]);
      });

      await step("a message that was being saved while a new question was sent goes back in front of it", async () => {
        const chat = await addChat();
        const ids = await oldTurn(chat);
        let sent: ReturnType<typeof accepted>;
        await client.$transaction(async (tx) => {
          ids.push(...(await oldTurn(chat, "ann", tx)));
          sent = accepted(db, { chatId: chat });
          sent.catch(() => {}); // reported below
          await waiting(1);
        });
        const { id: runId, questionId } = await sent!;
        assert.equal((await client.message.findUniqueOrThrow({ where: { id: questionId } })).parentId, ids[1], "the store no longer skips it");
        assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, busy: 1 });
        const { epoch, seq } = (await claim(db, runId))!;
        const { message } = (await finishRun(db, { runId, epoch, seq }, { status: "done", content: "new", sources: [], events: [] }))!;

        assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, chats: 1, linked: 3, sources: 2 });
        assert.deepEqual(await branch(chat), [...ids, questionId, message.id]);
      });

      await step("a chat whose messages are being deleted is left alone, and the deletion is not refused", async () => {
        const [chat, other] = [await addChat(), await addChat()];
        await oldTurn(chat);
        await oldTurn(other);
        // The earlier version deletes the messages first and then the chat.
        await client.$transaction(async (tx) => {
          await tx.message.deleteMany({ where: { chatId: chat, role: "assistant" } });
          assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, chats: 1, linked: 1, sources: 1, busy: 1 });
          await tx.message.deleteMany({ where: { chatId: chat } });
          await tx.chat.delete({ where: { id: chat } });
        });
        assert.deepEqual((await client.chat.findMany()).map((c) => c.id), [other]);
      });

      await step("people write, delete chats and delete accounts meanwhile, and nobody is refused", async () => {
        const people = Array.from({ length: 8 }, (_, i) => `person-${i}`);
        const chats: { id: number; userId: string }[] = [];
        for (const userId of people) {
          await addPerson(db, userId);
          for (let i = 0; i < 8; i++) {
            const id = await addChat(userId);
            chats.push({ id, userId });
            for (let turn = 0; turn < 3; turn++) await oldTurn(id, userId);
          }
        }
        // Accounts 0 and 1 go, each other person loses one chat, and the other chats are written to.
        const kept = chats.filter(({ userId }, i) => people.indexOf(userId) > 1 && i % 8 !== 0);
        const lost = chats.filter(({ userId }, i) => people.indexOf(userId) > 1 && i % 8 === 0);
        await Promise.all([
          moveOldMessages(db, true),
          moveOldMessages(db, true), // started twice by mistake
          (async () => {
            for (const { id } of lost) await client.chat.delete({ where: { id } });
          })(),
          ...people.slice(0, 2).map((id) => client.user.deleteMany({ where: { id } })),
          ...[0, 1, 2].map(async (n) => {
            for (const { id, userId } of kept.filter((_, i) => i % 3 === n)) await Promise.all([oldTurn(id, userId), client.chat.update({ where: { id }, data: { context: "x" } })]);
          }),
        ]);
        await moveOldMessages(db, true);
        assert.deepEqual(await moveOldMessages(db, true), NOTHING);

        assert.equal(await client.chat.count(), kept.length);
        for (const { id } of kept) {
          const messages = await client.message.findMany({ where: { chatId: id }, orderBy: { id: "asc" } });
          assert.equal(messages.length, 8);
          assert.deepEqual(messages.map((m) => m.parentId), [null, ...messages.slice(0, 7).map((m) => m.id)]);
          assert.ok(messages.every((m) => !m.content.includes("**Sources**") && (m.role === "user" || m.sources)));
        }
      });
    } finally {
      await client.$disconnect();
    }
  }));
