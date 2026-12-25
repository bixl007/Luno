import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { loadHistory } from "@/lib/ai/history";
import { createTestDb } from "../../helpers/pglite";
import { addChat, addMessages, runFor, type Said } from "../../helpers/runs";

let db: Awaited<ReturnType<typeof createTestDb>>;
let chat: number;
before(async () => { db = await createTestDb(); });
beforeEach(async () => { await db.reset(); chat = await addChat(db, "ann"); });
after(() => db.close());

const file = (id: string, size = 10, mimeType = "text/plain") => ({ id, name: `${id}.txt`, mimeType, data: Buffer.alloc(size, id) });
const answer = (text: string): Said => ({ role: "assistant", text });

/** The history of a question that follows `said`. */
async function historyOf(said: Said[], question: Said = { text: "And now?" }) {
  const ids = await addMessages(db, "ann", chat, [...said, question]);
  return loadHistory(db, runFor("ann", chat, ids.at(-1)!, { fileIds: (question.files ?? []).map((f) => f.id) }));
}
const lines = (turns: Awaited<ReturnType<typeof loadHistory>>) => turns.map((t) => `${t.role}: ${t.text}`);
const names = (turns: Awaited<ReturnType<typeof loadHistory>>) => turns.map((t) => t.files.map((f) => f.name));

test("messages become separate turns, oldest first, ending with the question", async () => {
  assert.deepEqual(lines(await historyOf([{ text: "Hi" }, answer("Hello")])), ["user: Hi", "assistant: Hello", "user: And now?"]);
});

test("only the branch the question is on is read", async () => {
  const [first] = await addMessages(db, "ann", chat, [{ text: "Hi" }, answer("One branch"), { text: "Other question" }]);
  const [, question] = await addMessages(db, "ann", chat, [answer("My branch"), { text: "Go on" }], first);

  assert.deepEqual(lines(await loadHistory(db, runFor("ann", chat, question))), ["user: Hi", "assistant: My branch", "user: Go on"]);
});

test("a parent in another chat is not followed", async () => {
  const other = await addChat(db, "bob");
  const [secret] = await addMessages(db, "bob", other, [{ text: "Bob's words" }]);
  const [question] = await addMessages(db, "ann", chat, [{ text: "Mine" }], secret);

  assert.deepEqual(lines(await loadHistory(db, runFor("ann", chat, question))), ["user: Mine"]);
});

test("a question that is not in the person's own chat is refused", async () => {
  const other = await addChat(db, "bob");
  const [question] = await addMessages(db, "bob", other, [{ text: "Bob's words" }]);

  await assert.rejects(loadHistory(db, runFor("ann", other, question)));
  await assert.rejects(loadHistory(db, runFor("ann", chat, question)));
});

test("history is cut at whole messages, and says so", async () => {
  const turns = await historyOf([{ text: `OLD ${"a".repeat(6000)}` }, answer("b".repeat(6000)), { text: "c".repeat(5000) }, answer("d")]);

  assert.deepEqual(turns.map((t) => t.text.length), ["(Earlier messages were left out.)".length, 6000, 5000, 1, 8]);
  assert.equal(turns[0].role, "user");
});

test("an answer longer than the whole budget keeps its end, so a follow-up still has something to follow", async () => {
  const turns = await historyOf([{ text: "Write a lot" }, answer(`START ${"x".repeat(13000)} END`)]);

  assert.deepEqual(turns.map((t) => t.role), ["user", "assistant", "user"]);
  assert.match(turns[1].text, /^…x+ END$/);
  assert.equal(turns[1].text.length, 12000);
});

test("a history that starts with an answer still opens with a user turn", async () => {
  assert.deepEqual((await historyOf([answer("Hello")])).map((t) => t.role), ["user", "assistant", "user"]);
});

test("a cut that falls inside an emoji leaves valid text", async () => {
  const turns = await historyOf([{ text: "Hi" }, answer("😀".repeat(7000))]);

  assert.ok(turns[1].text.isWellFormed());
});

test("messages of the same role in a row become one turn, and empty ones none", async () => {
  assert.deepEqual(lines(await historyOf([{ text: "First" }, answer("  "), { text: "Second" }])), ["user: First\n\nSecond\n\nAnd now?"]);
});

test("the source list under an old answer is not sent back to the model", async () => {
  const turns = await historyOf([{ text: "Hi" }, answer("Sunny.\n\n---\n**Sources**\n- [a](https://a.com)")]);

  assert.equal(turns[1].text, "Sunny.");
});

test("the files of the last three turns that had any are sent again, each with its own turn", async () => {
  const withFile = (id: string): Said[] => [{ text: `see ${id}`, files: [file(id)] }, answer("ok")];
  const turns = await historyOf([...withFile("f1"), ...withFile("f2"), { text: "no file" }, answer("ok"), ...withFile("f3")], { text: "now", files: [file("f4", 100)] });

  assert.deepEqual(names(turns), [[], [], ["f2.txt"], [], [], [], ["f3.txt"], [], ["f4.txt"]]);
  assert.equal(turns[0].text, "see f1\n(Attached: f1.txt)", "a file that is not sent is still named");
  assert.deepEqual(turns.at(-1)!.files[0], { name: "f4.txt", mimeType: "text/plain", data: file("f4", 100).data.toString("base64") });
});

test("the newest files win when together they are over the request limit", async () => {
  const big = (id: string): Said => ({ text: id, files: [file(id, 1_400_000)] });
  const turns = await historyOf([big("old"), answer("ok"), big("mid"), answer("ok")], big("new"));

  assert.deepEqual(names(turns), [[], [], ["mid.txt"], [], ["new.txt"]]);
});

test("files outlive the text of their turn when a long answer pushes it out", async () => {
  const turns = await historyOf([{ text: "Read this", files: [file("doc")] }, answer("y".repeat(13000))]);

  assert.deepEqual(names(turns), [["doc.txt"], [], []]);
  assert.equal(turns[0].text, "(Earlier messages were left out.)");
});

test("in a joined turn the question's own files come first", async () => {
  const turns = await historyOf([{ text: "One", files: [file("early")] }, answer("")], { text: "Two", files: [file("own")] });

  assert.deepEqual(names(turns), [["own.txt", "early.txt"]]);
});

test("a file of another person or another chat is never loaded", async () => {
  const other = await addChat(db, "bob");
  await addMessages(db, "bob", other, [{ text: "x", files: [file("bobs")] }]);
  const second = await addChat(db, "ann");
  await addMessages(db, "ann", second, [{ text: "x", files: [file("elsewhere")] }]);
  await addMessages(db, "bob", chat, [{ text: "x", files: [file("bobs-here")] }]);
  const [question] = await addMessages(db, "ann", chat, [{ text: "read them" }]);

  assert.deepEqual(names(await loadHistory(db, runFor("ann", chat, question, { fileIds: ["bobs", "elsewhere", "bobs-here"] }))), [[]]);
});

test("a question with files and no words gets a default request", async () => {
  const turns = await historyOf([], { text: "", files: [file("a")] });

  assert.match(turns[0].text, /attached file/);
});
