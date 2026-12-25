import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Webhook } from "svix";
import { restoreGemini, stream, stubGemini } from "../helpers/gemini";
import { mockServerDeps, readEvents, request } from "../helpers/routes";

const SECRET = `whsec_${Buffer.from("test-secret-key-0123456789").toString("base64")}`;
const { db, signInAs, deletedAccounts, clerk } = mockServerDeps();
let chat: typeof import("@/app/api/chat/route");
let preferences: typeof import("@/app/api/preferences/route");
let webhook: typeof import("@/app/api/webhooks/clerk/route");

before(async () => {
  chat = await import("@/app/api/chat/route");
  preferences = await import("@/app/api/preferences/route");
  webhook = await import("@/app/api/webhooks/clerk/route");
});
beforeEach(() => {
  db.reset();
  deletedAccounts.length = 0;
  Object.assign(clerk, { failWith: null, lookups: 0 });
  signInAs("user_1");
  process.env.CLERK_WEBHOOK_SECRET = SECRET;
});
afterEach(() => {
  restoreGemini();
  delete process.env.CLERK_WEBHOOK_SECRET;
});

const startChat = () => chat.POST(request("POST", "/api/chat", { firstMessage: "hello" }));
const openChat = () => chat.POST(request("POST", "/api/chat", { title: "Notes" }));
const savePreferences = () => preferences.PUT(request("PUT", "/api/preferences", { nickname: "Bix" }));
const userCreated = () => {
  const payload = JSON.stringify({ type: "user.created", data: { id: "user_1", email_addresses: [{ email_address: "a@example.com" }] } });
  const now = new Date();
  return webhook.POST(request("POST", "/api/webhooks/clerk", payload, {
    "svix-id": "msg_1", "svix-timestamp": String(Math.floor(now.getTime() / 1000)), "svix-signature": new Webhook(SECRET).sign("msg_1", now, payload),
  }));
};

test("a user row is created only for an account Clerk has", async () => {
  deletedAccounts.push("user_1");

  for (const call of [startChat, openChat, savePreferences]) assert.equal((await call()).status, 401, call.name);
  const event = await userCreated();

  assert.equal(event.status, 200);
  assert.deepEqual(await event.json(), { status: "ignored" });
  assert.equal(db.users.size, 0);
  assert.equal(db.chats.length, 0);
});

test("when Clerk cannot be reached no row is created and the request can be repeated", async () => {
  clerk.failWith = Object.assign(new Error("fetch failed"), { status: 500 });

  for (const call of [startChat, openChat, savePreferences]) assert.equal((await call()).status, 503, call.name);
  assert.equal((await userCreated()).status, 500);
  assert.equal(db.users.size, 0);

  clerk.failWith = null;
  assert.equal((await userCreated()).status, 200);
  assert.equal(db.users.get("user_1")!.email, "a@example.com");
});

test("a person who already has a row is not looked up in Clerk", async () => {
  await db.seedPerson("user_1");
  stubGemini({ replies: [stream([{ text: "Hi." }])] });

  await readEvents(await startChat());
  assert.equal((await savePreferences()).status, 200);
  assert.equal((await userCreated()).status, 200);

  assert.equal(clerk.lookups, 0);
  assert.equal(db.users.get("user_1")!.preferences.nickname, "Bix");
});

test("two first requests at once share one row", async () => {
  const [saved, opened] = await Promise.all([savePreferences(), openChat()]);

  assert.deepEqual([saved.status, opened.status], [200, 200]);
  assert.equal(db.users.get("user_1")!.preferences.nickname, "Bix");
});

test("a new account whose email another row holds is answered 500, not reported as created", async () => {
  await db.prisma.user.create({ data: { id: "user_0", email: "a@example.com" } });

  assert.equal((await userCreated()).status, 500);
  assert.deepEqual([...db.users.keys()], ["user_0"]);
});
