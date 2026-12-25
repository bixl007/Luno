import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { PrismaClient } from "@/generated/prisma";
import { execute } from "@/lib/engine/execute";
import { followRun } from "@/lib/engine/reader";
import { loadRun } from "@/lib/engine/store";
import { textOf } from "@/lib/engine/transcript";
import type { Clock, Db, Model, RunEvent } from "@/lib/engine/types";
import { accepted, addPerson, everything } from "../helpers/engine";
import { withMigratedDatabase } from "../helpers/testDatabase";
import { depsWith } from "../helpers/world";

// The whole engine in real time on a real Postgres through Prisma: workers that meet each other, lost connections,
// a deadlock and deletions. Crashes at every single call are in tests/unit/engine/crash.test.ts.

const clock: Clock = { now: () => performance.now(), sleep: (ms, signal) => delay(ms, undefined, { signal }).catch(() => {}) };
const ANSWER = Array.from({ length: 40 }, (_, i) => `Fact ${i} is about thing ${i * 7} 🎉.`).join(" ");

/** Writes the answer over about `ms`, from where it stopped. */
function writes(ms = 600) {
  const calls: string[] = [];
  const model: Model = {
    stream: async ({ soFar, signal }, onText) => {
      calls.push(soFar);
      assert.ok(ANSWER.startsWith(soFar));
      const rest = ANSWER.slice(soFar.length);
      for (let i = 0; i < 20; i++) {
        await clock.sleep(ms / 20, signal);
        signal.throwIfAborted();
        onText(rest.slice(Math.floor((i * rest.length) / 20), Math.floor(((i + 1) * rest.length) / 20)));
      }
      return { text: rest, toolCalls: [], model: "m" };
    },
  };
  return { model, calls };
}

