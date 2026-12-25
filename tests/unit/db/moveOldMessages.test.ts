import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { moveOldMessages, type Database } from "@/lib/db/moveOldMessages";
import { claim, finishRun } from "@/lib/engine/store";
import { accepted, addPerson, everything } from "../../helpers/engine";
import { createTestDb } from "../../helpers/pglite";

const MARK = "\n\n---\n**Sources**\n";
const NOTHING = { chats: 0, linked: 0, beside: 0, sources: 0, unread: 0, busy: 0 };

let pg: Awaited<ReturnType<typeof createTestDb>>;
let db: Database;

before(async () => {
  pg = await createTestDb();
  db = {
    query: pg.query,
    transaction: async (run) => {
      await pg.exec("BEGIN");
      try {
        const result = await run(pg);
        await pg.exec("COMMIT");
        return result;
      } catch (error) {
        await pg.exec("ROLLBACK");
        throw error;
      }
    },
  };
});
after(() => pg.close());
beforeEach(async () => {
  await pg.reset();
  await addPerson(pg, "ann");
  await addPerson(pg, "luno-ai");
});

const one = async <T = any>(sql: string, params?: unknown[]) => (await pg.query<T>(sql, params))[0];
const addChat = async (isPrivate = false): Promise<number> =>
  (await one(`INSERT INTO "Chat" ("userId", "updatedAt", context, "isPrivate") VALUES ('ann', (now() AT TIME ZONE 'UTC') - interval '1 hour', 'User: Hi', $1::boolean) RETURNING id`, [isPrivate])).id;
/** Saves a message as the earlier version does. A question starts with "q", anything else is an answer. */
const old = async (chatId: number, content: string): Promise<number> => {
  const asked = content.startsWith("q");
  return (
    await one(`INSERT INTO "Message" ("chatId", "userId", role, content, "createdAt") VALUES ($1::int, $2::text, $3::text, $4::text, '2026-01-01') RETURNING id`, [
      chatId,
      asked ? "ann" : "luno-ai",
      asked ? "user" : "assistant",
      content,
    ])
  ).id;
};
const ask = async (chatId: number) => {
  const { id, questionId } = await accepted(pg, { chatId, content: "new question" });
  return { runId: id, question: questionId };
};
const answer = async (runId: string): Promise<number> => {
  const { epoch, seq } = (await claim(pg, runId))!;
  return (await finishRun(pg, { runId, epoch, seq }, { status: "done", content: `new answer${MARK}- [Kept](https://kept.example)`, sources: [], events: [] }))!.message.id;
};
/** Saves a question and its answer as the engine does. */
const run = async (chatId: number) => {
  const { runId, question } = await ask(chatId);
  return { question, answer: await answer(runId) };
};
const parents = async (chatId: number) =>
  Object.fromEntries((await pg.query<any>(`SELECT id, "parentId" FROM "Message" WHERE "chatId" = $1::int ORDER BY id`, [chatId])).map((m) => [m.id, m.parentId]));
const leafOf = async (chatId: number) => (await one(`SELECT "leafId" FROM "Chat" WHERE id = $1::int`, [chatId])).leafId;
/** The branch on screen, oldest first. */
const branch = async (chatId: number) => {
  const all = await parents(chatId);
  const ids: number[] = [];
  for (let id = await leafOf(chatId); id; id = all[id]) {
    assert.ok(!ids.includes(id), "the messages form a circle");
    ids.unshift(id);
  }
  return ids;
};
const saved = (id: number) => one(`SELECT content, sources FROM "Message" WHERE id = $1::int`, [id]);

test("each message follows the one saved before it, and a second run changes nothing", async () => {
  const [first, other, empty] = [await addChat(), await addChat(), await addChat()];
  // Two questions in a row, a missing answer, two chats written at the same time; every createdAt is the same.
  const a = [await old(first, "q1"), await old(first, "q2")];
  const b = await old(other, "q");
  a.push(await old(first, "answer"), await old(first, "q3"));

  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, chats: 1, linked: 3 });
  assert.deepEqual(await parents(first), { [a[0]]: null, [a[1]]: a[0], [a[2]]: a[1], [a[3]]: a[2] });
  assert.deepEqual(await parents(other), { [b]: null });
  assert.deepEqual(await parents(empty), {});

  const before = await everything(pg);
  assert.deepEqual(await moveOldMessages(db, true), NOTHING);
  assert.deepEqual(await everything(pg), before);
});

