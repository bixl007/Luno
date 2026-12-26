import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { claim, finishRun } from "@/lib/engine/store";
import { accepted, addPerson } from "../helpers/engine";
import { request } from "../helpers/routes";
import { mockRunServer } from "../helpers/runsApi";

// Listing and opening chats that hold runs.

const { db, signInAs } = mockRunServer();
let chats: typeof import("@/app/api/chat/route");
let messages: typeof import("@/app/api/message/route");

before(async () => {
  chats = await import("@/app/api/chat/route");
  messages = await import("@/app/api/message/route");
});
beforeEach(async () => {
  await db.reset();
  await addPerson(db, "ann");
  signInAs("ann");
});
after(() => db.close());

const list = async () => (await (await chats.GET(request("GET", "/api/chat"))).json()).map(({ id, title, isPrivate }: any) => ({ id, title, isPrivate }));
const open = (chatId: number) => messages.GET(request("GET", `/api/message?chatId=${chatId}`));
const age = (chatId: number, time: string) => db.query(`UPDATE "Chat" SET "updatedAt" = engine_now() AT TIME ZONE 'UTC' - $2::text::interval WHERE id = $1`, [chatId, time]);
const reply = async (content: string, chatId?: number) => {
  const run = await accepted(db, { runId: randomUUID(), content, chatId });
  const { epoch } = (await claim(db, run.id))!;
  const { message } = (await finishRun(db, { runId: run.id, epoch, seq: 0 }, { status: "done", content: `Re: ${content}`, sources: [{ title: "A", url: "https://a.com" }], events: [] }))!;
  return { run, message };
};
/** Messages as the version before branches saved them: without a parent. */
const oldMessages = async (chatId: number, contents: string[]) => {
  for (const content of contents) await db.query(`INSERT INTO "Message" (content, "chatId", "userId", role) VALUES ($1, $2, 'ann', 'user')`, [content, chatId]);
};
const oldChat = async () => (await db.query<{ id: number }>(`INSERT INTO "Chat" ("userId", "updatedAt") VALUES ('ann', engine_now() AT TIME ZONE 'UTC') RETURNING id`))[0].id;
const contents = async (chatId: number) => (await (await open(chatId)).json()).messages.map((m: any) => m.content);

test("an opened chat holds its messages and no active run", async () => {
  const { run, message } = await reply("Hi");

  const body = await (await open(run.chatId)).json();

  assert.equal(body.activeRun, null);
  assert.deepEqual(body.messages[1], {
    id: message.id, role: "assistant", content: "Re: Hi", createdAt: body.messages[1].createdAt, parentId: run.questionId, runId: run.id, sources: [{ title: "A", url: "https://a.com" }], attachments: null, siblings: [message.id], ranPython: false,
  });
  assert.equal(Date.parse(body.messages[1].createdAt), Date.parse(message.createdAt));
  assert.equal(body.messages[0].role, "user");
});

test("an answer whose Python printed or drew something says so", async () => {
  const { run } = await reply("Hi");
  const says = async () => (await (await open(run.chatId)).json()).messages[1].ranPython;
  const step = (index: number, name: string, output: object) =>
    db.query(`INSERT INTO "RunStep" ("runId", index, kind, name, input, output, epoch) VALUES ($1, $2, 'tool', $3, '{}', $4::jsonb, 1)`, [run.id, index, name, JSON.stringify(output)]);

  await step(0, "web_search", { result: { stdout: "x" } });
  await step(1, "run_python", { result: { error: "The code could not be run." }, failed: true });
  assert.equal(await says(), false);
  await step(2, "run_python", { result: { ok: true, stdout: "", stderr: "", images: 1 }, images: ["iVBORw0KGgo="] });
  assert.equal(await says(), true);
});

test("a reply in progress is named, and its question is shown", async () => {
  const { run } = await reply("Hi");
  const active = await accepted(db, { runId: randomUUID(), chatId: run.chatId, content: "More", files: [{ id: "f", name: "a.txt", mimeType: "text/plain", data: "SGk=" }] });

  const body = await (await open(run.chatId)).json();

  assert.deepEqual(body.activeRun, { id: active.id, questionId: active.questionId });
  assert.deepEqual(body.messages.map((m: any) => m.content), ["Hi", "Re: Hi", "More"]);
  assert.deepEqual(body.messages[2].attachments, [{ name: "a.txt", mimeType: "text/plain" }]);
});

