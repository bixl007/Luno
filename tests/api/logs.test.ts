import { test, mock, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { Webhook } from "svix";
import { mockServerDeps, request } from "../helpers/routes";

const MARKER = "zebra-7731";
const SECRET = `whsec_${Buffer.from("test-secret-key-0123456789").toString("base64")}`;
const { db, signInAs, clerk } = mockServerDeps();
let chat: typeof import("@/app/api/chat/route");
let message: typeof import("@/app/api/message/route");
let preferences: typeof import("@/app/api/preferences/route");
let account: typeof import("@/app/api/account/route");
let webhook: typeof import("@/app/api/webhooks/clerk/route");
let output: string[];

before(async () => {
  chat = await import("@/app/api/chat/route");
  message = await import("@/app/api/message/route");
  preferences = await import("@/app/api/preferences/route");
  account = await import("@/app/api/account/route");
  webhook = await import("@/app/api/webhooks/clerk/route");
});
beforeEach(async () => {
  db.reset();
  clerk.failWith = null;
  signInAs("user_1");
  await db.seedPerson("user_1");
  process.env.CLERK_WEBHOOK_SECRET = SECRET;
  output = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    mock.method(console, method, (...args: unknown[]) => void output.push(args.map((a) => inspect(a, { depth: 9, showHidden: true })).join(" ")));
  }
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream) as (...args: unknown[]) => boolean;
    // The runner writes to stdout itself, so everything is also passed on.
    mock.method(stream, "write", (...args: unknown[]) => (output.push(String(args[0])), write(...args)));
  }
});
afterEach(() => {
  mock.restoreAll();
  delete process.env.CLERK_WEBHOOK_SECRET;
});

const failure = () => Object.assign(new Error(`Invalid create({ title: "${MARKER}" })`), { name: "PrismaClientValidationError", meta: { value: MARKER } });
/** Makes every database call fail with an error that holds the marker. */
function breakDatabase() {
  for (const model of [db.prisma.user, db.prisma.chat, db.prisma.message]) {
    for (const method of Object.keys(model)) mock.method(model as any, method, async () => { throw failure(); });
  }
}
function signed(type: string) {
  const payload = JSON.stringify({ type, data: { id: "user_1", username: MARKER, email_addresses: [{ email_address: `${MARKER}@example.com` }] } });
  const now = new Date();
  return request("POST", "/api/webhooks/clerk", payload, {
    "svix-id": "msg_1", "svix-timestamp": String(Math.floor(now.getTime() / 1000)), "svix-signature": new Webhook(SECRET).sign("msg_1", now, payload),
  });
}
const assertClean = (label: string) => assert.deepEqual(output.filter((line) => line.includes(MARKER)), [], label);

test("a body that is not a JSON object is answered 400", async () => {
  for (const body of [`${MARKER} not json`, "null", `"${MARKER}"`]) {
    assert.equal((await chat.POST(request("POST", "/api/chat", body))).status, 400, `chat ${body}`);
    assert.equal((await message.POST(request("POST", "/api/message", body))).status, 400, `message ${body}`);
    assert.equal((await preferences.PUT(request("PUT", "/api/preferences", body))).status, 400, `preferences ${body}`);
  }
  assertClean("bad body");
});

test("a title that is not text is answered 400 and no chat is made", async () => {
  const res = await chat.POST(request("POST", "/api/chat", { title: { text: MARKER } }));

  assert.equal(res.status, 400);
  assert.equal(db.chats.length, 1);
  assertClean("title");
});

test("a database failure in any route is answered 500 and logged by name", async () => {
  breakDatabase();
  const calls: [string, () => Promise<Response>][] = [
    ["GET chat", () => chat.GET(request("GET", "/api/chat"))],
    ["POST chat", () => chat.POST(request("POST", "/api/chat", { firstMessage: MARKER }))],
    ["DELETE chat", () => chat.DELETE(request("DELETE", "/api/chat?chatId=1"))],
    ["GET message", () => message.GET(request("GET", "/api/message?chatId=1"))],
    ["POST message", () => message.POST(request("POST", "/api/message", { chatId: 1, content: MARKER }))],
    ["GET preferences", () => preferences.GET(request("GET", "/api/preferences"))],
    ["PUT preferences", () => preferences.PUT(request("PUT", "/api/preferences", { nickname: MARKER }))],
    ["DELETE account", () => account.DELETE(request("DELETE", "/api/account"))],
    ["user.created", () => webhook.POST(signed("user.created"))],
    ["user.deleted", () => webhook.POST(signed("user.deleted"))],
  ];
  for (const [label, call] of calls) {
    output = [];
    const res = await call();
    assert.equal(res.status, 500, label);
    assert.ok(!(await res.text()).includes(MARKER), label);
    assert.ok(output.some((line) => line.includes("PrismaClientValidationError")), label);
    assertClean(label);
  }
});

test("a Clerk failure while deleting an account is logged by its status", async () => {
  clerk.failWith = Object.assign(new Error(MARKER), { status: 503, errors: [{ message: MARKER }] });

  assert.equal((await account.DELETE(request("DELETE", "/api/account"))).status, 502);
  assert.ok(output.some((line) => line.includes("503")));
  assertClean("clerk");
});