test("messages saved between the two moves stay in the conversation when someone writes before the second", async () => {
  const chat = await addChat();
  const ids = [await old(chat, "q1"), await old(chat, "a1")];
  await moveOldMessages(db, true);
  assert.equal(await leafOf(chat), null); // so that the next question follows the newest message, whichever version saved it
  ids.push(await old(chat, "q2"), await old(chat, "a2"));
  const { question, answer } = await run(chat);
  assert.equal((await parents(chat))[question], ids[3]);

  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, chats: 1, linked: 2 });
  assert.deepEqual(await branch(chat), [...ids, question, answer]);
});

test("a message that a new question skipped goes back in front of it", async () => {
  const chat = await addChat();
  const ids = [await old(chat, "q1"), await old(chat, "a1"), await old(chat, "q2"), await old(chat, "a2")];
  const { question, answer } = await run(chat);
  await pg.query(`UPDATE "Message" SET "parentId" = $1::int WHERE id = $2::int`, [ids[1], question]); // it did not see q2 and a2
  const later = await run(chat);

  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, chats: 1, linked: 3 });
  assert.deepEqual(await branch(chat), [...ids, question, answer, later.question, later.answer]);
  assert.deepEqual(await moveOldMessages(db, true), NOTHING);
});

test("branches are not changed for a message that was skipped: it is linked beside them and counted", async () => {
  const chat = await addChat();
  const ids = [await old(chat, "q1"), await old(chat, "a1"), await old(chat, "q2")];
  const [left, right] = [await run(chat), await run(chat)];
  await pg.query(`UPDATE "Message" SET "parentId" = $1::int WHERE id IN ($2::int, $3::int)`, [ids[1], left.question, right.question]);

  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, chats: 1, linked: 2, beside: 1 });
  const now = await parents(chat);
  assert.deepEqual([now[ids[1]], now[ids[2]], now[left.question], now[right.question]], [ids[0], ids[1], ids[1], ids[1]]);
  assert.deepEqual(await branch(chat), [ids[0], ids[1], right.question, right.answer]);
});

test("a run's question that starts a branch of its own keeps having nothing before it", async () => {
  const chat = await addChat();
  const ids = [await old(chat, "q1"), await old(chat, "a1")];
  const { question, answer } = await run(chat);
  await pg.query(`UPDATE "Message" SET "parentId" = NULL WHERE id = $1::int`, [question]);
  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, chats: 1, linked: 1, beside: 1 });
  assert.deepEqual(await parents(chat), { [ids[0]]: null, [ids[1]]: ids[0], [question]: null, [answer]: question });
  assert.deepEqual(await moveOldMessages(db, true), NOTHING);
});

test("damaged data, a circle of messages, does not keep the move from ending", async () => {
  const chat = await addChat();
  await old(chat, "q1");
  const { question, answer } = await run(chat);
  await pg.query(`UPDATE "Message" SET "parentId" = $1::int WHERE id = $2::int`, [answer, question]);
  await old(chat, "q2");
  assert.equal((await moveOldMessages(db, true)).linked, 1);
});

test("an old answer saved while a new question was being answered goes in front of that question", async () => {
  const chat = await addChat();
  const ids = [await old(chat, "q1"), await old(chat, "a1"), await old(chat, "q2")];
  const { runId, question } = await ask(chat);
  ids.push(await old(chat, "the answer to q2"), await old(chat, "q3"));
  const reply = await answer(runId);
  const later = await run(chat);

  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, chats: 1, linked: 4 });
  assert.deepEqual(await branch(chat), [...ids, question, reply, later.question, later.answer]);
  assert.deepEqual(await moveOldMessages(db, true), NOTHING);
});

