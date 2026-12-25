import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import axios from "axios";
import { placeConditions } from "@/lib/ai/conditions";
import { createModel, describeFailure } from "@/lib/ai/model";
import { generateGeminiResponse } from "@/lib/ai/reply";
import { generateChatTitle } from "@/lib/ai/title";
import { webSearch } from "@/lib/ai/webSearch";
import { ndjsonResponse } from "@/lib/http/ndjson";
import { failure, outage, stubGemini } from "../../helpers/gemini";
import { runFor } from "../../helpers/runs";

const MARKER = "zebra-7731";
let lines: string[];

beforeEach(() => {
  lines = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    mock.method(console, method, (...args: unknown[]) => void lines.push(args.map((a) => inspect(a, { depth: 9, showHidden: true })).join(" ")));
  }
});
afterEach(() => {
  mock.restoreAll();
  delete process.env.GROQ_API_KEY;
});

/** An upstream error with the marker everywhere axios keeps request data. */
const echo = (status: number) => Object.assign(failure(status, `{"error":"bad input: ${MARKER}"}`), { message: MARKER, config: { data: MARKER, params: { q: MARKER } } });

/** The same for requests that are not streamed: the body is already parsed. */
const echoJson = (status: number) => Object.assign(echo(status), { response: { status, data: { error: { message: MARKER } } } });

/** Something was logged, and none of it holds the marker. */
function assertClean() {
  assert.ok(lines.length > 0, "expected log lines");
  assert.deepEqual(lines.filter((line) => line.includes(MARKER)), []);
}

test("a search logs its result count and duration", async () => {
  stubGemini({ bing: `<rss><channel><item><title>${MARKER} news</title><link>https://a.example/${MARKER}</link></item></channel></rss>` });

  await webSearch(MARKER);

  assertClean();
  assert.ok(lines.some((line) => /Web search: 1 results in \d+ ms/.test(line)), lines.join("\n"));
});

test("a search that fails everywhere logs status codes only", async () => {
  mock.method(axios, "get", async () => { throw echo(403); });
  mock.method(axios, "post", async () => { throw echoJson(400); });

  assert.equal(await webSearch(MARKER), null);
  assert.equal(await placeConditions(MARKER), null);

  assertClean();
  assert.ok(lines.some((line) => line.includes("403")));
});

test("failed model calls log status codes only", async () => {
  process.env.GROQ_API_KEY = "test";
  for (const status of [400, 429, 503]) {
    stubGemini({ compatReplies: [echo(status)], replies: [...outage().map(() => echo(status)), echo(status)] });
    await generateGeminiResponse(`Tell me about ${MARKER}`, `User: ${MARKER}`, () => {}, { attachments: [{ name: `${MARKER}.txt`, mimeType: "text/plain", data: btoa(MARKER) }] });
  }

  assertClean();
  for (const status of ["400", "429", "503"]) assert.ok(lines.some((line) => line.includes(status)), status);
});

test("a failed run logs status codes only", async () => {
  process.env.GROQ_API_KEY = "test";
  const run = runFor("ann", 1, 1);
  const db = { query: async <T>(sql: string) => (sql.includes(`"Memory"`) ? [{ text: MARKER }] : [{ role: "user", content: MARKER, attachments: null, fileIds: [] }]) as T[] };
  for (const isPrivate of [false, true]) {
    stubGemini({ compatReplies: [echo(429)], replies: outage().map(() => echo(400)) });
    const request = { run: { ...run, input: { ...run.input, isPrivate } }, steps: [], soFar: "", toolsAllowed: true, signal: new AbortController().signal };
    await assert.rejects(createModel({ db }).stream(request, () => {}), (error) => !describeFailure(error).includes(MARKER));
  }

  assertClean();
  for (const status of ["400", "429"]) assert.ok(lines.some((line) => line.includes(status)), status);
});

test("a failed title logs the status code only", async () => {
  stubGemini({ title: echoJson(400) });

  await generateChatTitle(MARKER);

  assertClean();
});

test("a stream that fails logs the error's name and code only", async () => {
  const response = ndjsonResponse(async () => {
    throw Object.assign(new Error(`Invalid create({ content: "${MARKER}" })`), { name: "PrismaClientKnownRequestError", code: "P2003" });
  });
  await response.text();

  assertClean();
  assert.ok(lines.some((line) => line.includes("P2003")));
});