test("only the branch that is on screen is shown", async () => {
  const { run } = await reply("One");
  const { message } = await reply("Two", run.chatId);
  await db.query(`UPDATE "Chat" SET "leafId" = $1`, [run.questionId + 1]); // back to the first answer
  await reply("Two again", run.chatId);
  assert.deepEqual(await contents(run.chatId), ["One", "Re: One", "Two again", "Re: Two again"]);
  await db.query(`UPDATE "Chat" SET "leafId" = $1`, [message.id]);
  assert.deepEqual(await contents(run.chatId), ["One", "Re: One", "Two", "Re: Two"]);
});

test("messages from before branches are shown, also when a run follows them", async () => {
  const chatId = await oldChat();
  assert.deepEqual(await contents(chatId), []);
  await oldMessages(chatId, ["a", "b", "c"]);
  assert.deepEqual(await contents(chatId), ["a", "b", "c"]);
  await reply("d", chatId);
  assert.deepEqual(await contents(chatId), ["a", "b", "c", "d", "Re: d"]);
});

test("old-style messages saved after a chat was given branches are shown in their place", async () => {
  const chatId = await oldChat();
  await oldMessages(chatId, ["a", "b", "c"]);
  await db.query(`UPDATE "Message" SET "parentId" = id - 1 WHERE id > 1`);
  await db.query(`UPDATE "Chat" SET "leafId" = 3`);
  await oldMessages(chatId, ["d", "e"]);
  assert.deepEqual(await contents(chatId), ["a", "b", "c", "d", "e"]);

  await reply("f", chatId);
  assert.deepEqual(await contents(chatId), ["a", "b", "c", "d", "e", "f", "Re: f"]);
  await oldMessages(chatId, ["g"]);
  assert.deepEqual(await contents(chatId), ["a", "b", "c", "d", "e", "f", "Re: f", "g"]);

  await db.query(`UPDATE "Chat" SET "leafId" = NULL`); // read from "g", which leads back to nothing
  assert.deepEqual(await contents(chatId), ["a", "b", "c", "d", "e", "g"]);
});

test("another first question of a chat is a branch, not an older message", async () => {
  const { run } = await reply("One");
  const [second] = await db.query<{ id: number }>(`INSERT INTO "Message" (content, "chatId", "userId", role) VALUES ('Edited', $1, 'ann', 'user') RETURNING id`, [run.chatId]);
  await db.query(`INSERT INTO "Run" (id, "chatId", "userId", "questionId", "clientKey", input) VALUES ('r2', $1, 'ann', $2, 'k2', '{}')`, [run.chatId, second.id]);
  await db.query(`UPDATE "Chat" SET "leafId" = $1`, [second.id]);
  assert.deepEqual(await contents(run.chatId), ["Edited"]);
});

test("a private chat is listed and opened for 24 hours after its last message", async () => {
  const normal = await accepted(db, { title: "Normal" });
  const secret = await accepted(db, { title: "Secret", isPrivate: true });
  await age(normal.chatId, "900 days");
  await age(secret.chatId, "23 hours 59 minutes");
  assert.deepEqual(await list(), [{ id: secret.chatId, title: "Secret", isPrivate: true }, { id: normal.chatId, title: "Normal", isPrivate: false }]);
  assert.equal((await (await open(secret.chatId)).json()).isPrivate, true);
  assert.equal((await (await open(normal.chatId)).json()).isPrivate, false);

  await age(secret.chatId, "24 hours");
  assert.deepEqual(await list(), [{ id: normal.chatId, title: "Normal", isPrivate: false }]);
  assert.equal((await open(secret.chatId)).status, 404);
});

test("nobody lists or opens someone else's chats", async () => {
  const { chatId } = await accepted(db);
  signInAs("bob");
  assert.deepEqual(await list(), []);
  assert.equal((await open(chatId)).status, 404);
  signInAs(null);
  assert.equal((await chats.GET(request("GET", "/api/chat"))).status, 401);
  assert.equal((await open(chatId)).status, 401);
});