test("where that question has a branch beside it, the old answer is linked beside them and counted", async () => {
  const chat = await addChat();
  const ids = [await old(chat, "q1"), await old(chat, "a1")];
  const other = await run(chat);
  const { runId, question } = await ask(chat);
  await pg.query(`UPDATE "Message" SET "parentId" = $1::int WHERE id = $2::int`, [ids[1], question]);
  const late = await old(chat, "late answer");
  const reply = await answer(runId);

  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, chats: 1, linked: 2, beside: 1 });
  const now = await parents(chat);
  assert.deepEqual([now[late], now[reply], now[question], now[other.question]], [question, question, ids[1], ids[1]]);
  assert.equal(await leafOf(chat), reply);
});

test("a first message that a new question did not see is counted", async () => {
  const chat = await addChat();
  await old(chat, "q");
  const { question } = await run(chat);
  await pg.query(`UPDATE "Message" SET "parentId" = NULL WHERE id = $1::int`, [question]);
  const before = await everything(pg);
  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, beside: 1 });
  assert.deepEqual(await everything(pg), before);
});

test("after going back and forward again, messages follow the end of the branch on screen", async () => {
  const chat = await addChat();
  const [first, second] = [await run(chat), await run(chat)];
  await pg.query(`UPDATE "Message" SET "parentId" = $1::int WHERE id = $2::int`, [first.question, second.question]);
  await pg.query(`UPDATE "Chat" SET "leafId" = $1::int`, [first.answer]);
  const before = await parents(chat);
  const [q, a] = [await old(chat, "q"), await old(chat, "a")];

  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, chats: 1, linked: 2 });
  assert.deepEqual(await parents(chat), { ...before, [q]: first.answer, [a]: q });
  assert.equal(await leafOf(chat), a);
  assert.deepEqual(await moveOldMessages(db, true), NOTHING);
});

test("a chat with a reply being made is left for the next run", async () => {
  const chat = await addChat();
  const ids = [await old(chat, "q"), await old(chat, `a${MARK}- [T](https://t.example)`)];
  const { runId, question } = await ask(chat);
  const before = await everything(pg);
  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, busy: 1 });
  assert.deepEqual(await everything(pg), before);
  const reply = await answer(runId);
  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, chats: 1, linked: 1, sources: 1 });
  assert.deepEqual(await branch(chat), [...ids, question, reply]);
});

test("the source list the app added becomes sources, and nothing else in the text changes", async () => {
  const chat = await addChat();
  await old(chat, "q");
  const list = "- [Rain (UK) – *today*](https://en.wikipedia.org/wiki/Rain_(disambiguation))\n- [B | c](http://b.example/a?x=(1)&y=[2]#z)";
  const id = await old(chat, `Sunny 😀 \n${MARK}${list}`);
  const quoting = await old(chat, `It looks like this:${MARK}- [Mine](https://mine.example)\n\nDone.${MARK}- [Real](https://real.example)`);
  assert.equal((await moveOldMessages(db, true)).sources, 2);
  assert.deepEqual(await saved(id), {
    content: "Sunny 😀 \n",
    sources: [
      { title: "Rain (UK) – *today*", url: "https://en.wikipedia.org/wiki/Rain_(disambiguation)" },
      { title: "B | c", url: "http://b.example/a?x=(1)&y=[2]#z" },
    ],
  });
  assert.deepEqual(await saved(quoting), { content: `It looks like this:${MARK}- [Mine](https://mine.example)\n\nDone.`, sources: [{ title: "Real", url: "https://real.example" }] });
});

