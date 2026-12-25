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

test("a character that Postgres cannot store does not lose the text around it", async () => {
  callModel = async (messages, onToken) => {
    onToken("Y\0es.");
    return `Y\0es, ${messages.at(-1)!.content}`;
  };
  const client = new ChatClient({ baseUrl });
  const chatId = await client.newChat();
  await client.send("re\0ally?");
  assert.equal(client.messages.at(-1)?.content, "Yes, really?");
  await client.open(chatId);
  assert.deepEqual(shown(client), [["user", "really?"], ["assistant", "Yes, really?"]]);
});

test("a chat that opens slowly does not replace a newer one", async (t) => {
  callModel = counts;
  const client = new ChatClient({ baseUrl });
  const oldChat = await client.newChat();
  await client.send("Old");
  const { fetch } = globalThis;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith(`/${oldChat}/messages`)) await sleep(100);
    return fetch(url, init);
  });
  const opening = client.open(oldChat);
  const newChat = await client.newChat();
  await opening;
  assert.deepEqual([client.chatId, shown(client)], [newChat, []]);
});

test("a page shows both replies when two pages asked in the same chat", async () => {
  const finish: Record<string, () => void> = {};
  callModel = async (messages) => {
    const question = messages.at(-1)!.content;
    await new Promise<void>((resolve) => (finish[question] = resolve));
    return `Reply to ${question}`;
  };
  const one = new ChatClient({ baseUrl });
  const chatId = await one.newChat();
  const two = new ChatClient({ baseUrl });
  await two.open(chatId);
  const sending = [one.send("A")];
  while (!finish.A) await sleep(5);
  sending.push(two.send("B"));
  while (!finish.B) await sleep(5);

  const both = new ChatClient({ baseUrl });
  await both.open(chatId); // both replies are being written
  finish.B();
  await sending[1];
  const first = new ChatClient({ baseUrl });
  await first.open(chatId); // only the reply to the first question is still being written
  assert.equal(first.busy, true);
  finish.A();
  await sending[0];
  const complete = [["user", "A"], ["assistant", "Reply to A"], ["user", "B"], ["assistant", "Reply to B"]];
  for (const [name, page] of Object.entries({ both, first })) {
    for (let i = 0; i < 100 && page.messages.length < 4; i++) await sleep(10);
    assert.deepEqual(shown(page), complete, name);
  }
  const calls: unknown[] = [];
  callModel = async (messages) => (calls.push(messages.map(({ content }) => content)), "C");
  await first.send("C?");
  assert.deepEqual(calls, [["A", "Reply to A", "B", "Reply to B", "C?"]]);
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
