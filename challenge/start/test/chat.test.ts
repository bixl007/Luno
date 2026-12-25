import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { openDatabase } from "../db.ts";
import type { CallModel } from "../model.ts";
import { ChatClient } from "../public/chat.js";
import { createApp } from "../server.ts";

// Needs a Postgres in DATABASE_URL. The tests only add chats of their own.

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const WORDS = ["One ", "two ", "three ", "four."];
const counts: CallModel = async (_messages, onToken) => {
  for (const word of WORDS) {
    await sleep(10);
    onToken(word);
  }
  return WORDS.join("");
};

let callModel: CallModel = counts;
let db: Awaited<ReturnType<typeof openDatabase>>;
let server: ReturnType<typeof createApp>;
let baseUrl: string;
before(async () => {
  db = await openDatabase();
  server = createApp({ db, callModel: (...args) => callModel(...args) });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  server.close();
  await db.end();
});

const shown = (client: ChatClient) => client.messages.map(({ role, content }) => [role, content]);

test("a reply appears word by word, and is there when the chat is opened again", async () => {
  callModel = counts;
  const seen: string[] = [];
  const client: ChatClient = new ChatClient({ baseUrl, onChange: () => seen.push(client.messages.at(-1)?.content ?? "") });
  await client.newChat();
  await client.send("Count to four");
  assert.deepEqual(shown(client), [["user", "Count to four"], ["assistant", "One two three four."]]);
  assert.ok(seen.includes("One two "), "the reply was shown while it was written");
  assert.deepEqual([client.busy, client.error], [false, null]);

  const later = new ChatClient({ baseUrl });
  await later.open(client.chatId!);
  assert.deepEqual(shown(later), shown(client));
});

test("the model gets the whole conversation", async () => {
  const calls: unknown[] = [];
  callModel = async (messages, onToken) => {
    calls.push(messages);
    onToken("Yes.");
    return "Yes.";
  };
  const client = new ChatClient({ baseUrl });
  await client.newChat();
  await client.send("First?");
  await client.send("Second?");
  assert.deepEqual(calls[1], [
    { role: "user", content: "First?" },
    { role: "assistant", content: "Yes." },
    { role: "user", content: "Second?" },
  ]);
});

test("a reply is saved although the reader left", async () => {
  callModel = counts;
  const client = new ChatClient({ baseUrl });
  const chatId = await client.newChat();
  const leaving = new AbortController();
  const res = await fetch(`${baseUrl}/api/chats/${chatId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: "Count" }),
    signal: leaving.signal,
  });
  await res.body!.getReader().read();
  leaving.abort();
  await sleep(200);
  await client.open(chatId);
  assert.deepEqual(shown(client), [["user", "Count"], ["assistant", "One two three four."]]);
});

test("when the model fails the question stays and an error is shown", async (t) => {
  t.mock.method(console, "error", () => {});
  callModel = async (_messages, onToken) => {
    onToken("Hal");
    await sleep(10);
    throw new Error("the model is down");
  };
  const client = new ChatClient({ baseUrl });
  await client.newChat();
  await client.send("Hello?");
  assert.deepEqual(shown(client), [["user", "Hello?"]]);
  assert.match(client.error!, /try again/);
  assert.equal(client.busy, false);
});

test("bad requests are refused", async () => {
  const chatId = await new ChatClient({ baseUrl }).newChat();
  const post = (id: number | string, body: string) => fetch(`${baseUrl}/api/chats/${id}/messages`, { method: "POST", body });
  const statuses = [
    await post(chatId, "not json"),
    await post(chatId, JSON.stringify({ content: "  " })),
    await post(chatId, JSON.stringify({ content: "x".repeat(200_000) })),
    await post(2_000_000_000, JSON.stringify({ content: "Hi" })),
    await post("99999999999999999999", JSON.stringify({ content: "Hi" })),
    await fetch(`${baseUrl}/api/chats/2000000000/messages`),
    await fetch(`${baseUrl}/nothing`),
  ].map((res) => res.status);
  assert.deepEqual(statuses, [400, 400, 413, 404, 404, 404, 404]);
});

test("the page and its script are served", async () => {
  assert.match(await (await fetch(baseUrl)).text(), /<script type="module"/);
  assert.match((await fetch(`${baseUrl}/chat.js`)).headers.get("content-type")!, /javascript/);
});
