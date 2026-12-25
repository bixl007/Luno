import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { NextRequest, NextResponse } from "next/server";
import { register } from "@/instrumentation";

// What a server does when it starts as the Lab, and which addresses exist there.

const clerk = NextResponse.json("Clerk was asked");
mock.module("@clerk/nextjs/server", { exports: { clerkMiddleware: () => () => clerk, createRouteMatcher: () => () => false } });

beforeEach(() => {
  process.env.LAB_SECRET = "a-test-secret-of-at-least-32-characters";
  process.env.LAB_CRASH = "exit";
  process.env.NEXT_RUNTIME = "nodejs";
  delete process.env.LAB_ENABLED;
});

const visit = async (path: string) => {
  const { default: middleware } = await import("../../../src/middleware");
  return (await middleware(new NextRequest(new URL(path, "http://localhost")), {} as never)) as Response;
};

test("a Lab without its secret ends at once and says why; any other server does not need one", () => {
  const said: string[] = [];
  const log = mock.method(console, "error", (text: string) => void said.push(text));
  const exit = mock.method(process, "exit", (() => {}) as never);
  delete process.env.LAB_SECRET;
  register();
  assert.equal(exit.mock.callCount(), 0);
  process.env.LAB_ENABLED = "1";
  register();
  assert.deepEqual(exit.mock.calls.map((call) => call.arguments), [[1]]);
  assert.match(said.join(), /LAB_SECRET must be/);
  process.env.LAB_SECRET = "a-test-secret-of-at-least-32-characters";
  register();
  assert.equal(exit.mock.callCount(), 1);
  exit.mock.restore();
  log.mock.restore();
});

test("a server that is not the Lab asks Clerk about every address, the Lab's included", async () => {
  for (const path of ["/", "/lab", "/api/lab/runs", "/api/runs"]) assert.equal(await visit(path), clerk, path);
});

test("the Lab has only its own addresses, and asks Clerk about none", async () => {
  process.env.LAB_ENABLED = "1";
  for (const path of ["/lab", "/api/lab/runs", "/api/lab/runs/1/crash"]) assert.equal((await visit(path)).headers.get("x-middleware-next"), "1", path);
  for (const path of ["/api/runs", "/api/chat", "/api/labx", "/labx", "/dashboard", "/api/webhooks/clerk"]) assert.equal((await visit(path)).status, 404, path);
  // The address the browser used, not the one this server has behind a proxy.
  const { default: middleware } = await import("../../../src/middleware");
  const home = (await middleware(new NextRequest("http://localhost:4001/", { headers: { Host: "localhost:4000" } }), {} as never)) as Response;
  assert.deepEqual([home.status, home.headers.get("location")], [307, "http://localhost:4000/lab"]);
});
