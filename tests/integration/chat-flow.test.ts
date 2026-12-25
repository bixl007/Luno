// Drives the real route handlers together, the way the browser does, on a database inside this process with Clerk faked.
// The worker that writes a reply is played by the test, through the engine's store. Unit and API tests check pieces;
// this checks they work as one product.
import { randomUUID } from "node:crypto";
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { claim, finishRun } from "@/lib/engine/store";
import type { RunEventBody } from "@/lib/engine/types";
import { request, signedWebhook } from "../helpers/routes";
import { mockRunServer, withId } from "../helpers/runsApi";

const { db, signInAs } = mockRunServer();
let chats: typeof import("@/app/api/chat/route");
let messages: typeof import("@/app/api/message/route");
let runs: typeof import("@/app/api/runs/route");
let stops: typeof import("@/app/api/runs/[id]/stop/route");
let events: typeof import("@/app/api/runs/[id]/events/route");
let webhook: typeof import("@/app/api/webhooks/clerk/route");

before(async () => {
  chats = await import("@/app/api/chat/route");
  messages = await import("@/app/api/message/route");
  runs = await import("@/app/api/runs/route");
  stops = await import("@/app/api/runs/[id]/stop/route");
  events = await import("@/app/api/runs/[id]/events/route");
  webhook = await import("@/app/api/webhooks/clerk/route");
});
beforeEach(async () => {
  await db.reset();
  signInAs(null);
});
after(() => db.close());

async function signUp(id: string) {
  const res = await webhook.POST(signedWebhook({ type: "user.created", data: { id, email_addresses: [{ email_address: `${id}@example.com` }] } }));
  assert.equal(res.status, 200);
}
const send = (content: string, more: object = {}) => runs.POST(request("POST", "/api/runs", { clientKey: randomUUID(), content, ...more }));
const sent = async (content: string, more?: object) => {
  const res = await send(content, more);
  assert.equal(res.status, 201);
  return (await res.json()) as { runId: string; chatId: number; questionId: number };
};
const sidebar = async () => ((await (await chats.GET(request("GET", "/api/chat"))).json()) as { id: number; title: string; isPrivate: boolean }[]).map(({ id, title, isPrivate }) => ({ id, title, isPrivate }));
const read = (chatId: number) => messages.GET(request("GET", `/api/message?chatId=${chatId}`));
const opened = async (chatId: number) => {
  const { messages: all, activeRun } = await (await read(chatId)).json();
  return { said: all.map((m: { role: string; content: string }) => [m.role, m.content]), activeRun };
};
/** Writes the answer of a run and ends it, as a worker does. */
async function answer(runId: string, text: string, status: "done" | "failed" = "done") {
  const { epoch, seq } = (await claim(db, runId))!;
  const written: Exclude<RunEventBody, { type: "end" }>[] = [{ type: "text", data: { step: 0, text } }];
  assert.ok(await finishRun(db, { runId, epoch, seq }, { status, content: text, sources: [], events: written }));
}

test("a new user signs up, chats with Luno across two messages, and deletes the chat", async () => {
  await signUp("user_a");
  signInAs("user_a");
  assert.deepEqual(await sidebar(), []);

  // The question is saved and the chat is in the sidebar before the reply is written.
  const first = await sent("When should I visit Japan?");
  const { chatId } = first;
  assert.deepEqual(await sidebar(), [{ id: chatId, title: "When should I visit Japan?", isPrivate: false }]);
  assert.deepEqual(await opened(chatId), { said: [["user", "When should I visit Japan?"]], activeRun: { id: first.runId, questionId: first.questionId } });

  // Until it is written the chat takes no other message.
  const refused = await send("Hello?", { chatId });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).runId, first.runId);

  await answer(first.runId, "Spring is lovely in Kyoto.");
  const second = await sent("Should I book ahead?", { chatId });
  await answer(second.runId, "Book early.");

  assert.deepEqual(await opened(chatId), {
    said: [
      ["user", "When should I visit Japan?"],
      ["assistant", "Spring is lovely in Kyoto."],
      ["user", "Should I book ahead?"],
      ["assistant", "Book early."],
    ],
    activeRun: null,
  });

  const del = await chats.DELETE(request("DELETE", `/api/chat?chatId=${chatId}`));
  assert.deepEqual(await del.json(), { success: true });
  assert.deepEqual(await sidebar(), []);
  assert.equal((await read(chatId)).status, 404);
  assert.equal((await events.GET(request("GET", `/api/runs/${second.runId}/events`), withId(second.runId))).status, 404);
});

test("users only see, continue, follow, stop and delete their own chats", async () => {
  await signUp("user_a");
  await signUp("user_b");
  signInAs("user_a");
  const { chatId, runId } = await sent("from A");
  signInAs("user_b");
  await sent("from B");

  assert.equal((await sidebar()).length, 1);
  assert.equal((await read(chatId)).status, 404);
  assert.equal((await send("into A's chat", { chatId })).status, 404);
  assert.equal((await events.GET(request("GET", `/api/runs/${runId}/events`), withId(runId))).status, 404);
  assert.equal((await stops.POST(request("POST", `/api/runs/${runId}/stop`), withId(runId))).status, 404);
  assert.equal((await chats.DELETE(request("DELETE", `/api/chat?chatId=${chatId}`))).status, 404);

  signInAs("user_a");
  assert.deepEqual((await opened(chatId)).said, [["user", "from A"]]);
});

test("the conversation goes on after a reply that failed", async () => {
  await signUp("user_a");
  signInAs("user_a");

  const first = await sent("hello");
  await answer(first.runId, "The AI models are temporarily overloaded.", "failed");
  const second = await sent("hello again", { chatId: first.chatId });
  await answer(second.runId, "Back online.");

  assert.deepEqual((await opened(first.chatId)).said.map(([, text]: string[]) => text), ["hello", "The AI models are temporarily overloaded.", "hello again", "Back online."]);
});
