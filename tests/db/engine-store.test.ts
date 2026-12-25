import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma, PrismaClient } from "@/generated/prisma";
import { append, claim, createRun, findAbandoned, finishRun, finishStep, finishWaiting, loadRun, loadSteps, readEvents, release, requestStop, startStep, startWaiting } from "@/lib/engine/store";
import type { Db } from "@/lib/engine/types";
import { accepted, addPerson, everything, LIMITS, mark, send, text, working } from "../helpers/engine";
import { withMigratedDatabase } from "../helpers/testDatabase";

// What PGlite cannot show, because it has one connection: statements that wait for each other. Also every statement
// through Prisma, which types parameters differently.

const count = <T>(items: T[], is: (item: T) => boolean) => items.filter(is).length;
const times = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));

test("runs on a real Postgres", (t) =>
  withMigratedDatabase(async (url) => {
    url.searchParams.set("connection_limit", "24");
    const client = new PrismaClient({ datasourceUrl: url.href });
    const through = (on: Prisma.TransactionClient): Db => ({ query: (sql, params = []) => on.$queryRawUnsafe(sql, ...params) });
    const db = through(client);
    const one = async <T = any>(sql: string, params?: unknown[]) => (await db.query<T>(sql, params))[0];

    /** Runs `first` in a transaction, starts `rest`, and when `waiting` of them wait for its locks runs `last` and commits. */
    const overtake = <T>(first: (db: Db) => Promise<unknown>, waiting: number, rest: () => Promise<T>, last?: (db: Db) => Promise<unknown>): Promise<T> => {
      let result: Promise<T>;
      return client
        .$transaction(
          async (tx) => {
            await first(through(tx));
            result = rest();
            result.catch(() => {}); // reported below
            for (const until = Date.now() + 5000; ; ) {
              const { n } = await one(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
              if (n >= waiting) break;
              if (Date.now() > until) throw new Error(`only ${n} of ${waiting} statements wait`);
              await new Promise((resolve) => setTimeout(resolve, 5));
            }
            await last?.(through(tx));
          },
          { timeout: 10_000 },
        )
        .then(() => result);
    };
    const expire = (runId: string) => db.query(`UPDATE "Run" SET "leaseUntil" = engine_now() - interval '1 second' WHERE id = $1`, [runId]);
    const step = async (name: string, run: () => Promise<void>) =>
      t.test(name, async () => {
        await client.$executeRawUnsafe('TRUNCATE "User" RESTART IDENTITY CASCADE');
        await addPerson(db, "ann");
        await run();
      });

    try {
      await step("a whole run works through Prisma", async () => {
        const bytes = Buffer.from(times(256, (i) => i));
        const sent = send({ mode: "research", model: "m", files: [{ id: "f", name: "a.png", mimeType: "image/png", data: bytes.toString("base64") }] });
        const created = await createRun(db, sent);
        assert.ok(created.kind === "created");
        assert.equal(created.remaining, 19);
        assert.deepEqual(created.run.input, { model: "m", mode: "research", fileIds: ["f"], preferences: null, isPrivate: false });
        assert.ok(Buffer.from((await one(`SELECT data FROM "File"`)).data).equals(bytes));
        assert.equal((await createRun(db, sent)).kind, "existing");

        const { id } = created.run;
        const run = (await claim(db, id))!;
        const at = { runId: id, epoch: run.epoch, seq: 0 };
        await startStep(db, at, { index: 0, kind: "model", name: "answer", input: null }, [mark(0, "started")]);
        await append(db, { ...at, seq: 1 }, [text(0, "Hel")]);
        const output = { text: "Hello", toolCalls: [], model: "m" };
        assert.deepEqual(await finishStep(db, { ...at, seq: 2 }, { index: 0, output }, [text(0, "lo"), mark(0, "finished")]), { seq: 4, stopRequested: false });
        assert.deepEqual(await loadSteps(db, id), [{ index: 0, kind: "model", name: "answer", input: null, output }]);
        assert.deepEqual(await requestStop(db, id, "ann"), { claimable: false });

        assert.equal(await release(db, at), true);
        await expire(id);
        assert.equal(await findAbandoned(db), id);
        assert.equal((await claim(db, id))!.epoch, 2);
        const { message } = (await finishRun(db, { ...at, epoch: 2, seq: 4 }, { status: "stopped", content: "Hello", sources: [], events: [] }))!;
        const log = (await readEvents(db, id, 3))!;
        assert.deepEqual(log.events, [
          { seq: 4, ...mark(0, "finished") },
          { seq: 5, type: "end", data: { status: "stopped", message } },
        ]);
        assert.equal((await loadRun(db, id))!.seq, 5);
        assert.equal((await client.message.findUniqueOrThrow({ where: { runId: id } })).createdAt.getTime(), Date.parse(message.createdAt));
      });

      await step("another answer, a fork, a memory and code run by the page work through Prisma", async () => {
        const { run, at } = await working(db, { files: [{ id: "f", name: "a.txt", mimeType: "text/plain", data: "YQ==" }] });
        const output = { text: "Hel", toolCalls: [], model: "m" };
        await startStep(db, at, { index: 0, kind: "model", name: "answer", input: null }, [mark(0, "started")]);
        await finishStep(db, { ...at, seq: 1 }, { index: 0, output }, [mark(0, "finished")]);
        await finishRun(db, { ...at, seq: 2 }, { status: "done", content: "Hel", sources: [], events: [] });

        const steps = await loadSteps(db, run.id);
        const fork = await accepted(db, { chatId: run.chatId, questionId: run.questionId, fileIds: ["f"], steps, forkOf: run.id, forkStep: 0 });
        assert.deepEqual([fork.questionId, fork.input.fileIds, fork.seq], [run.questionId, ["f"], 3]);
        await claim(db, fork.id);
        const here = { runId: fork.id, epoch: 1, seq: 3 };
        await startStep(db, here, { index: 1, kind: "tool", name: "remember", input: {} }, [mark(1, "started")]);
        await finishStep(db, { ...here, seq: 4 }, { index: 1, output: { result: 1, memory: "Likes tea" } }, [mark(1, "finished")]);
        assert.deepEqual(await db.query(`SELECT "userId", text FROM "Memory"`), [{ userId: "ann", text: "Likes tea" }]);

        await startWaiting(db, { ...here, seq: 5 }, { index: 2, kind: "tool", name: "run_python", input: {} }, [mark(2, "started")]);
        const answers = await Promise.all(times(5, () => finishWaiting(db, { runId: fork.id, userId: "ann", index: 2, output: { result: 1 } })));
        assert.equal(count(answers, Boolean), 1);
        assert.deepEqual([(await loadRun(db, fork.id))!.status, (await loadRun(db, fork.id))!.seq], ["queued", 7]);
        await db.query(`UPDATE "Run" SET status = 'done'`);
        assert.equal((await createRun(db, send({ chatId: run.chatId, parentId: null }))).kind, "created");
      });

      await step("ten workers claim one run and one gets it", async () => {
        const { id } = await accepted(db);
        const race = () => overtake((tx) => tx.query(`UPDATE "Run" SET "leaseUntil" = "leaseUntil" WHERE id = $1`, [id]), 10, () => Promise.all(times(10, () => claim(db, id))));
        assert.equal(count(await race(), Boolean), 1);
        await expire(id);
        assert.equal(count(await race(), Boolean), 1);
        const run = (await loadRun(db, id))!;
        assert.deepEqual([run.epoch, run.takeovers], [2, 1]);
      });

      await step("one send that arrives ten times is saved once", async () => {
        const results = await overtake(
          (tx) => tx.query(`UPDATE "User" SET "createdAt" = "createdAt" WHERE id = 'ann'`),
          10,
          () => {
            const once = send();
            return Promise.all(times(10, (i) => createRun(db, { ...once, runId: `r${i}` })));
          },
        );
        assert.equal(count(results, (r) => r.kind === "created"), 1);
        assert.equal(count(results, (r) => r.kind === "existing"), 9);
        assert.equal(new Set(results.map((r) => "run" in r && r.run.id)).size, 1);
        const saved = await everything(db);
        assert.deepEqual([saved.Chat.length, saved.Message.length, saved.Run.length, (saved.Usage[0] as any).count], [1, 1, 1, 1]);
      });

      await step("a send whose connection dropped and that lands after its retry and after the chat was deleted saves nothing", async () => {
        const sent = send();
        let retried: string | undefined;
        const late = await overtake(
          (tx) => tx.query(`LOCK TABLE "Chat" IN ACCESS EXCLUSIVE MODE`),
          1,
          () => createRun(db, sent),
          async (tx) => {
            retried = (await createRun(tx, { ...sent, runId: "retry" })).kind;
            await tx.query(`DELETE FROM "Chat"`);
          },
        );
        assert.deepEqual([retried, late], ["created", { kind: "notFound" }]);
        const left = await everything(db);
        assert.deepEqual([left.Chat, left.Message, left.Run, (left.Usage[0] as any).count], [[], [], [], 1]);
      });

      await step("ten different sends in one chat make one question and one run", async () => {
        const { run, at } = await working(db);
        await finishRun(db, at, { status: "done", content: "Hello", sources: [], events: [] });
        const results = await Promise.all(times(10, () => createRun(db, send({ chatId: run.chatId }))));
        const [won] = results.filter((r) => r.kind === "created");
        assert.ok(won && won.kind === "created");
        assert.equal(count(results, (r) => r.kind === "busy" && r.runId === won.run.id), 9);
        assert.deepEqual(await one(`SELECT (SELECT count(*)::int FROM "Message" WHERE role = 'user') AS questions, (SELECT count FROM "Usage") AS counted`), { questions: 2, counted: 2 });
      });

      await step("sends at the same moment cannot pass a person's limits", async () => {
        const limits = { ...LIMITS, replies: 3 };
        const results = await Promise.all(times(10, () => createRun(db, send({ limits }))));
        assert.equal(count(results, (r) => r.kind === "created"), 3);
        assert.equal(count(results, (r) => r.kind === "limit"), 7);
        assert.equal((await one(`SELECT count FROM "Usage"`)).count, 3);

        await addPerson(db, "bob");
        const file = (i: number) => ({ id: `f${i}`, name: "a", mimeType: "text/plain", data: Buffer.alloc(400).toString("base64") });
        const uploads = await Promise.all(times(6, (i) => createRun(db, send({ userId: "bob", files: [file(i)] }))));
        assert.equal(count(uploads, (r) => r.kind === "created"), 2);
        assert.equal(count(uploads, (r) => r.kind === "storage"), 4);
      });

      await step("different people at the same moment cannot pass a limit they share", async () => {
        await Promise.all(times(8, (i) => addPerson(db, `p${i}`)));
        const limits = { ...LIMITS, researchForEveryone: 3 };
        // The row does not exist yet for the first race, and exists with one place left for the second.
        const race = (from: number, of: number) => Promise.all(times(of, (i) => createRun(db, send({ userId: `p${from + i}`, mode: "research", limits }))));
        assert.equal(count(await race(0, 2), (r) => r.kind === "created"), 2);
        const results = await overtake((tx) => tx.query(`SELECT 1 FROM "Usage" WHERE key = 'research' FOR UPDATE`), 6, () => race(2, 6));
        assert.equal(count(results, (r) => r.kind === "created"), 1);
        assert.equal(count(results, (r) => r.kind === "limit" && r.which === "researchForEveryone"), 5);
        assert.deepEqual(await one(`SELECT (SELECT count FROM "Usage" WHERE key = 'research') AS shared, (SELECT sum(count)::int FROM "Usage" WHERE key LIKE 'replies:%') AS replies, (SELECT count(*)::int FROM "Run") AS runs`), {
          shared: 3,
          replies: 3,
          runs: 3,
        });
      });

      await step("a send that waited for a settings change is saved with the new settings", async () => {
        const result = await overtake((tx) => tx.query(`UPDATE "User" SET preferences = '{"nickname":"New"}' WHERE id = 'ann'`), 1, () => createRun(db, send()));
        assert.ok(result.kind === "created");
        assert.deepEqual(result.run.input.preferences, { nickname: "New" });
      });

      await step("a write that waited for a takeover is refused", async () => {
        const { run, at } = await working(db);
        await startStep(db, at, { index: 0, kind: "model", name: "answer", input: null }, [mark(0, "started")]);
        const old = { ...at, seq: 1 };
        const late = [
          () => append(db, old, [text(0, "late")]),
          () => startStep(db, old, { index: 1, kind: "tool", name: "t", input: {} }, [mark(0, "started")]),
          () => finishStep(db, old, { index: 0, output: { text: "late", toolCalls: [], model: "m" } }, [mark(0, "finished")]),
          () => finishRun(db, old, { status: "done", content: "late", sources: [], events: [] }),
        ];
        await expire(run.id);
        const results = await overtake((tx) => claim(tx, run.id), late.length, () => Promise.all(late.map((write) => write())));
        assert.deepEqual(results, [null, null, null, null]);
        assert.equal(await release(db, old), false);
        assert.deepEqual([(await readEvents(db, run.id, 1))!.events, (await loadSteps(db, run.id)).map((s) => s.output)], [[], [null]]);
        assert.deepEqual([(await loadRun(db, run.id))!.epoch, (await loadRun(db, run.id))!.status], [2, "running"]);
      });

      await step("a batch sent again while the first try is still running is saved once", async () => {
        const { at } = await working(db);
        const again = await overtake((tx) => append(tx, at, [text(0, "once")]), 1, () => append(db, at, [text(0, "once")]));
        assert.equal(again, null);
        const log = (await readEvents(db, at.runId, 0))!;
        assert.deepEqual(log.events, [{ seq: 1, ...text(0, "once") }]);
      });

      await step("finishing keeps a change to the chat that it waited for", async () => {
        const { run, at } = await working(db);
        const other = await one(`INSERT INTO "Message" (content, "chatId", "userId", role) VALUES ('Other', $1, 'ann', 'user') RETURNING id`, [run.chatId]);
        await overtake(
          (tx) => tx.query(`UPDATE "Chat" SET title = 'Renamed', context = 'Before', "leafId" = $2 WHERE id = $1`, [run.chatId, other.id]),
          1,
          () => finishRun(db, at, { status: "done", content: "Hello", sources: [], events: [] }),
        );
        assert.deepEqual(await one(`SELECT title, context, "leafId" FROM "Chat"`), { title: "Renamed", context: "Before\nUser: Hi\nAI: Hello", leafId: other.id });
      });

      await step("a send follows the branch the chat moved to while it waited", async () => {
        const { run, at } = await working(db);
        const { message } = (await finishRun(db, at, { status: "done", content: "Hello", sources: [], events: [] }))!;
        const sent = await overtake((tx) => tx.query(`UPDATE "Chat" SET "leafId" = $2 WHERE id = $1`, [run.chatId, run.questionId]), 1, () => createRun(db, send({ chatId: run.chatId })));
        assert.ok(sent.kind === "created");
        assert.notEqual(message.id, run.questionId);
        assert.equal((await one(`SELECT "parentId" FROM "Message" WHERE id = $1`, [sent.run.questionId])).parentId, run.questionId);
      });

      await step("work that waited for the chat to be deleted stops quietly, and nothing comes back", async () => {
        const { run, at } = await working(db);
        await expire(run.id); // so that claiming waits too
        const waiting = [
          () => append(db, at, [text(0, "x")]),
          () => finishRun(db, at, { status: "done", content: "x", sources: [], events: [] }),
          () => startStep(db, at, { index: 0, kind: "model", name: "answer", input: null }, [mark(0, "started")]),
          () => claim(db, run.id),
        ];
        assert.deepEqual(await overtake((tx) => tx.query(`DELETE FROM "Chat" WHERE id = $1`, [run.chatId]), 4, () => Promise.all(waiting.map((write) => write()))), [null, null, null, null]);

        const next = await working(db);
        await finishRun(db, next.at, { status: "done", content: "x", sources: [], events: [] });
        const refused = await overtake((tx) => tx.query(`DELETE FROM "Chat" WHERE id = $1`, [next.run.chatId]), 1, () => createRun(db, send({ chatId: next.run.chatId })));
        assert.deepEqual(refused, { kind: "notFound" });
        const left = await everything(db);
        assert.deepEqual([left.Chat, left.Message, left.Run, left.RunStep, left.RunEvent], [[], [], [], [], []]);
      });

      await step("work that waited for the account to be deleted stops quietly, and the account does not come back", async () => {
        const { at } = await working(db);
        const results = await overtake(
          (tx) => tx.query(`DELETE FROM "User" WHERE id = 'ann'`),
          3,
          () => Promise.all([createRun(db, send()), append(db, at, [text(0, "x")]), finishRun(db, at, { status: "done", content: "x", sources: [], events: [] })]),
        );
        assert.deepEqual(results, [{ kind: "noUser" }, null, null]);
        const left = await everything(db);
        assert.deepEqual(left.User.map((u: any) => u.id), ["luno-ai"]);
        assert.deepEqual([left.Chat, left.Message, left.Run, left.RunEvent, left.Usage], [[], [], [], [], []]);
      });

      await step("statements lock rows in the order deletes do, so neither waits for the other", async () => {
        // A delete locks the row it names and only then the rows below it. Whoever holds a lower one already is stuck with it.
        const { run, at } = await working(db);
        const finished = await overtake(
          (tx) => tx.query(`SELECT 1 FROM "Chat" WHERE id = $1 FOR UPDATE`, [run.chatId]),
          1,
          () => finishRun(db, at, { status: "done", content: "x", sources: [], events: [] }),
          (tx) => tx.query(`DELETE FROM "Chat" WHERE id = $1`, [run.chatId]),
        );
        assert.equal(finished, null);

        const next = await working(db);
        await finishRun(db, next.at, { status: "done", content: "x", sources: [], events: [] });
        const sent = await overtake(
          (tx) => tx.query(`SELECT 1 FROM "User" WHERE id = 'ann' FOR UPDATE`),
          1,
          () => createRun(db, send({ chatId: next.run.chatId })),
          (tx) => tx.query(`DELETE FROM "User" WHERE id = 'ann'`),
        );
        assert.deepEqual(sent, { kind: "noUser" });
      });

      await step("a statement that waits for a row holds no lock on the rows below it", async () => {
        const free = (table: "Chat" | "Run", id: unknown) => db.query(`SELECT 1 AS free FROM "${table}" WHERE id = $1 FOR UPDATE SKIP LOCKED`, [id]);
        const { run, at } = await working(db);
        let unlocked: unknown[] = [];
        const finished = await overtake(
          (tx) => tx.query(`SELECT 1 FROM "Chat" WHERE id = $1 FOR UPDATE`, [run.chatId]),
          1,
          () => finishRun(db, at, { status: "done", content: "x", sources: [], events: [] }),
          async () => (unlocked = await free("Run", run.id)),
        );
        assert.deepEqual([unlocked.length, finished?.seq], [1, 1]);

        const sent = await overtake(
          (tx) => tx.query(`SELECT 1 FROM "User" WHERE id = 'ann' FOR UPDATE`),
          1,
          () => createRun(db, send({ chatId: run.chatId })),
          async () => (unlocked = await free("Chat", run.chatId)),
        );
        assert.deepEqual([unlocked.length, sent.kind], [1, "created"]);
      });

      await step("deleting while a run is written, finished and sent to never deadlocks", async () => {
        for (let i = 0; i < 40; i++) {
          const { run, at } = await working(db, { limits: { ...LIMITS, replies: 1000 } });
          const whole = i % 2 === 0;
          const wait = () => new Promise((resolve) => setTimeout(resolve, Math.random() * 3));
          const results = await Promise.allSettled([
            append(db, at, [text(0, "x")]),
            wait().then(() => finishRun(db, at, { status: "done", content: "", sources: [], events: [] })),
            wait().then(() => createRun(db, send({ chatId: run.chatId, limits: { ...LIMITS, replies: 1000 } }))),
            wait().then(() => db.query(whole ? `DELETE FROM "User" WHERE id = 'ann'` : `DELETE FROM "Chat" WHERE id = ${run.chatId}`)),
          ]);
          assert.deepEqual(results.flatMap((r) => (r.status === "rejected" ? [String(r.reason)] : [])), []);
          await db.query(`DELETE FROM "User" WHERE id = 'ann'`);
          await addPerson(db, "ann");
        }
      });
    } finally {
      await client.$disconnect();
    }
  }));
