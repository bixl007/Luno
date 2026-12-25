import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mockServerDeps, request } from "../helpers/routes";

const { db, signInAs } = mockServerDeps();
let route: typeof import("@/app/api/message/route");

before(async () => {
  route = await import("@/app/api/message/route");
});
beforeEach(() => {
  db.reset();
  signInAs("user_1");
});

const makeChat = () => db.prisma.chat.create({ data: { userId: "user_1", title: "Test" } });

test("GET needs a session and a chat id", async () => {
  const chat = await makeChat();
  signInAs(null);
  assert.equal((await route.GET(request("GET", `/api/message?chatId=${chat.id}`))).status, 401);
  signInAs("user_1");
  assert.equal((await route.GET(request("GET", "/api/message"))).status, 401);
  assert.equal((await route.GET(request("GET", `/api/message?chatId=${chat.id}`))).status, 200);
});

test("GET refuses a chat that belongs to someone else", async () => {
  const theirs = await db.prisma.chat.create({ data: { userId: "user_2", title: "Theirs" } });
  await db.prisma.message.create({ data: { chatId: theirs.id, userId: "user_2", role: "user", content: "secret" } });

  assert.equal((await route.GET(request("GET", `/api/message?chatId=${theirs.id}`))).status, 404);
});

test("GET returns a chat's messages oldest first", async () => {
  const chat = await makeChat();
  for (const [role, content] of [["user", "first"], ["assistant", "second"], ["user", "third"]]) {
    await db.prisma.message.create({ data: { chatId: chat.id, userId: "user_1", role, content } });
  }

  const res = await route.GET(request("GET", `/api/message?chatId=${chat.id}`));

  const { messages, activeRun } = await res.json();
  assert.deepEqual(messages.map((m: any) => m.content), ["first", "second", "third"]);
  assert.equal(activeRun, null);
});
