import { test, before, beforeEach, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import axios from "axios";
import { createOpening, createTools, declarationsFor, finish, removeSource, resultFor, tools } from "@/lib/ai/tools";
import { numberSources } from "@/lib/ai/citations";
import type { StepRow } from "@/lib/engine/types";
import { webSearch } from "@/lib/ai/webSearch";
import { hang, stubGemini } from "../../helpers/gemini";
import { createTestDb } from "../../helpers/pglite";
import { addChat, addMessages, runFor } from "../../helpers/runs";

const realGet = axios.get.bind(axios);
let db: Awaited<ReturnType<typeof createTestDb>>;
let chat: number;
before(async () => { db = await createTestDb(); });
beforeEach(async () => { await db.reset(); chat = await addChat(db, "ann"); });
afterEach(() => mock.restoreAll());
after(() => db.close());

const context = (isPrivate = false, signal = new AbortController().signal) => ({ run: runFor("ann", 1, 1, { isPrivate }), signal });
const METEO = {
  geo: { results: [{ name: "Paris", country: "France", timezone: "Europe/Paris", latitude: 48.8, longitude: 2.3 }] },
  forecast: { current: { time: "2026-11-03T23:15", temperature_2m: 9, apparent_temperature: 7, relative_humidity_2m: 80, precipitation: 0, weather_code: 0, wind_speed_10m: 5 } },
};

test("web_search returns what the model reads and the sources to show", async () => {
  stubGemini();

  assert.deepEqual(await tools.web_search.run({ query: " tides " }, context()), {
    result: { query: "tides", summary: "Fresh facts.", sources: ["a.com"] },
    sources: [{ title: "a.com", url: "https://a.com/x" }],
  });
  assert.equal(tools.web_search.label({ query: "tides" }), "Searching the web");
  assert.equal(tools.web_search.effect, "read");
});

test("place_conditions returns live numbers and credits their source", async () => {
  stubGemini({ meteo: METEO });

  const output = await tools.place_conditions.run({ place: "Paris" }, context());

  assert.match((output.result as { weather: string }).weather, /^clear sky, 9°C/);
  assert.deepEqual(output.sources, [{ title: "Open-Meteo weather and local time", url: "https://open-meteo.com/" }]);
  assert.match(tools.place_conditions.label({ place: "Paris" }), /Paris/);
});

test("a lookup that finds nothing, or a call without its argument, is a failed result that tells the model what to do", async () => {
  const api = stubGemini();
  mock.method(axios, "post", async () => { throw new Error("offline"); });

  const results = [
    await tools.web_search.run({ query: "tides" }, context()),
    await tools.place_conditions.run({ place: "Atlantis" }, context()),
    await tools.web_search.run({}, context()),
    await tools.place_conditions.run({ place: 7 }, context()),
  ];

  assert.ok(results.every((r) => r.failed));
  assert.match(JSON.stringify(results[0].result), /currently unavailable/);
  assert.match(JSON.stringify(results[1].result), /do not guess/);
  assert.match(JSON.stringify(results[2].result), /Invalid tool call/);
  assert.match(JSON.stringify(results[3].result), /Invalid tool call/);
  assert.equal(api.bingCalls().length, 1, "only the valid search ran");
});

test("a cancelled search stops its requests and does not go on to the next source", async () => {
  const api = stubGemini();
  const controller = new AbortController();
  const signals: (AbortSignal | undefined)[] = [];
  mock.method(axios, "get", async (_url: string, config: { signal?: AbortSignal }) => { signals.push(config.signal); return hang()(config); });

  const search = webSearch("tides", controller.signal);
  controller.abort(new Error("stopped"));

  await assert.rejects(search, { message: "stopped" });
  assert.equal(signals.length, 4);
  assert.ok(signals.every((signal) => signal?.aborted));
  assert.equal(api.searchCalls().length, 0);
});

test("a source or page that never finishes sending is left out", { timeout: 5000 }, async (t) => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  mock.method(AbortSignal, "timeout", () => timeout(60));
  const server = createServer((request, response) => {
    const drip = setInterval(() => response.write(" "), 10);
    response.on("close", () => clearInterval(drip));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const slow = (config: object) => realGet(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { ...config, params: {}, httpAgent: undefined, headers: {} });
  stubGemini({ meteo: METEO });
  mock.method(axios, "get", async (url: string, config: object) =>
    url.includes("bing.com") ? { data: `<rss><channel><item><title>tides</title><link>https://a.example/tides</link></item></channel></rss>` } : slow(config)
  );

  assert.deepEqual((await webSearch("tides"))?.sources, [{ title: "tides", url: "https://a.example/tides" }]);
  assert.equal((await tools.place_conditions.run({ place: "Paris" }, context())).failed, true);
});

test("a cancelled place lookup rejects instead of reporting a failure", async () => {
  stubGemini();
  mock.method(axios, "get", async (_url: string, config: { signal?: AbortSignal }) => hang()(config));
  const controller = new AbortController();

  const lookup = tools.place_conditions.run({ place: "Paris" }, context(false, controller.signal));
  controller.abort(new Error("stopped"));

  await assert.rejects(lookup, { message: "stopped" });
});

test("a private run looks nothing up", async () => {
  const api = stubGemini({ meteo: METEO });

  assert.deepEqual(await createOpening({ db })(), []);
  assert.deepEqual(declarationsFor(context(true).run), []);
  const all = createTools({ db });
  for (const [name, args] of [["open_page", { url: "https://a.example/" }], ["remember", { fact: "Likes tea" }]] as const) {
    const output = await all[name].run(args, context(true));
    assert.equal(output.failed, true, name);
    assert.ok(!("memory" in output), name);
  }
  assert.equal((await tools.web_search.run({ query: "tides" }, context(true))).failed, true);
  assert.equal((await tools.place_conditions.run({ place: "Paris" }, context(true))).failed, true);

  assert.equal((axios.get as any).mock.callCount() + (axios.post as any).mock.callCount(), 0);
  assert.equal(api.searchCalls().length, 0);
});

test("open_page reads a page the person linked or a search found, and nothing else", async () => {
  const pages = { "https://linked.example/a?id=7": "<title>Linked</title><body><nav>Menu</nav><p>Tides reach 4.2 m.</p><p>High tide is at noon.</p></body>", "https://found.example/": "<p>Found page</p>" };
  const api = stubGemini({ pages });
  const [, , question] = await addMessages(db, "ann", chat, [{ text: "hello" }, { text: "I read https://assistant.example/", role: "assistant" }, { text: "What does https://linked.example/a?id=7. say?" }]);
  await db.query(`UPDATE "Message" SET sources = '[{"title":"F","url":"https://found.example/"}]' WHERE "chatId" = $1::int AND role = 'assistant'`, [chat]);
  const other = await addChat(db, "bob");
  await addMessages(db, "bob", other, [{ text: "https://bobs.example/" }]);
  const open = (url: string) => createTools({ db }).open_page.run({ url }, { run: runFor("ann", chat, question), signal: new AbortController().signal });

  const page = await open("https://linked.example/a?id=7");
  assert.deepEqual(page.sources, [{ kind: "web", title: "Linked", url: "https://linked.example/a?id=7", site: "linked.example", excerpt: "Tides reach 4.2 m.\nHigh tide is at noon." }]);
  assert.equal((page.result as { text: string }).text, "Tides reach 4.2 m.\nHigh tide is at noon.");
  assert.ok(!(await open("https://found.example")).failed);

  for (const url of ["https://linked.example/a?id=8", "https://bobs.example/", "https://assistant.example/", "https://evil.example/?q=secret", "nonsense"]) assert.equal((await open(url)).failed, true, url);
  assert.deepEqual(api.pageCalls(), ["https://linked.example/a?id=7", "https://found.example/"]);
});

test("remember hands the fact to the engine, unless the person turned memory off", async () => {
  const { remember } = createTools({ db });
  assert.equal(((await remember.run({ fact: "  Likes\n tea " }, context())) as { memory?: string }).memory, "Likes tea");

  const off = context();
  off.run.input.preferences = { memory: false };
  assert.equal((await remember.run({ fact: "Likes tea" }, off)).failed, true);
  assert.ok(!declarationsFor(off.run).some(({ name }) => name === "remember"));
});

test("the model reads results with their numbers, and the saved sources have the same ones", () => {
  const hit = (url: string, excerpt: string) => ({ kind: "web" as const, title: `T ${url}`, url, site: new URL(url).hostname, excerpt });
  const steps: StepRow[] = [
    { index: 0, kind: "tool", name: "web_search", input: {}, output: { result: { query: "q", summary: "" }, sources: [hit("https://a.example/", "The height is 50 m."), hit("https://b.example/", "one\ntwo")] } },
    { index: 1, kind: "tool", name: "open_page", input: {}, output: { result: { text: "More" }, sources: [hit("https://b.example/", "More")] } },
  ];
  const numbered = numberSources(steps);
  const read = steps.map(({ name, output }) => JSON.stringify(resultFor(name, output as never, numbered)));

  assert.match(read[0], /- \[1\] \[web\] T https:\/\/a\.example\/ \(a\.example\): The height is 50 m\./);
  assert.match(read[0], /From \[2\] https:\/\/b\.example\//);
  assert.match(read[1], /"sources":\["\[2\] T https/);
  assert.deepEqual(finish(context().run, steps, "It is 50 m high [1].").map(({ n, excerpt, claims }) => [n, excerpt, claims.map((c) => c.status)]), [[1, "The height is 50 m.", ["found"]], [2, "", []]]);
});

test("a removed source is gone from everything the model reads, and the rest are numbered anew", () => {
  const hit = (name: string) => ({ kind: "web" as const, title: `Title ${name}`, url: `https://${name}.example/`, site: `${name}.example`, excerpt: `Text ${name}\nmore ${name}` });
  const steps: StepRow[] = [
    { index: 0, kind: "tool", name: "web_search", input: {}, output: { result: { query: "q", summary: "Title a, Title b", sources: ["Title a", "Title b"] }, sources: [hit("a"), hit("b")] } },
    { index: 1, kind: "tool", name: "open_page", input: {}, output: { result: { url: "https://a.example/", text: "Text a" }, sources: [hit("a")] } },
  ];

  const left = removeSource(steps, 1)!;

  assert.doesNotMatch(JSON.stringify(left), /Title a|Text a|a\.example/);
  assert.deepEqual(numberSources(left).map(({ n, site }) => [n, site]), [[1, "b.example"]]);
  assert.equal((left[1].output as { failed?: boolean }).failed, true);
  assert.equal(removeSource(steps, 3), null);
  assert.equal(numberSources(steps).length, 2, "the steps given are left alone");
});
