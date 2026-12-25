import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { streamCompat } from "@/lib/ai/compat";
import { GEMINI_MODELS, streamWithFailover, textOf } from "@/lib/ai/gemini";
import { failure, hang, outage, sseEvent, stream, stubGemini } from "../../helpers/gemini";

async function reply(prompt: string, deltas: string[] = []) {
  const { parts } = await streamWithFailover(GEMINI_MODELS, [{ role: "user", parts: [{ text: prompt }] }], { system: "s", thinking: false }, (text) => deltas.push(text));
  return { text: textOf(parts), deltas };
}

afterEach(() => mock.restoreAll());

test("events split across network chunks are reassembled", async () => {
  stubGemini({
    replies: [
      {
        data: Readable.from([
          'data: {"candidates":[{"content":{"parts":[{"te',
          'xt":"Hel"}]}}]}\n\ndata: {"candidates":[{"content":{"parts":[{"text":"lo"}]},"finishReason":"STOP"}]}\r\n',
          "\r\n",
        ]),
      },
    ],
  });

  const { text, deltas } = await reply("say hello");

  assert.deepEqual(deltas, ["Hel", "lo"]);
  assert.equal(text, "Hello");
});

test("thought parts are echoed to the model but never shown to the user", async () => {
  stubGemini({ replies: [stream([{ text: "private reasoning", thought: true }, { text: "Visible." }])] });

  const { text, deltas } = await reply("hi");

  assert.equal(text, "Visible.");
  assert.deepEqual(deltas, ["Visible."]);
});

test("an overloaded model fails over to the next one", async () => {
  const api = stubGemini({ replies: [failure(503), stream([{ text: "Hi from the backup." }])] });

  const { text } = await reply("hello");

  assert.equal(text, "Hi from the backup.");
  assert.deepEqual(api.chatCalls().map((c) => c.model), ["gemini-3.8-flash", "gemini-3.6-flash"]);
});

test("a rate-limited model also fails over", async () => {
  const api = stubGemini({ replies: [failure(429), stream([{ text: "ok" }])] });

  await reply("hello");

  assert.equal(api.chatCalls().length, 2);
});

test("a client error does not fail over", async () => {
  const api = stubGemini({ replies: [failure(403)] });

  await assert.rejects(reply("hello"), { message: "HTTP 403" });

  assert.equal(api.chatCalls().length, 1);
});

test("a retired model (404) is skipped instead of ending the conversation", async () => {
  const api = stubGemini({ replies: [failure(404), stream([{ text: "Still here." }])] });

  const { text } = await reply("hello");

  assert.equal(text, "Still here.");
  assert.deepEqual(api.chatCalls().map((c) => c.model), GEMINI_MODELS.slice(0, 2));
});

test("a model that stays silent is overtaken by the next one, which starts alongside it", async () => {
  const api = stubGemini({ replies: [hang(), stream([{ text: "Quick answer." }])] });

  const { text } = await reply("hello");

  assert.equal(text, "Quick answer.");
  const [slow, fast] = api.chatCalls();
  assert.deepEqual([slow.model, fast.model], GEMINI_MODELS.slice(0, 2));
  assert.equal(slow.signal?.aborted, true, "the silent request is cancelled once another model answers");
});

test("a model that answers in time is never hedged", async () => {
  const api = stubGemini({ replies: [stream([{ text: "Fine." }])] });

  await reply("hello");
  await new Promise((resolve) => setTimeout(resolve, 120)); // longer than the hedge delay

  assert.equal(api.chatCalls().length, 1);
});

test("only the model that answers first is heard", async () => {
  stubGemini({
    replies: [
      (config: { signal?: AbortSignal }) =>
        new Promise((resolve, reject) => {
          config.signal?.addEventListener("abort", () => reject(Object.assign(new Error("canceled"), { code: "ERR_CANCELED" })));
          setTimeout(() => resolve(stream([{ text: "slow model " }, { text: "words" }])), 300);
        }),
      stream([{ text: "Fast model." }]),
    ],
  });

  const { text, deltas } = await reply("hello");

  assert.equal(text, "Fast model.");
  assert.deepEqual(deltas, ["Fast model."]);
});

