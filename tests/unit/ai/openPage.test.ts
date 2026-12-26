import { test, mock, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import axios from "axios";
import { fetchPublicPage, isPublicAddress } from "@/lib/ai/openPage";
import { webSearch } from "@/lib/ai/webSearch";

let server: Server;
let port: number;
let requests: string[];

before(async () => {
  server = createServer((req, res) => {
    requests.push(`${req.headers.host!.split(":")[0]}${req.url}`);
    const to = new URL(req.url!, "http://x").searchParams.get("to");
    if (to) return res.writeHead(302, { Location: to }).end();
    if (req.url === "/big") return res.end("x".repeat(5000));
    res.writeHead(200, { "Content-Type": "text/html" }).end("<p>Hello</p>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
after(() => server.close());
beforeEach(() => {
  requests = [];
  mock.restoreAll();
  mock.method(dns, "lookup", (name: string, _options: object, done: (error: Error | null, addresses?: { address: string; family: number }[]) => void) =>
    NAMES[name] ? done(null, NAMES[name].map((address) => ({ address, family: 4 }))) : done(Object.assign(new Error("unknown name"), { code: "ENOTFOUND" }))
  );
});

/** Names used here, all served by the loopback server or by nothing. `open.test` stands for a public site. */
const NAMES: Record<string, string[]> = {
  "localhost": ["127.0.0.1"],
  "localhost.": ["127.0.0.1"],
  "open.test": ["127.0.0.1"],
  "other.test": ["127.0.0.1"],
  "closed.test": ["10.0.0.1"],
  "mixed.test": ["127.0.0.1", "10.0.0.1"],
};
const limits = { timeout: 2000, maxContentLength: 1000, maxRedirects: 3 };
/** A refused redirect arrives wrapped in the redirect library's own error. */
const refused = (error: any): boolean => error?.code === "ERR_ADDRESS_NOT_ALLOWED" || (error?.cause ? refused(error.cause) : false);
/** Counts only the loopback address the server listens on as public. */
const open = (url: string, options = {}) => fetchPublicPage(url, { ...limits, isAllowed: (ip) => ip === "127.0.0.1", ...options });
const at = (host: string, path = "/") => `http://${host}:${port}${path}`;
const via = (target: string) => at("open.test", `/?to=${encodeURIComponent(target)}`);

test("returns the page's text, headers and final address", async () => {
  const page = await open(via(at("other.test", "/page")));

  assert.equal(page.data, "<p>Hello</p>");
  assert.equal(page.headers["content-type"], "text/html");
  assert.equal(page.url, at("other.test", "/page"));
});

test("names resolve to allowed addresses", async () => {
  await assert.rejects(open(at("closed.test")), { code: "ERR_ADDRESS_NOT_ALLOWED" });
  await assert.rejects(open(at("mixed.test")), { code: "ERR_ADDRESS_NOT_ALLOWED" });
  assert.deepEqual(requests, []);
});

test("redirects lead to allowed addresses", async () => {
  for (const target of [at("closed.test"), "http://10.0.0.1/", "http://[::1]/", `http://[::ffff:7f00:1]:${port}/`, "http://167772161/", "ftp://open.test/x", "file:///etc/hosts"]) {
    requests = [];
    await assert.rejects(open(via(target)), refused, target);
    assert.equal(requests.length, 1, target);
  }
});

test("the default settings open public addresses", async () => {
  for (const host of ["localhost", "localhost.", "127.0.0.1", "127.1", "2130706433", "0x7f000001", "0177.0.0.1", "0.0.0.0", "127.0.0.1.", "[::1]", "[::ffff:127.0.0.1]"]) {
    await assert.rejects(fetchPublicPage(at(host), limits), { code: "ERR_ADDRESS_NOT_ALLOWED" }, host);
  }
  for (const scheme of ["http", "https"]) {
    await assert.rejects(fetchPublicPage(`${scheme}://open.test:${port}/`, limits), { code: "ERR_ADDRESS_NOT_ALLOWED" }, scheme);
  }
  assert.deepEqual(requests, []);
});

test("only http and https addresses are opened", async () => {
  for (const url of ["ftp://open.test/", "file:///etc/hosts", "data:text/html,hi"]) {
    await assert.rejects(open(url), { code: "ERR_ADDRESS_NOT_ALLOWED" }, url);
  }
});

test("proxy settings in the environment are not used", async () => {
  process.env.http_proxy = "http://127.0.0.1:9";
  try {
    assert.equal((await open(at("open.test"))).data, "<p>Hello</p>");
  } finally {
    delete process.env.http_proxy;
  }
});

test("the size and redirect limits apply", async () => {
  await assert.rejects(open(at("open.test", "/big")), /maxContentLength/);
  await assert.rejects(open(via(via(at("open.test"))), { maxRedirects: 1 }), { code: "ERR_FR_TOO_MANY_REDIRECTS" });
});

test("public addresses are told from all others, in every notation", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "100.63.255.255", "100.128.0.1", "192.0.1.1", "198.17.0.1", "223.255.255.255", "2606:4700:4700::1111", "2a00:1450:4009:80b::200e"]) {
    assert.equal(isPublicAddress(ip), true, ip);
  }
  for (const ip of [
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "127.255.255.254", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.0.2.1",
    "192.88.99.1", "192.168.1.1", "198.18.0.1", "198.19.255.255", "198.51.100.1", "203.0.113.1", "224.0.0.1", "239.1.1.1", "240.0.0.1", "255.255.255.255",
    "::", "::1", "::ffff:10.0.0.1", "::ffff:7f00:1", "::ffff:8.8.8.8", "::127.0.0.1", "64:ff9b::a00:1", "64:ff9b:1::1", "100::1", "2001::1", "2001:db8::1", "2002:a00:1::", "3fff::1",
    "5f00::1", "fc00::1", "fd12:3456::1", "fe80::1", "fe80::1%lo0", "fec0::1", "ff02::1", "", "example.com",
  ]) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
});

test("web search opens its result pages with the same helper", async () => {
  const link = (url: string) => `<item><title>zebra facts</title><link>${url}</link></item>`;
  const feed = `<rss><channel>${link(at("open.test", "/a"))}${link(at("other.test", "/b"))}</channel></rss>`;
  const get = axios.get.bind(axios);
  // Only the search sources are stubbed; result pages go through the real client to the loopback server.
  mock.method(axios, "get", async (url: string, config: object) => {
    if (url.includes(".test:")) return get(url, config);
    if (url.includes("bing.com")) return { data: feed };
    throw Object.assign(new Error("offline"), { code: "ENOTFOUND" });
  });

  const result = await webSearch("zebra facts");

  assert.equal(result?.sources.length, 2);
  assert.ok(!result!.summary.includes("Hello"));
  assert.deepEqual(requests, []);
});
