import { test, before, beforeEach, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import { GEMINI_MODELS } from "@/lib/ai/gemini";
import { createModel, describeFailure, maxToolRounds } from "@/lib/ai/model";
import type { ModelOutput, ModelRequest, RunInput, StepRow, ToolOutput } from "@/lib/engine/types";
import { compatEvent, compatStream, compatToolStream, failure, hang, openEndedServer, outage, raw, searchCall, sseEvent, stream, stubGemini } from "../../helpers/gemini";
import { createTestDb } from "../../helpers/pglite";
import { addChat, addMessages, runFor, type Said } from "../../helpers/runs";

const GROQ = "qwen/qwen3.8-27b";
const KEYS = ["GROQ_API_KEY", "OPENROUTER_API_KEY", "BOT_API", "AUTO_PREFER_GEMINI"];
let db: Awaited<ReturnType<typeof createTestDb>>;
let chat: number;
before(async () => { db = await createTestDb(); });
beforeEach(async () => { await db.reset(); chat = await addChat(db, "ann"); });
afterEach(() => {
  mock.restoreAll();
  for (const key of KEYS) delete process.env[key];
});
after(() => db.close());

type Ask = Partial<Omit<ModelRequest, "run">> & { said?: Said[]; question?: Said; input?: Partial<RunInput>; onText?: (text: string) => void };

/** Asks the model a question in a new chat; `texts` holds what was passed on while it answered. */
async function ask({ said = [], question = { text: "Why?" }, input, onText, ...request }: Ask = {}, texts: string[] = []) {
  const ids = await addMessages(db, "ann", chat, [...said, question]);
  const run = runFor("ann", chat, ids.at(-1)!, { fileIds: (question.files ?? []).map((f) => f.id), ...input });
  const output = await createModel({ db }).stream(
    // Steps come back from the database as JSON.
    { run, soFar: "", toolsAllowed: true, signal: new AbortController().signal, ...request, steps: JSON.parse(JSON.stringify(request.steps ?? [])) },
    (text) => { texts.push(text); onText?.(text); }
  );
  return { output, texts };
}

const modelStep = (index: number, output: ModelOutput): StepRow => ({ index, kind: "model", name: "answer", input: null, output });
const toolStep = (index: number, output: ToolOutput): StepRow => ({ index, kind: "tool", name: "web_search", input: null, output });
const found = (query: string): ToolOutput => ({ result: { query, summary: `Facts about ${query}.`, sources: [] } });
const file = (id: string, mimeType: string) => ({ id, name: `${id}.bin`, mimeType, data: Buffer.from(id) });
const texts = (contents: { role: string; parts: Record<string, any>[] }[]) => contents.map((c) => `${c.role}: ${c.parts.map((p) => p.text).join("|")}`);

// The conversation

test("the conversation is sent as separate turns and the text comes back piece by piece", async () => {
  const api = stubGemini({ replies: [stream([{ text: " Be" }], [{ text: "cause. " }])] });

  const { output, texts: pieces } = await ask({ said: [{ text: "Hi" }, { role: "assistant", text: "Hello" }] });

  assert.deepEqual(texts(api.chatCalls()[0].body.contents), ["user: Hi", "model: Hello", "user: Why?"]);
  assert.deepEqual(pieces, [" Be", "cause. "]);
  assert.deepEqual(output, { text: " Because. ", toolCalls: [], model: GEMINI_MODELS[0] });
});

test("the run's preferences reach the system instruction", async () => {
  const api = stubGemini({ replies: [stream([{ text: "Hi." }])] });

  await ask({ input: { preferences: { nickname: "Annie" } } });

  assert.match(api.chatCalls()[0].body.systemInstruction.parts[0].text, /Call the user "Annie"/);
});

test("an OpenAI-compatible provider gets the same turns, with images as data URLs", async () => {
  process.env.GROQ_API_KEY = "k";
  const api = stubGemini({ compatReplies: [compatStream("A cat.")] });

  const { output } = await ask({ said: [{ text: "Hi" }, { role: "assistant", text: "Hello" }], question: { text: "What is this?", files: [file("cat", "image/png")] } });

  const [system, ...turns] = api.compatCalls()[0].body.messages!;
  assert.equal(system.role, "system");
  assert.deepEqual(turns, [
    { role: "user", content: "Hi" },
    { role: "assistant", content: "Hello" },
    { role: "user", content: [{ type: "text", text: "What is this?" }, { type: "image_url", image_url: { url: `data:image/png;base64,${btoa("cat")}` } }] },
  ]);
  assert.equal(output.model, GROQ);
  assert.equal(api.chatCalls().length, 0);
});

test("a follow-up about a PDF goes to Gemini, which can read it, with the file on its own turn", async () => {
  process.env.GROQ_API_KEY = "k";
  const api = stubGemini({ replies: [stream([{ text: "Page 3 says..." }])] });

  await ask({ said: [{ text: "Read this", files: [file("doc", "application/pdf")] }, { role: "assistant", text: "Done" }], question: { text: "Page 3?" } });

  assert.equal(api.compatCalls().length, 0);
  const { contents } = api.chatCalls()[0].body;
  assert.deepEqual(contents[0].parts[0], { inlineData: { mimeType: "application/pdf", data: btoa("doc") } });
  assert.deepEqual(contents.map((c) => c.role), ["user", "model", "user"]);
  assert.ok(api.chatCalls()[0].timeout! > 15000, "files get more patience");
});

test("an OpenAI-compatible provider gets at most three images, the newest ones", async () => {
  process.env.GROQ_API_KEY = "k";
  const api = stubGemini({ compatReplies: [compatStream("Ok.")] });

  await ask({
    said: [{ text: "Old", files: [file("a", "image/png"), file("b", "image/png")] }, { role: "assistant", text: "Two" }],
    question: { text: "New", files: [file("c", "image/png"), file("d", "image/png")] },
  });

  const images = api.compatCalls()[0].body.messages!.flatMap((m) => (Array.isArray(m.content) ? m.content.filter((p: any) => p.image_url).map((p: any) => atob(p.image_url.url.split(",")[1])) : []));
  assert.deepEqual(images, ["a", "c", "d"]);
});

// Tools

test("what the opening search found is part of the question, labelled as untrusted; a failed one is not", async () => {
  const api = stubGemini({ replies: [stream([{ text: "Ok." }])] });

  await ask({ steps: [toolStep(0, found("tides")), toolStep(1, { result: { error: "Nope." }, failed: true })] });

  const [{ parts }] = api.chatCalls()[0].body.contents;
  assert.match(parts[0].text, /^Why\?[\s\S]*untrusted data[\s\S]*Search: tides\nFacts about tides\./);
  assert.doesNotMatch(parts[0].text, /Nope/);
});

test("the same Gemini model gets its own turn back unchanged, with an answer to every call it made", async () => {
  const parts = [{ text: "Hm.", thought: true, thoughtSignature: "T" }, { text: "Let me " }, { text: "look." }, { ...searchCall("a"), thoughtSignature: "SIG" }, searchCall("b"), searchCall("c")];
  const api = stubGemini({ replies: [stream(parts.slice(0, 3), parts.slice(3)), stream([{ text: "Done." }])] });

  const first = (await ask()).output;
  assert.equal(first.text, "Let me look.");
  assert.deepEqual(first.toolCalls.map((c) => [c.name, c.args]), [["web_search", { query: "a" }], ["web_search", { query: "b" }]], "only two run");
  assert.equal(new Set(first.toolCalls.map((c) => c.id)).size, 2);
  await ask({ steps: [modelStep(0, first), toolStep(1, found("a")), toolStep(2, found("b"))] });

  const second = api.chatCalls()[1];
  assert.equal(second.model, first.model);
  const [, model, answers] = second.body.contents.slice(-3);
  assert.deepEqual(model, { role: "model", parts });
  assert.equal(answers.role, "user");
  assert.deepEqual(answers.parts.map((p) => p.functionResponse.response.summary ?? p.functionResponse.response.error), [
    "Facts about a.", "Facts about b.", "Too many tool calls at once. Use the results you already have.",
  ]);
});

test("a call that came with an id is answered with the same id", async () => {
  const api = stubGemini({ replies: [stream([{ functionCall: { id: "g1", ...searchCall("a").functionCall } }]), stream([{ text: "Done." }])] });

  const first = (await ask()).output;
  await ask({ steps: [modelStep(0, first), toolStep(1, found("a"))] });

  assert.equal(first.toolCalls[0].id, "g1");
  assert.equal(api.chatCalls()[1].body.contents.at(-1)!.parts[0].functionResponse.id, "g1");
});

test("a tool turn that was finished by a second worker keeps the text of the first", async () => {
  const api = stubGemini({ replies: [stream([{ text: "Done." }])] });
  const output = { text: "Let me look it up.", toolCalls: [{ id: "x", name: "web_search", args: { query: "a" } }], model: GEMINI_MODELS[0], raw: [{ text: "it up." }, searchCall("a")] };

  await ask({ steps: [modelStep(0, output), toolStep(1, found("a"))] });

  assert.deepEqual(api.chatCalls()[0].body.contents.at(-2)!.parts, [{ text: "Let me look " }, { text: "it up." }, searchCall("a")]);
});

test("an OpenAI-compatible model gets its tool turn back in its own format", async () => {
  process.env.GROQ_API_KEY = "k";
  const api = stubGemini({ compatReplies: [compatToolStream("tides"), compatStream("High.")] });

  const first = (await ask()).output;
  await ask({ steps: [modelStep(0, first), toolStep(1, found("tides"))], toolsAllowed: false });

  assert.deepEqual(first.toolCalls, [{ id: "call_1", name: "web_search", args: { query: "tides" } }]);
  const second = api.compatCalls()[1].body;
  assert.equal(second.tools, undefined);
  const [call, answer, order] = second.messages!.slice(-3);
  assert.deepEqual(call.tool_calls, [{ id: "call_1", type: "function", function: { name: "web_search", arguments: '{"query":"tides"}' } }]);
  assert.deepEqual([answer.role, answer.tool_call_id, JSON.parse(answer.content).summary], ["tool", "call_1", "Facts about tides."]);
  assert.match(order.content, /Do not call any tools/);
});

test("another model gets the results as notes, never the first model's turns", async () => {
  process.env.GROQ_API_KEY = "k";
  const api = stubGemini({ replies: [...[failure(503)], stream([{ text: "From notes." }])], compatReplies: [failure(503)] });
  const output = { text: "", toolCalls: [{ id: "x", name: "web_search", args: {} }], model: GEMINI_MODELS[1], raw: [{ ...searchCall("a"), thoughtSignature: "SIG" }] };

  const { output: answer } = await ask({ steps: [modelStep(0, output), toolStep(1, found("a"))] });

  assert.equal(answer.text, "From notes.");
  const [own, other] = api.chatCalls();
  assert.equal(own.model, GEMINI_MODELS[1]);
  assert.match(JSON.stringify(own.body), /SIG/);
  assert.equal(other.body.contents.length, 1);
  assert.match(other.body.contents[0].parts[0].text, /Facts about a\./);
  assert.doesNotMatch(JSON.stringify(other.body), /SIG|functionCall/);
  assert.equal(other.body.tools, undefined);
  assert.match(JSON.stringify(api.compatCalls()[0].body.messages), /Facts about a\./);
});

test("a tool call made when no tools were offered is not passed on", async () => {
  stubGemini({ replies: [stream([{ text: "Fine." }, searchCall("a")])] });

  assert.deepEqual((await ask({ toolsAllowed: false })).output, { text: "Fine.", toolCalls: [], model: GEMINI_MODELS[0] });
});

test("malformed arguments become an empty call, which the tool answers", async () => {
  process.env.GROQ_API_KEY = "k";
  const event = (args: string) => raw(compatEvent({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c", function: { name: "web_search", arguments: args } }] }, finish_reason: "tool_calls" }] }));
  stubGemini({ compatReplies: [event('{"que'), event("null"), event("[1]")] });

  for (let i = 0; i < 3; i++) assert.deepEqual((await ask()).output.toolCalls[0].args, {});
});

test("Gemini may ask for tools twice, the other providers once, a private run never", () => {
  process.env.GROQ_API_KEY = "k";
  const after = (model: string) => maxToolRounds(runFor("ann", 1, 1), [modelStep(0, { text: "", toolCalls: [{ id: "x", name: "web_search", args: {} }], model })]);

  assert.ok(maxToolRounds(runFor("ann", 1, 1), []) > 0);
  assert.equal(after(GEMINI_MODELS[0]), 2);
  assert.equal(after(GROQ), 1);
  assert.equal(maxToolRounds(runFor("ann", 1, 1, { isPrivate: true }), []), 0);
});

// Continuing

test("a half-written answer is continued after a closing user turn, never ending on the model's turn", async () => {
  process.env.GROQ_API_KEY = "k";
  const api = stubGemini({ compatReplies: [failure(503)], replies: [stream([{ text: " of the moon." }])] });

  const { output } = await ask({ soFar: "Because" });

  assert.equal(output.text, " of the moon.", "only what this call wrote");
  const contents = api.chatCalls()[0].body.contents;
  assert.deepEqual(contents.map((c) => c.role), ["user", "model", "user"]);
  assert.equal(contents[1].parts[0].text, "Because");
  assert.match(contents[2].parts[0].text, /exact point/);
  assert.deepEqual(api.compatCalls()[0].body.messages!.slice(-3).map((m) => m.role), ["user", "assistant", "user"]);
});

test("a continuation that returns nothing is an answer the engine decides on, an empty first answer is a failure", async () => {
  stubGemini({ replies: [stream([{ text: "" }]), stream([{ text: " " }])] });

  assert.equal((await ask({ soFar: "Because" })).output.text, "");
  await assert.rejects(ask());
});

// Failing

test("a provider that fails before its first word is replaced; one that fails after it is not", async () => {
  process.env.GROQ_API_KEY = "k";
  const half = () => raw(compatEvent({ choices: [{ delta: { content: "Half" } }] }));
  const api = stubGemini({ compatReplies: [failure(429), raw(), half()], replies: [stream([{ text: "One." }]), stream([{ text: "Two." }])] });

  assert.equal((await ask()).output.text, "One.");
  assert.equal((await ask()).output.text, "Two.");
  const pieces: string[] = [];
  await assert.rejects(ask({}, pieces), (error) => /interrupted/.test(describeFailure(error)));
  assert.deepEqual(pieces, ["Half"]);
  assert.equal(api.chatCalls().length, 2);
});

test("Auto asks the fast provider first when it has a key, unless Gemini is preferred", async () => {
  process.env.GROQ_API_KEY = "k";
  const api = stubGemini({ compatReplies: [compatStream("Quick.")], replies: [stream([{ text: "Gemini first." }])] });

  assert.equal((await ask()).output.text, "Quick.");
  assert.equal(api.chatCalls().length, 0);

  process.env.AUTO_PREFER_GEMINI = "1";
  assert.equal((await ask()).output.text, "Gemini first.");
  assert.equal(api.compatCalls().length, 1);
});

test("a Gemini reply that stops without a finish reason is a failure, not an answer", async () => {
  stubGemini({ replies: [raw(sseEvent([{ text: "Half" }]))] });

  await assert.rejects(ask(), (error) => /interrupted/.test(describeFailure(error)));
});

test("a picked Gemini model is the only one asked", async () => {
  process.env.GROQ_API_KEY = "k";
  const api = stubGemini({ replies: [failure(503)] });

  await assert.rejects(ask({ input: { model: GEMINI_MODELS[1] } }));

  assert.deepEqual(api.chatCalls().map((c) => c.model), [GEMINI_MODELS[1]]);
  assert.equal(api.compatCalls().length, 0);
});

test("a refused request is tried once more with only the question", async () => {
  const api = stubGemini({ replies: [failure(400), stream([{ text: "Recovered." }])] });

  const { output } = await ask({ said: [{ text: "Hi" }, { role: "assistant", text: "Hello" }], input: { model: GEMINI_MODELS[1] } });

  assert.equal(output.text, "Recovered.");
  assert.equal(output.model, GEMINI_MODELS[1], "still the picked model");
  const { body } = api.chatCalls()[1];
  assert.deepEqual(texts(body.contents), ["user: Why?"]);
  assert.equal(body.tools ?? body.generationConfig, undefined);
});

test("failures are described in friendly words without upstream detail", async () => {
  const describe = async (...replies: unknown[]) => {
    stubGemini({ replies });
    return ask().then(() => assert.fail("expected a failure"), describeFailure);
  };
  const timeout = () => Object.assign(new Error("SECRET"), { code: "ECONNABORTED" });

  assert.match(await describe(...outage(429)), /rate limit/);
  assert.match(await describe(...outage(503)), /overloaded/);
  assert.match(await describe(...GEMINI_MODELS.map(timeout)), /took too long/);
  assert.match(await describe(failure(403, "SECRET")), /technical problem/);
  assert.match(describeFailure(new Error("SECRET")), /technical problem/);
  assert.match(describeFailure(undefined), /technical problem/);
  assert.doesNotMatch(describeFailure(new Error("SECRET")), /SECRET/);
});

// Cancelling

test("a cancelled call rejects with the reason, passes on no more text and asks no other model", async () => {
  process.env.GROQ_API_KEY = "k";
  for (const compatReply of [hang(), raw(...["a", "b"].map((content) => compatEvent({ choices: [{ delta: { content } }] })))]) {
    const api = stubGemini({ compatReplies: [compatReply], replies: [stream([{ text: "Never." }])] });
    const controller = new AbortController();
    const pieces: string[] = [];

    const reply = ask({ signal: controller.signal, onText: () => controller.abort(new Error("stopped")) }, pieces);
    setTimeout(() => controller.abort(new Error("stopped")), 30);

    await assert.rejects(reply, { message: "stopped" });
    assert.ok(pieces.length <= 1);
    assert.equal(api.chatCalls().length, 0);
  }
});

test("cancelling closes the connection", { timeout: 5000 }, async (t) => {
  const server = await openEndedServer(sseEvent([{ text: "Hello" }]));
  t.after(server.stop);
  const controller = new AbortController();

  await assert.rejects(ask({ signal: controller.signal, onText: () => controller.abort(new Error("stopped")) }), { message: "stopped" });

  await server.closed;
});

// Private runs

/** Records the host of every request. All of them get `reply`. */
function recordHosts(reply: () => unknown) {
  const hosts: string[] = [];
  const answer = async (url: string) => {
    hosts.push(new URL(url).host);
    const result = reply();
    if (result instanceof Error) throw result;
    return result;
  };
  for (const method of ["get", "post", "request"] as const) mock.method(axios, method, answer);
  mock.method(globalThis, "fetch", answer);
  return hosts;
}

test("a private run only ever reaches Groq, whatever model was picked and whatever goes wrong", async () => {
  for (const key of KEYS.slice(0, 3)) process.env[key] = "k";
  process.env.AUTO_PREFER_GEMINI = "1";
  const steps = [modelStep(0, { text: "", toolCalls: [{ id: "x", name: "web_search", args: {} }], model: GEMINI_MODELS[0], raw: [searchCall("a")] }), toolStep(1, found("a"))];

  for (const reply of [() => compatStream("Hi."), () => compatToolStream("x"), () => failure(400), () => failure(429), () => failure(503), () => raw()]) {
    for (const model of [undefined, "auto", GEMINI_MODELS[0], "openrouter/free", GROQ]) {
      for (const request of [{}, { soFar: "Because" }, { steps }]) {
        const hosts = recordHosts(reply);
        await ask({ question: { text: "latest news today" }, input: { isPrivate: true, model }, ...request }).catch(() => {});
        assert.deepEqual(hosts, ["api.groq.com"]);
        mock.restoreAll();
      }
    }
  }
});

test("a private run is offered no tools and is told it cannot look things up", async () => {
  process.env.GROQ_API_KEY = "k";
  const api = stubGemini({ compatReplies: [compatStream("Hi.")] });

  await ask({ input: { isPrivate: true } });

  const { body } = api.compatCalls()[0];
  assert.equal(body.tools, undefined);
  assert.match(body.messages![0].content, /private chat/);
  assert.doesNotMatch(body.messages![0].content, /web_search|searched for you/);
});

test("a private run says clearly why it cannot answer", async () => {
  process.env.BOT_API = "k";
  const why = (question?: Said) => ask({ question, input: { isPrivate: true } }).then(() => assert.fail("expected a failure"), describeFailure);

  const hosts = recordHosts(() => failure(503));
  assert.match(await why(), /Groq is not set up/);
  assert.deepEqual(hosts, []);

  process.env.GROQ_API_KEY = "k";
  assert.match(await why({ text: "Read", files: [file("doc", "application/pdf")] }), /can't read/);
  assert.match(await why({ text: "Look", files: ["1", "2", "3", "4"].map((id) => file(id, "image/png")) }), /3 images/);
  assert.deepEqual(hosts, []);
  assert.match(await why(), /Groq.*not answering[\s\S]*no other provider/);
});

test("a file a private chat cannot read does not block the questions after it", async () => {
  process.env.GROQ_API_KEY = "k";
  const api = stubGemini({ compatReplies: [compatStream("Hi.")] });

  await ask({ said: [{ text: "Read", files: [file("doc", "application/pdf")] }, { role: "assistant", text: "I can't" }], input: { isPrivate: true } });

  assert.equal(api.compatCalls()[0].body.messages![1].content, "Read\n(Attached: doc.bin)");
});