test("a list the app did not add is left as it is and counted", async () => {
  const chat = await addChat();
  const line = "- [T](https://t.example)";
  const texts = [
    `a${MARK}${line}\n\nMore text`, // in the middle
    `a${MARK}${line}\n`, // the app ends with the last address
    `a${MARK}${line}\n* [U](https://u.example)`,
    `a${MARK}- [a [b] c](https://t.example)`, // the app takes brackets out of titles
    `a${MARK}- [T](https://t.example) and more`,
    `a${MARK}- [T](javascript:alert)`,
    `a${MARK}- [](https://t.example)`,
    `a${MARK}`,
    `a${MARK}${Array(7).fill(line).join("\n")}`, // the app adds six at most
    `${MARK}${line}`, // the app adds none to an empty answer
  ];
  const ids = [];
  for (const text of texts) ids.push(await old(chat, text));
  const mine = await old(chat, `q${MARK}${line}`); // a person's own text is not even counted
  const similar = await old(chat, `a\n\n**Sources**\n${line}`);

  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, chats: 1, linked: 11, unread: texts.length });
  for (const [i, id] of ids.entries()) assert.deepEqual(await saved(id), { content: texts[i], sources: null });
  assert.deepEqual(await saved(mine), { content: `q${MARK}${line}`, sources: null });
  assert.equal((await saved(similar)).sources, null);
  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, unread: texts.length });
});

test("a run's answer, the running history, the dates and private chats' time do not change", async () => {
  const chat = await addChat(true);
  const ids = [await old(chat, "q"), await old(chat, `a${MARK}- [T](https://t.example)`)];
  const reply = (await run(chat)).answer;
  const untouched = async () => [
    await saved(reply),
    await one(`SELECT to_jsonb(c) AS chat FROM "Chat" c`),
    await pg.query(`SELECT id, "createdAt"::text, "runId", role, "userId", attachments FROM "Message" ORDER BY id`),
  ];
  const before = await untouched();
  assert.equal((await moveOldMessages(db, true)).sources, 1);
  assert.deepEqual(await untouched(), before);
  assert.equal((await parents(chat))[ids[1]], ids[0]);
});

test("counting gives the same numbers and changes nothing", async () => {
  const chat = await addChat();
  await old(chat, "q");
  await old(chat, `a${MARK}- [T](https://t.example)`);
  await old(chat, `a${MARK}broken`);
  const before = await everything(pg);
  const counted = await moveOldMessages(db, false);
  assert.deepEqual(counted, { ...NOTHING, chats: 1, linked: 2, sources: 1, unread: 1 });
  assert.deepEqual(await everything(pg), before);
  assert.deepEqual(await moveOldMessages(db, true), counted);
});

test("a move that stops half way leaves whole chats, and the next one finishes", async () => {
  const chats = [await addChat(), await addChat()];
  for (const chat of chats) {
    await run(chat);
    await old(chat, "q");
    await old(chat, `a${MARK}- [T](https://t.example)`);
  }
  const before = await parents(chats[1]);
  let writes = 0;
  const failing: Database = {
    ...db,
    // Each of these chats takes two writes, its messages and its leaf. The fourth never arrives.
    transaction: (work) => db.transaction((tx) => work({ query: (sql, params) => (/^\s*UPDATE/.test(sql) && ++writes === 4 ? Promise.reject(new Error("gone")) : tx.query(sql, params)) })),
  };
  await assert.rejects(moveOldMessages(failing, true), /gone/);
  assert.deepEqual(await parents(chats[1]), before);
  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, chats: 1, linked: 2, sources: 1 });
  assert.equal((await branch(chats[1])).length, 4);
});

test("prisma/sources-into-text.sql puts the lists back as they were, and they can be moved again", async () => {
  const chat = await addChat();
  await old(chat, "q");
  await old(chat, `a${MARK}- [Rain (UK)](https://a.example/(1))\n- [B](https://b.example)`);
  await old(chat, "no list");
  const { answer } = await run(chat);
  await pg.query(`UPDATE "Message" SET sources = '[{"title":"T","url":"https://t.example"}]' WHERE id = $1::int`, [answer]);
  const texts = () => pg.query(`SELECT id, content, sources FROM "Message" ORDER BY id`);
  const before = await texts();
  await moveOldMessages(db, true);
  const after = await everything(pg);

  const sql = readFileSync("prisma/sources-into-text.sql", "utf8");
  await pg.exec(sql);
  assert.deepEqual(await texts(), before);
  await pg.exec(sql); // can be repeated
  assert.deepEqual(await texts(), before);
  assert.deepEqual(await moveOldMessages(db, true), { ...NOTHING, chats: 1, sources: 1 });
  assert.deepEqual(await everything(pg), after);
});
