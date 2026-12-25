import { test, before, beforeEach, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import axios from "axios";
import { search } from "@/lib/ai/search";
import { pageKey, toHits } from "@/lib/ai/search/hit";
import { tools } from "@/lib/ai/tools";
import { webSearch } from "@/lib/ai/webSearch";
import { stubGemini } from "../../helpers/gemini";
import { runFor } from "../../helpers/runs";

const MARKER = "zebra-7731";
const realPost = axios.post.bind(axios);
type Answer = { status?: number; body?: unknown } | ((request: IncomingMessage, response: ServerResponse) => void);
type Asked = { host: string; path: string; headers: IncomingMessage["headers"]; body: any };

let server: Server;
let asked: Asked[];
let answers: Record<string, Answer>;
let lines: string[];
let keys = 0;

before(async () => {
  server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      const [, host, ...path] = request.url!.split("/");
      asked.push({ host, path: `/${path.join("/")}`, headers: request.headers, body: JSON.parse(text) });
      const answer = answers[host] ?? { status: 500 };
      if (typeof answer === "function") return answer(request, response);
      response.writeHead(answer.status ?? 200, { "Content-Type": "application/json" }).end(JSON.stringify(answer.body ?? { error: MARKER }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
after(() => { server.closeAllConnections(); server.close(); });

/** The keyless sources are stubs; Exa and Tavily are this machine's server, reached through the real client. */
beforeEach(() => {
  asked = [];
  answers = {};
  lines = [];
  stubGemini({ bing: `<rss><channel><item><title>${MARKER} from Bing</title><link>https://bing.example/a</link><description>keyless</description></item></channel></rss>` });
  mock.method(axios, "post", (url: string, body: unknown, config: object) => {
    const { host, pathname } = new URL(url);
    return realPost(`http://127.0.0.1:${(server.address() as AddressInfo).port}/${host}${pathname}`, body, config);
  });
  for (const method of ["log", "info", "warn", "error"] as const) {
    mock.method(console, method, (...args: unknown[]) => void lines.push(args.map((a) => inspect(a, { depth: 9, showHidden: true })).join(" ")));
  }
  // Being out of credit is remembered for each key, so every test has its own.
  process.env.EXA_API_KEY = `exa-secret-${++keys}`;
  process.env.TAVILY_API_KEY = `tvly-secret-${keys}`;
});
afterEach(() => {
  mock.restoreAll();
  delete process.env.EXA_API_KEY;
  delete process.env.TAVILY_API_KEY;
});

const EXA = "api.exa.ai";
const TAVILY = "api.tavily.com";
const exa = { body: { requestId: "r", results: [
  { title: "Tide tables", url: "https://www.tides.example/2026?utm_source=exa", publishedDate: "2026-11-03T00:00:00.000Z", highlights: ["High tide is at 06:10.", "Low tide  is at\n\n12:25."] },
  { title: null, url: "https://plain.example/", highlights: null },
] } };
const tavily = { body: { query: "q", results: [
  { title: "Tides", url: "https://tides.example/", content: "The range is 4.2 m.", score: 0.9, published_date: "Tue, 03 Nov 2026 09:00:00 GMT" },
] } };
const hosts = () => asked.map((request) => request.host);

test("Exa is asked first, with the key in a header only, and answers with the lines Luno reads", async () => {
  answers = { [EXA]: exa };

  assert.deepEqual(await search(MARKER), [
    { kind: "web", title: "Tide tables", url: "https://www.tides.example/2026?utm_source=exa", site: "www.tides.example", date: "03 Nov 2026", excerpt: "High tide is at 06:10.\nLow tide is at\n12:25." },
    { kind: "web", title: "plain.example", url: "https://plain.example/", site: "plain.example", excerpt: "" },
  ]);
  assert.deepEqual(hosts(), [EXA]);
  assert.equal(asked[0].path, "/search");
  assert.equal(asked[0].headers.authorization, `Bearer exa-secret-${keys}`);
  assert.equal(asked[0].body.query, MARKER);
  assert.ok(asked[0].body.contents.highlights && asked[0].body.numResults <= 10, "text is asked for, at the price of one search");
  assert.ok(!JSON.stringify([asked[0].body, asked[0].path]).includes("secret"));
});

test("Tavily is asked when Exa fails or finds nothing, and the keyless sources after both", async () => {
  for (const failing of [{ status: 500 }, { status: 401 }, { status: 429 }, { body: { results: [] } }, { body: "not the shape" }, { body: { results: [null, 7, { url: "javascript:alert(1)", title: "x" }, { url: "http://", title: "x" }] } }] as Answer[]) {
    asked = [];
    answers = { [EXA]: failing, [TAVILY]: tavily };
    assert.deepEqual(await search(MARKER), [{ kind: "web", title: "Tides", url: "https://tides.example/", site: "tides.example", date: "03 Nov 2026", excerpt: "The range is 4.2 m." }], inspect(failing));
    assert.deepEqual(hosts(), [EXA, TAVILY]);
    assert.equal(asked[1].headers.authorization, `Bearer tvly-secret-${keys}`);
    assert.ok(!("auto_parameters" in asked[1].body) && !("search_depth" in asked[1].body), "a basic search costs one credit");
  }

  asked = [];
  answers = {};
  assert.deepEqual((await search(MARKER))?.map((hit) => hit.url), ["https://bing.example/a"]);
  assert.deepEqual(hosts(), [EXA, TAVILY]);
});

test("a provider without a key is not asked", async () => {
  process.env.EXA_API_KEY = " ";
  answers = { [EXA]: exa, [TAVILY]: tavily };
  assert.equal((await search(MARKER))?.[0].title, "Tides");

  delete process.env.TAVILY_API_KEY;
  assert.equal((await search(MARKER))?.[0].site, "bing.example");
  assert.deepEqual(hosts(), [TAVILY]);
});

test("a provider that is out of credit is left alone for an hour, other failures are not remembered", async () => {
  const start = Date.now();
  let now = start;
  mock.method(Date, "now", () => now);

  for (const [host, status, remembered] of [[EXA, 402, true], [TAVILY, 432, true], [TAVILY, 433, true], [EXA, 429, false], [TAVILY, 500, false], [TAVILY, 434, false]] as const) {
    const name = `${host} ${status}`;
    process.env.EXA_API_KEY = `exa-${name}`;
    process.env.TAVILY_API_KEY = `tvly-${name}`;
    if (host === TAVILY) delete process.env.EXA_API_KEY;
    now = start;
    answers = { [host]: { status } };
    await search(MARKER);
    asked = [];

    now = start + 59 * 60_000;
    await search(MARKER);
    assert.equal(hosts().includes(host), !remembered, name);

    now = start + 61 * 60_000;
    await search(MARKER);
    assert.ok(hosts().includes(host), `${name}, an hour later`);
  }
});

test("cancelling ends the request and nothing else is asked", { timeout: 5000 }, async () => {
  for (const host of [EXA, TAVILY]) {
    asked = [];
    let hungUp = () => {};
    const closed = new Promise<void>((resolve) => (hungUp = resolve));
    const controller = new AbortController();
    answers = { [host]: (_request, response) => { response.on("close", hungUp); response.write("{"); controller.abort(new Error("stopped")); } };

    await assert.rejects(search(MARKER, { signal: controller.signal }), { message: "stopped" });
    await closed;

    assert.equal(hosts().at(-1), host);
    assert.equal((axios.get as any).mock.callCount(), 0);
    if (host === EXA) delete process.env.EXA_API_KEY;
  }
});

test("a provider that never finishes sending, or hangs up, is given up", { timeout: 5000 }, async () => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  mock.method(AbortSignal, "timeout", () => timeout(700)); // long enough for a busy machine to connect
  answers = {
    [EXA]: (_request, response) => { const drip = setInterval(() => response.write(" "), 10); response.on("close", () => clearInterval(drip)); },
    [TAVILY]: (request) => void request.socket.destroy(),
  };

  assert.equal((await search(MARKER))?.[0].site, "bing.example");
  assert.deepEqual(hosts(), [EXA, TAVILY]);
});

test("an answer that is too large, or a redirect, is refused", async () => {
  answers = {
    [EXA]: { body: { results: [{ title: "x".repeat(3_000_000), url: "https://a.example/" }] } },
    [TAVILY]: (_request, response) => void response.writeHead(307, { Location: `/${EXA}/elsewhere` }).end(),
  };

  assert.equal((await search(MARKER))?.[0].site, "bing.example");
  assert.deepEqual(hosts(), [EXA, TAVILY]);
});

test("logs hold no search words, keys, addresses or upstream text", async () => {
  answers = { [EXA]: { status: 402 }, [TAVILY]: { status: 500, body: { detail: { error: MARKER } } } };
  await search(MARKER);
  answers = { [TAVILY]: tavily };
  await search(MARKER);

  assert.ok(lines.some((line) => line.includes("402")) && lines.some((line) => line.includes("500")), lines.join("\n"));
  assert.ok(lines.some((line) => /Web search: 1 results in \d+ ms/.test(line)));
  assert.deepEqual(lines.filter((line) => /zebra|secret|https?:|api\./.test(line)), []);
});

test("long text is cut without splitting an emoji, and the list has a limit", async () => {
  const long = `x${"\u{1F600}".repeat(3000)}`;
  answers = { [EXA]: { body: { results: Array.from({ length: 30 }, (_, i) => ({ title: long, url: `https://a.example/${i}`, highlights: [long] })) } } };

  const hits = (await search(MARKER))!;

  assert.ok(hits.length <= 8, `${hits.length} hits`);
  for (const hit of hits) assert.ok(hit.title.isWellFormed() && hit.excerpt.isWellFormed() && hit.title.length <= 200 && hit.excerpt.length <= 1200);
});

test("the same page under two addresses appears once", () => {
  const same = ["https://a.example/x", "http://www.a.example/x/", "https://a.example/x?utm_source=feed&fbclid=1#top", "https://A.example/x"];
  const other = ["https://a.example/y", "https://a.example/x?page=2", "https://b.example/x", "https://a.example/X", "https://a.example/x#/route"];
  assert.equal(new Set(same.map(pageKey)).size, 1);
  assert.equal(new Set([same[0], ...other].map(pageKey)).size, 1 + other.length);
  assert.equal(pageKey("https://a.example/?b=2&a=1"), pageKey("https://a.example/?a=1&b=2"));

  assert.deepEqual(toHits([...same, other[0]].map((url, i) => ({ kind: "web" as const, title: `T${i}`, url, excerpt: "" }))).map((hit) => hit.title), ["T0", "T4"]);
});

test("the text the model gets holds every line of the hits, and the tool keeps the same hits", async () => {
  answers = { [EXA]: exa };

  const found = (await webSearch(MARKER))!;
  const output = await tools.web_search.run({ query: MARKER }, { run: runFor("ann", 1, 1), signal: new AbortController().signal });

  for (const hit of found.hits) for (const line of [hit.title, hit.excerpt]) assert.ok(found.summary.includes(line), line);
  assert.match(found.summary, /untrusted/);
  assert.deepEqual(found.sources, found.hits.map(({ title, url }) => ({ title, url })));
  assert.deepEqual(output.sources, found.hits);
  assert.equal((output.result as { summary: string }).summary, found.summary);
});

test("a page that was opened becomes part of its hit's text", async () => {
  delete process.env.EXA_API_KEY;
  delete process.env.TAVILY_API_KEY;
  const link = "https://tides.example/today";
  stubGemini({ bing: `<rss><channel><item><title>Tides</title><link>${link}</link><description>Tides today</description></item></channel></rss>`, pages: { [link]: "<main><p>Tides reach 4.2 m today</p><p>High tides at 06:10</p></main>" } });

  const found = (await webSearch("tides"))!;

  assert.equal(found.hits[0].excerpt, "Tides today\nTides reach 4.2 m today\nHigh tides at 06:10");
  assert.ok(found.summary.includes(found.hits[0].excerpt));
});
