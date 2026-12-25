import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mockServerDeps, request } from "../helpers/routes";

const { db, signInAs } = mockServerDeps();
let route: typeof import("@/app/api/chat/route");

before(async () => {
  route = await import("@/app/api/chat/route");
});
beforeEach(() => {
  db.reset();
  signInAs("user_1");
});

test("every method rejects requests without a session", async () => {
  signInAs(null);

  assert.equal((await route.GET(request("GET", "/api/chat"))).status, 401);
  assert.equal((await route.DELETE(request("DELETE", "/api/chat?chatId=1"))).status, 401);
});

test("GET lists only the user's chats, most recently updated first", async () => {
  const old = await db.prisma.chat.create({ data: { userId: "user_1", title: "Old" } });
  await db.prisma.chat.create({ data: { userId: "user_1", title: "Newer" } });
  await db.prisma.chat.create({ data: { userId: "user_2", title: "Someone else's" } });
  await db.prisma.chat.update({ where: { id: old.id }, data: { title: "Old" } });

  const res = await route.GET(request("GET", "/api/chat"));

  assert.deepEqual((await res.json()).map((chat: any) => chat.title), ["Old", "Newer"]);
});

test("DELETE removes the chat and its messages", async () => {
  const chat = await db.prisma.chat.create({
    data: { userId: "user_1", title: "Bye", messages: { create: [{ content: "hi", userId: "user_1", role: "user" }] } },
  });

  const res = await route.DELETE(request("DELETE", `/api/chat?chatId=${chat.id}`));

  assert.deepEqual(await res.json(), { success: true });
  assert.equal(db.chats.length, 0);
  assert.equal(db.messages.length, 0);
});

test("DELETE does not touch another user's chat", async () => {
  const chat = await db.prisma.chat.create({
    data: { userId: "user_2", title: "Theirs", messages: { create: [{ content: "hi", userId: "user_2", role: "user" }] } },
  });

  const res = await route.DELETE(request("DELETE", `/api/chat?chatId=${chat.id}`));

  assert.equal(res.status, 404);
  assert.equal(db.chats.length, 1);
  assert.equal(db.messages.length, 1);
});

test("DELETE of an unknown chat is a 404", async () => {
  assert.equal((await route.DELETE(request("DELETE", "/api/chat?chatId=999"))).status, 404);
});
