import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mockRunServer } from "../helpers/runsApi";
import { request } from "../helpers/routes";

const { db, signInAs } = mockRunServer();
let memories: typeof import("@/app/api/memories/route");
let memory: typeof import("@/app/api/memories/[id]/route");

before(async () => {
  memories = await import("@/app/api/memories/route");
  memory = await import("@/app/api/memories/[id]/route");
  await db.query(`INSERT INTO "User" (id, email) VALUES ('ann', 'a@example.com'), ('bob', 'b@example.com')`);
  await db.query(`INSERT INTO "Memory" ("userId", text) VALUES ('ann', 'Likes tea'), ('ann', 'Has a cat'), ('bob', 'Likes rain')`);
});
after(() => db.close());

const list = async () => (await (await memories.GET(request("GET", "/api/memories"))).json()).map((m: any) => m.text);
const forget = async (id: string) => (await memory.DELETE(request("DELETE", `/api/memories/${id}`), { params: Promise.resolve({ id }) })).status;

test("a person sees and deletes only their own memories", async () => {
  signInAs(null);
  assert.equal((await memories.GET(request("GET", "/api/memories"))).status, 401);
  assert.equal(await forget("1"), 401);

  signInAs("ann");
  assert.deepEqual(await list(), ["Has a cat", "Likes tea"]);
  assert.equal(await forget("3"), 404);
  assert.equal(await forget("x"), 400);
  assert.equal(await forget("1"), 200);
  assert.equal(await forget("1"), 404);
  assert.deepEqual(await list(), ["Has a cat"]);
  signInAs("bob");
  assert.deepEqual(await list(), ["Likes rain"]);
});