test("the engine on a real Postgres", (t) =>
  withMigratedDatabase(async (url) => {
    url.searchParams.set("connection_limit", "12");
    const client = new PrismaClient({ datasourceUrl: url.href });
    process.env.DATABASE_URL = url.href; // read by the app's client, which this loads
    const { queriesOf } = await import("@/lib/db/sql");
    const db = queriesOf(client);
    const start = (runId: string, model: Model, on = db) => execute(runId, depsWith({ db: on, clock }, { model }), { startedAt: clock.now() });

    /** The run ended once with the whole answer, and the log says the same. */
    const complete = async (runId: string) => {
      const run = (await loadRun(db, runId))!;
      const events = await db.query<RunEvent & { epoch: number }>(`SELECT seq, epoch, type, data FROM "RunEvent" WHERE "runId" = $1 ORDER BY seq`, [runId]);
      const messages = await db.query<{ content: string }>(`SELECT content FROM "Message" WHERE "runId" = $1`, [runId]);
      assert.deepEqual([run.status, messages.map((m) => m.content), textOf(events)], ["done", [ANSWER], ANSWER]);
      assert.deepEqual(events.map((e) => e.seq), Array.from({ length: run.seq }, (_, i) => i + 1));
      assert.deepEqual(events.filter((e) => e.type === "end").map((e) => e.seq), [run.seq]);
      assert.ok(events.every((e, i) => i === 0 || e.epoch >= events[i - 1].epoch));
      return { run, events };
    };
    const step = (name: string, run: () => Promise<void>) =>
      t.test(name, async () => {
        await client.$executeRawUnsafe('TRUNCATE "User" RESTART IDENTITY CASCADE');
        await addPerson(db, "ann");
        await run();
      });

    try {
      await step("of five workers that start at once one writes the answer, and a page follows it", async () => {
        const { id } = await accepted(db);
        const { model, calls } = writes();
        const seen: RunEvent[] = [];
        const page = (async () => {
          for await (const event of followRun(id, 0, { db, clock }, { signal: new AbortController().signal, onClaimable() {} })) seen.push(event);
        })();
        await Promise.all([page, ...Array.from({ length: 5 }, () => start(id, model))]);
        const { events, run } = await complete(id);
        assert.deepEqual([calls.length, run.epoch], [1, 1]);
        assert.deepEqual(seen, events.map(({ seq, type, data }) => ({ seq, type, data })));
      });

      await step("a worker that lost its lease to another one stops, and the answer goes on from its text", async () => {
        const { id } = await accepted(db);
        const [slow, quick] = [writes(3000), writes(300)];
        const first = start(id, slow.model);
        await delay(1200);
        await db.query(`UPDATE "Run" SET "leaseUntil" = engine_now() - interval '1 second' WHERE id = $1`, [id]);
        await Promise.all([first, start(id, quick.model)]);
        const { run } = await complete(id);
        // Both may have renewed or taken it first; either way there is one writer at a time and one answer.
        assert.ok(run.epoch === run.takeovers + 1);
        if (run.epoch === 2) assert.ok(quick.calls[0].length > 0);
      });

      await step("connections that the server closes lose nothing", async () => {
        const { id } = await accepted(db);
        const { model } = writes(1500);
        const from = clock.now();
        const work = start(id, model);
        const admin = new PrismaClient({ datasourceUrl: url.href });
        try {
          for (let i = 0; i < 4; i++) {
            await delay(300);
            await admin.$queryRawUnsafe(`SELECT count(pg_terminate_backend(pid))::int FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`);
          }
        } finally {
          await admin.$disconnect();
        }
        await work;
        assert.equal((await complete(id)).run.epoch, 1);
        assert.ok(clock.now() - from < 6000, "nobody has to wait for it");
      });

      await step("a write that goes on in the database after its connection was given up is saved once", async () => {
        const { id } = await accepted(db);
        const given: Promise<unknown>[] = [];
        const impatient: Db = {
          query: (sql, params) => {
            const query = db.query<any>(sql, params);
            given.push(query);
            return Promise.race([query, delay(100).then(() => Promise.reject(new Error("timed out")))]);
          },
        };
        const { model } = writes();
        const work = start(id, model, impatient);
        await delay(250);
        await client.$transaction(async (tx) => {
          await tx.$queryRawUnsafe(`SELECT 1 FROM "Run" WHERE id = $1 FOR UPDATE`, id);
          await delay(700);
        });
        await work;
        await Promise.allSettled(given);
        assert.equal((await complete(id)).run.epoch, 1);
      });

      await step("a write that Postgres cancels because of a deadlock is sent again", async () => {
        const { id, chatId, questionId } = await accepted(db);
        const codes: string[] = [];
        const watched: Db = {
          query: (sql, params) =>
            db.query<any>(sql, params).catch((error) => {
              codes.push(error.meta?.code);
              throw error;
            }),
        };
        const { model } = writes(200);
        await client.$transaction(
          async (tx) => {
            // As a delete that begins with the messages: it holds the question and then wants the chat.
            await tx.$queryRawUnsafe(`SELECT 1 FROM "Message" WHERE id = $1 FOR UPDATE`, questionId);
            const work = start(id, model, watched);
            await delay(700); // the worker is ending the run: it holds the chat and waits for the question
            await tx.$queryRawUnsafe(`SELECT 1 FROM "Chat" WHERE id = $1 FOR UPDATE`, chatId);
            void work;
          },
          { timeout: 10_000 },
        );
        while ((await loadRun(db, id))!.status === "running") await delay(50);
        assert.deepEqual(codes, ["40P01"]);
        await complete(id);
      });

      await step("a chat or an account that is deleted while its reply is written does not come back", async () => {
        const deletes = [
          [`DELETE FROM "Chat"`],
          [`DELETE FROM "User" WHERE id = 'ann'`],
          [`DELETE FROM "Message"`, `DELETE FROM "Chat"`], // as earlier versions of the app did
        ];
        for (let i = 0; i < 18; i++) {
          const { id } = await accepted(db);
          const { model } = writes(100);
          const work = start(id, model);
          await delay(60 + i * 5);
          for (const sql of deletes[i % 3]) {
            // The delete can be the one that a deadlock cancels; the person would press the button again.
            await db.query(sql).catch(() => delay(20).then(() => db.query(sql)));
          }
          await work;
          const { Chat, Message, Run, RunStep, RunEvent } = await everything(db);
          assert.deepEqual([Chat, Message, Run, RunStep, RunEvent], [[], [], [], [], []], `round ${i}`);
          await client.$executeRawUnsafe('TRUNCATE "User" RESTART IDENTITY CASCADE');
          await addPerson(db, "ann");
        }
      });
    } finally {
      await client.$disconnect();
    }
  }));
