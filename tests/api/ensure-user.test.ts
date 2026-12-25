import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { restoreGemini, stream, stubGemini } from "../helpers/gemini";
import { mockServerDeps, readEvents, request, signedWebhook } from "../helpers/routes";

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
  Object.assign(clerk, { failWith: null, hangs: false, lookups: 0 });
  signInAs("user_1");
});
afterEach(restoreGemini);

const startChat = () => chat.POST(request("POST", "/api/chat", { firstMessage: "hello" }));
const openChat = () => chat.POST(request("POST", "/api/chat", { title: "Notes" }));
const savePreferences = () => preferences.PUT(request("PUT", "/api/preferences", { nickname: "Bix" }));
const userCreated = () => webhook.POST(signedWebhook({ type: "user.created", data: { id: "user_1", email_addresses: [{ email_address: "a@example.com" }] } }));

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

test("a Clerk lookup that does not answer is given up after 5 seconds with 503", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  clerk.hangs = true;
  const answer = savePreferences();
  while (clerk.lookups === 0) await new Promise(setImmediate);

  t.mock.timers.tick(4999);
  assert.equal(await Promise.race([answer, new Promise((resolve) => setImmediate(resolve, "waiting"))]), "waiting");
  t.mock.timers.tick(1);
  assert.equal((await answer).status, 503);
  assert.equal(db.users.size, 0);
});

test("the time limit ends with the lookup", async () => {
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
  const before = timers();

  assert.equal((await savePreferences()).status, 200);
  clerk.failWith = Object.assign(new Error("fetch failed"), { status: 500 });
  signInAs("user_2");
  assert.equal((await savePreferences()).status, 503);

  assert.equal(timers(), before);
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

test("saving settings does not bring back a row that was deleted in the meantime", async (t) => {
  t.mock.method(db.prisma.user, "findUnique", async () => ({ id: "user_1" })); // read just before the deletion

  assert.equal((await savePreferences()).status, 500);
  assert.equal(db.users.size, 0);
});

test("a new account whose email another row holds is answered 500, not reported as created", async () => {
  await db.prisma.user.create({ data: { id: "user_0", email: "a@example.com" } });

  assert.equal((await userCreated()).status, 500);
  assert.deepEqual([...db.users.keys()], ["user_0"]);
});
