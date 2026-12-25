import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { streamCompat } from "@/lib/ai/compat";
import { GEMINI_MODELS, streamWithFailover, type CallOptions } from "@/lib/ai/gemini";
import { orderByHealth, resetModelHealth } from "@/lib/ai/modelHealth";
import { compatEvent, compatStream, failure, hang, openEndedServer, raw, sseEvent, stream, stubGemini } from "../../helpers/gemini";

afterEach(() => mock.restoreAll());

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function gemini(options: Partial<CallOptions> = {}, onText: (text: string) => void = () => {}) {
  return streamWithFailover(GEMINI_MODELS, [{ role: "user", parts: [{ text: "hi" }] }], { system: "s", thinking: false, ...options }, onText);
}
const groq = ({ signal }: { signal?: AbortSignal } = {}, onText: (text: string) => void = () => {}) =>
  streamCompat("groq", "m", [{ role: "user", content: "hi" }], undefined, onText, signal);

const words = (content: string, finish_reason: string | null = null) => compatEvent({ choices: [{ delta: { content }, finish_reason }] });
const DONE = "data: [DONE]\n\n";

test("a Gemini reply that ends without a finish reason after some text is a failure", async () => {
  stubGemini({ replies: [raw(sseEvent([{ text: "Half an ans" }]))] });

  await assert.rejects(gemini(), { code: "ERR_UNFINISHED" });
});

test("a Gemini reply that ends without a finish reason and without text is tried on the next model", async () => {
  const api = stubGemini({ replies: [raw(), stream([{ text: "Whole." }])] });

  const { model } = await gemini();

  assert.equal(model, GEMINI_MODELS[1]);
  assert.equal(api.chatCalls().length, 2);
});

test("a Gemini reply stopped by the length limit is accepted, one stopped by a filter is not", async () => {
  stubGemini({ replies: [raw(sseEvent([{ text: "Long" }], "MAX_TOKENS")), raw(sseEvent([{ text: "Blocked" }], "SAFETY"))] });

  assert.deepEqual((await gemini()).parts, [{ text: "Long" }]);
  await assert.rejects(gemini(), { code: "ERR_UNFINISHED" });
});

test("an error in the middle of a Gemini stream is a failure that carries the provider's status", async () => {
  stubGemini({ replies: [raw(sseEvent([{ text: "Half" }]), `data: ${JSON.stringify({ error: { code: 503, message: "x" } })}\n\n`)] });

  await assert.rejects(gemini(), { code: "ERR_UNFINISHED", status: 503 });
});

test("an OpenAI-compatible reply needs a finish reason or [DONE]", async () => {
  stubGemini({ compatReplies: [raw(words("Half")), raw(words("All", "stop")), raw(words("All"), DONE), raw(words("Cut", "length"), DONE), raw(words("No", "content_filter"), DONE)] });

  await assert.rejects(groq(), { code: "ERR_UNFINISHED" });
  assert.equal((await groq()).text, "All");
  assert.equal((await groq()).text, "All");
  assert.equal((await groq()).text, "Cut");
  await assert.rejects(groq(), { code: "ERR_UNFINISHED" });
});

test("an error in the middle of an OpenAI-compatible stream is a failure even when [DONE] follows", async () => {
  stubGemini({ compatReplies: [raw(": keep-alive\n\n", words("Half"), compatEvent({ error: { code: 429, message: "x" }, choices: [{ delta: { content: "" }, finish_reason: "error" }] }), DONE)] });

  await assert.rejects(groq(), { code: "ERR_UNFINISHED", status: 429 });
});

test("a stream that falls silent in the middle is given up", async () => {
  const silent = () => {
    const data = new Readable({ read() {} });
    data.push(sseEvent([{ text: "Half" }]));
    return { data };
  };
  stubGemini({ replies: [silent()] });

  await assert.rejects(gemini({ timeoutMs: 30 }), { code: "ETIMEDOUT" });
});

test("a slow stream that keeps writing is not given up", async () => {
  async function* slowly() {
    for (let i = 0; i < 6; i++) {
      await pause(20);
      yield sseEvent([{ text: "word " }], i === 5 ? "STOP" : undefined);
    }
  }
  stubGemini({ replies: [{ data: Readable.from(slowly()) }] });

  assert.equal((await gemini({ timeoutMs: 60 })).parts.length, 6);
});

test("a first word that arrives after cancelling is not passed on", async () => {
  stubGemini({ replies: [() => pause(20).then(() => stream([{ text: "Late." }]))] });
  const controller = new AbortController();
  const pieces: string[] = [];

  const reply = gemini({ signal: controller.signal }, (text) => pieces.push(text));
  controller.abort(new Error("stopped"));

  await assert.rejects(reply, { message: "stopped" });
  await pause(40);
  assert.deepEqual(pieces, []);
});

test("cancelling before the first word ends the request and starts no other model", async () => {
  const api = stubGemini({ replies: [hang(), stream([{ text: "Never." }]), stream([{ text: "Next." }])] });
  const controller = new AbortController();

  const reply = gemini({ signal: controller.signal });
  await pause(5);
  controller.abort(new Error("lost the run"));

  await assert.rejects(reply, { message: "lost the run" });
  await pause(100); // longer than the hedge delay
  assert.equal(api.chatCalls().length, 1);
  assert.equal(api.chatCalls()[0].signal?.aborted, true);

  await gemini();
  assert.equal(api.chatCalls()[1].model, GEMINI_MODELS[0], "a cancelled model is not held to be unhealthy");
});

test("a call that is already cancelled sends nothing", async () => {
  const api = stubGemini({ replies: [stream([{ text: "Never." }])] });

  await assert.rejects(gemini({ signal: AbortSignal.abort(new Error("stopped")) }), { message: "stopped" });

  assert.equal(api.chatCalls().length, 0);
});

test("cancelling while a failed model is being replaced starts no other model", async () => {
  const controller = new AbortController();
  const api = stubGemini({ replies: [failure(429), stream([{ text: "Never." }])] });

  const reply = gemini({ signal: controller.signal });
  controller.abort(new Error("stopped"));

  await assert.rejects(reply, { message: "stopped" });
  await pause(60);
  assert.ok(api.chatCalls().length <= 1);
});

for (const [name, ask, first] of [
  ["Gemini", gemini, sseEvent([{ text: "Hello" }])],
  ["an OpenAI-compatible provider", groq, words("Hello")],
] as const) {
  test(`cancelling in the middle of an answer closes the connection to ${name}`, { timeout: 5000 }, async (t) => {
    resetModelHealth();
    const server = await openEndedServer(first);
    t.after(server.stop);
    const controller = new AbortController();

    await assert.rejects(ask({ signal: controller.signal }, () => controller.abort(new Error("stopped"))));

    await server.closed;
    assert.deepEqual(orderByHealth(GEMINI_MODELS), GEMINI_MODELS, "a cancelled model is not held to be unhealthy");
  });
}

test("OpenRouter requests go to its own API with its own key and title", async () => {
  process.env.OPENROUTER_API_KEY = "ok";
  const api = stubGemini({ compatReplies: [compatStream("Router says hi.")] });

  const { text } = await streamCompat("openrouter", "openrouter/free", [], undefined, () => {});

  delete process.env.OPENROUTER_API_KEY;
  assert.equal(text, "Router says hi.");
  const [call] = api.compatCalls();
  assert.equal(call.url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(call.headers!.Authorization, "Bearer ok");
  assert.equal(call.headers!["X-Title"], "Luno");
});
