import { test, before, beforeEach, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import axios from "axios";
import { createOpening, tools } from "@/lib/ai/tools";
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

async function opening(text: string, isPrivate = false) {
  const [question] = await addMessages(db, "ann", chat, [{ text }]);
  return createOpening({ db })(runFor("ann", chat, question, { isPrivate }));
}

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

test("a question about fresh facts opens with a search for it, others with nothing", async () => {
  assert.deepEqual(await opening("latest news today"), [{ id: "opening", name: "web_search", args: { query: "latest news today" } }]);
  assert.deepEqual(await opening("explain closures"), []);
  assert.deepEqual(await opening("what is the weather today in Paris"), [], "place_conditions answers these");
});

test("a private run looks nothing up", async () => {
  const api = stubGemini({ meteo: METEO });

  assert.deepEqual(await opening("latest news today", true), []);
  assert.equal((await tools.web_search.run({ query: "tides" }, context(true))).failed, true);
  assert.equal((await tools.place_conditions.run({ place: "Paris" }, context(true))).failed, true);

  assert.equal((axios.get as any).mock.callCount() + (axios.post as any).mock.callCount(), 0);
  assert.equal(api.searchCalls().length, 0);
});
