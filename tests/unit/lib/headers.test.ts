import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import nextConfig from "../../../next.config";

const env = process.env as Record<string, string | undefined>;
const saved = { mode: env.NODE_ENV, key: env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY };

afterEach(() => {
  for (const [name, value] of [["NODE_ENV", saved.mode], ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", saved.key]] as const) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
});

/** The headers sent with every page, and the content policy as directive -> sources. */
async function load(mode: string, key: string | undefined = `pk_test_${btoa("clerk.example.com$")}`) {
  env.NODE_ENV = mode;
  env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = key;
  if (!key) delete env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const rules = await nextConfig.headers!();
  assert.deepEqual(rules.map((rule) => rule.source), ["/(.*)"]);
  const headers = Object.fromEntries(rules[0].headers.map(({ key: name, value }) => [name, value]));
  const policy = Object.fromEntries(headers["Content-Security-Policy-Report-Only"].split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1)]));
  return { headers, policy };
}

test("every route sends the browser headers", async () => {
  const { headers, policy } = await load("production");

  assert.equal(headers["X-Frame-Options"], "DENY");
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.equal(headers["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.deepEqual(policy["default-src"], ["'self'"]);
  assert.deepEqual(policy["object-src"], ["'none'"]);
  assert.deepEqual(policy["base-uri"], ["'self'"]);
  assert.deepEqual(policy["frame-ancestors"], ["'none'"]);
  assert.deepEqual(policy["form-action"], ["'self'"]);
  assert.deepEqual(policy["img-src"], ["'self'", "data:", "blob:", "https://img.clerk.com"]);
});

test("the policy names the hosts Clerk needs, with the app's own Clerk address", async () => {
  const { policy } = await load("production");

  assert.deepEqual(policy["script-src"], ["'self'", "'unsafe-inline'", "https://clerk.example.com", "https://challenges.cloudflare.com", "https://*.protect.clerk.com"]);
  assert.deepEqual(policy["connect-src"], ["'self'", "https://clerk.example.com", "https://*.protect.clerk.com:*"]);
  assert.deepEqual(policy["frame-src"], ["https://challenges.cloudflare.com", "https://*.protect.clerk.com"]);
  assert.deepEqual(policy["worker-src"], ["'self'", "blob:"]);
  assert.deepEqual(policy["style-src"], ["'self'", "'unsafe-inline'"]);
});

test("only development allows eval, which its hot reloading uses", async () => {
  assert.ok((await load("development")).policy["script-src"].includes("'unsafe-eval'"));
  assert.ok(!(await load("production")).policy["script-src"].includes("'unsafe-eval'"));
});

test("without a usable Clerk key the policy leaves the Clerk address out", async () => {
  for (const key of ["", "pk_test_xxxxxxxxx", "nonsense"]) {
    const { headers, policy } = await load("production", key);

    assert.deepEqual(policy["connect-src"], ["'self'", "https://*.protect.clerk.com:*"], key);
    assert.match(headers["Content-Security-Policy-Report-Only"], /^[\x21-\x7e]+( [\x21-\x7e]+)*$/, key);
  }
});