test("a model that failed is skipped on the next reply instead of being waited on again", async () => {
  const api = stubGemini({ replies: [failure(503), stream([{ text: "One." }]), stream([{ text: "Two." }])] });

  await reply("first question");
  await reply("second question");

  assert.deepEqual(api.chatCalls().map((c) => c.model), [GEMINI_MODELS[0], GEMINI_MODELS[1], GEMINI_MODELS[1]]);
});

test("a model that was too slow is skipped on the next reply", async () => {
  const api = stubGemini({ replies: [hang(), stream([{ text: "One." }]), stream([{ text: "Two." }])] });

  await reply("first question");
  await reply("second question");

  assert.deepEqual(api.chatCalls().map((c) => c.model), [GEMINI_MODELS[0], GEMINI_MODELS[1], GEMINI_MODELS[1]]);
});

test("a retired model is remembered as gone and not retried", async () => {
  const api = stubGemini({ replies: [failure(404), stream([{ text: "One." }]), stream([{ text: "Two." }])] });

  await reply("first question");
  await reply("second question");

  assert.equal(api.chatCalls().filter((c) => c.model === GEMINI_MODELS[0]).length, 1);
});

test("when every model is cooling down they are all still tried", async () => {
  stubGemini({ replies: outage(503) });
  await assert.rejects(reply("first question")); // marks the whole chain unhealthy

  const api = stubGemini({ replies: [stream([{ text: "Back." }])] });
  const { text } = await reply("second question");

  assert.equal(text, "Back.");
  assert.equal(api.chatCalls().length, 1);
});

test("an error after the winner started answering is final: no other model is tried", async () => {
  const broken = new Readable({ read() {} });
  broken.push(sseEvent([{ text: "Half" }]));
  setImmediate(() => broken.destroy(new Error("aborted")));
  const api = stubGemini({ replies: [{ data: broken }, stream([{ text: "Should never be used." }])] });

  const deltas: string[] = [];
  await assert.rejects(reply("hello", deltas), { message: "aborted" });

  assert.deepEqual(deltas, ["Half"]);
  assert.equal(api.chatCalls().length, 1);
});

test("a model that wins but answered slowly is demoted behind faster ones for the next reply", async () => {
  const slowButFine = () =>
    new Promise((resolve) => setTimeout(() => resolve(stream([{ text: "Eventually." }])), 120)); // slower than the hedge delay
  const api = stubGemini({ replies: [slowButFine, stream([{ text: "Fast." }]), stream([{ text: "Fast again." }])] });

  await reply("first question");
  await reply("second question");

  const models = api.chatCalls().map((c) => c.model);
  assert.equal(models[0], GEMINI_MODELS[0]);
  assert.notEqual(models.at(-1), GEMINI_MODELS[0], "the slow model is no longer first in line");
});

test("a model that breaks while answering is not used first on the next reply", async () => {
  const broken = new Readable({ read() {} });
  broken.push(sseEvent([{ text: "Half" }]));
  setImmediate(() => broken.destroy(new Error("aborted")));
  const api = stubGemini({ replies: [{ data: broken }, stream([{ text: "Whole answer." }])] });

  await assert.rejects(reply("first question"));
  await reply("second question");

  assert.equal(api.chatCalls().at(-1)?.model, GEMINI_MODELS[1]);
});

const pdf = { name: "b.pdf", mimeType: "application/pdf", data: "BBBB" };

test("the body of a failed request is closed, whichever provider it came from", async () => {
  for (const status of [400, 503]) {
    const failures = [failure(status), ...outage(status)];
    const api = stubGemini({ compatReplies: failures.slice(0, 1), replies: failures.slice(1) });
    await assert.rejects(streamCompat("groq", "m", [], undefined, () => {}));
    await assert.rejects(reply("hi"));

    const used = failures.slice(0, api.compatCalls().length + api.chatCalls().length);
    assert.ok(used.length >= 2);
    assert.deepEqual(used.map((error) => error.response.data.destroyed), used.map(() => true), String(status));
  }
});
