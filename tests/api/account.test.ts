import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mockServerDeps, request } from "../helpers/routes";

const { db, signInAs, deletedAccounts, clerk, clerkUsers } = mockServerDeps();
let route: typeof import("@/app/api/account/route");
let deleteUserData: typeof import("@/lib/db/deleteUser").deleteUserData;

before(async () => {
  route = await import("@/app/api/account/route");
  ({ deleteUserData } = await import("@/lib/db/deleteUser"));
});
beforeEach(async () => {
  db.reset();
  deletedAccounts.length = 0;
  clerk.failWith = null;
  signInAs("user_1");
  await db.seedPerson("user_1");
  await db.seedPerson("user_2");
});

const remove = () => route.DELETE(request("DELETE", "/api/account"));
const clerkError = (status: number) => Object.assign(new Error("clerk"), { status });

test("deleting an account needs a session", async () => {
  signInAs(null);

  assert.equal((await remove()).status, 401);
  assert.equal(db.chats.length, 2);
  assert.deepEqual(deletedAccounts, []);
});

test("deletes the signed-in person's data and Clerk account, and nobody else's", async () => {
  const res = await remove();

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { success: true });
  assert.deepEqual([...db.users.keys()], ["luno-ai", "user_2"]);
  assert.deepEqual(db.chats.map((c) => c.userId), ["user_2"]);
  assert.deepEqual(db.messages.map((m) => m.userId), ["user_2", "luno-ai"]);
  assert.deepEqual(deletedAccounts, ["user_1"]);
});

test("a row that another request made while the account was being deleted is deleted too", async (t) => {
  for (const status of [200, 404]) {
    await t.test(`Clerk answers ${status}`, async (t) => {
      t.mock.method(clerkUsers, "deleteUser", async () => {
        await db.prisma.user.upsert({ where: { id: "user_1" }, update: {}, create: { id: "user_1", email: "user_1@noemail.local" } });
        if (status === 404) throw clerkError(404);
      });

      assert.equal((await remove()).status, 200);
      assert.ok(!db.users.has("user_1"));
    });
  }
});

test("a database failure after the Clerk account is gone is logged, and the person is not asked to try again", async (t) => {
  let calls = 0;
  const { deleteMany } = db.prisma.user;
  t.mock.method(db.prisma.user, "deleteMany", async (args: any) => {
    if (++calls === 2) throw new Error("db down");
    return deleteMany(args);
  });
  const errors = t.mock.method(console, "error", () => {});

  assert.equal((await remove()).status, 200);
  assert.equal(calls, 2);
  assert.deepEqual(errors.mock.calls.map((call) => call.arguments), [["Deleting leftover account data failed:", "Error"]]);
  assert.deepEqual(deletedAccounts, ["user_1"]);
});

test("messages the person wrote in someone else's chat are deleted, and that chat stays", async () => {
  const theirs = db.chats.find((c) => c.userId === "user_2")!;
  await db.prisma.message.create({ data: { chatId: theirs.id, userId: "user_1", content: "Hi", role: "user" } });

  assert.equal((await remove()).status, 200);
  assert.deepEqual(db.chats.map((c) => c.id), [theirs.id]);
  assert.deepEqual(db.messages.map((m) => m.userId), ["user_2", "luno-ai"]);
});

test("when Clerk fails the person is told what is left, and trying again finishes the job", async () => {
  clerk.failWith = clerkError(503);
  const failed = await remove();

  assert.equal(failed.status, 502);
  assert.match((await failed.json()).error, /chats .*deleted.*account.*try again/i);
  assert.ok(!db.users.has("user_1"));

  clerk.failWith = null;
  assert.equal((await remove()).status, 200);
  assert.deepEqual(deletedAccounts, ["user_1"]);
});

test("an account Clerk no longer has counts as deleted", async () => {
  clerk.failWith = clerkError(404);

  assert.equal((await remove()).status, 200);
});

test("when the database fails the Clerk account is kept, so the person can try again", async (t) => {
  t.mock.method(db.prisma.user, "deleteMany", async () => {
    throw new Error("db down");
  });

  const res = await remove();

  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /try again/i);
  assert.deepEqual(deletedAccounts, []);
});

test("the shared assistant user is never deleted", async () => {
  await assert.rejects(deleteUserData("luno-ai"));

  assert.ok(db.users.has("luno-ai"));
  assert.equal(db.messages.length, 4);
});
