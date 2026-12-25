import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, test } from "node:test";
import { callModel } from "../model.ts";

const signal = new AbortController().signal;
const question = [{ role: "user" as const, content: "Hi" }];
afterEach(() => delete process.env.MODEL_URL);

/** Answers one request with these pieces of a response body. */
async function modelServer(pieces: string[], status = 200) {
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    requests.push(JSON.parse(Buffer.concat(await req.toArray()).toString()));
    res.writeHead(status);
    for (const piece of pieces) {
      res.write(piece);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    res.end();
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  process.env.MODEL_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`;
  return { requests, [Symbol.asyncDispose]: async () => void server.close() };
}
const chunk = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

test("streams the words of a model server, however the bytes are cut", async () => {
  const body = chunk("Hello ") + ": comment\n\n" + chunk("there") + "data: [DONE]\n\n";
  await using server = await modelServer([body.slice(0, 20), body.slice(20, 70), body.slice(70)]);
  const tokens: string[] = [];
  assert.equal(await callModel(question, (token) => tokens.push(token), signal), "Hello there");
  assert.deepEqual(tokens, ["Hello ", "there"]);
  assert.deepEqual([server.requests[0].messages, server.requests[0].stream], [question, true]);
});

test("a complete reply is kept however the model server ends it", async () => {
  const stop = `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`;
  for (const end of ["data: [DONE]", stop, stop.trimEnd()]) {
    await using _ = await modelServer([chunk("Hello "), chunk("there"), end]);
    assert.equal(await callModel(question, () => {}, signal), "Hello there", `ended with ${end}`);
  }
});

test("a model that refuses or stops halfway is an error", async () => {
  {
    await using _ = await modelServer(["no"], 500);
    await assert.rejects(callModel(question, () => {}, signal), /500/);
  }
  await using _ = await modelServer([chunk("Hel")]);
  await assert.rejects(callModel(question, () => {}, signal), /early/);
});

test("without a model server a built-in demo model answers", async () => {
  let streamed = "";
  const text = await callModel(question, (token) => (streamed += token), signal);
  assert.ok(text.length > 20);
  assert.equal(streamed, text);
});
