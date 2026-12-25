import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import axios from "axios";
import { load, mark, parseLimit, plan, run, summary, type Options, type Question } from "../../../quality/runner";
import { compatStream, compatToolStream, failure, stream, stubGemini } from "../../helpers/gemini";

const GROQ = "qwen/qwen3.8-27b";
const KEYS = ["GROQ_API_KEY", "OPENROUTER_API_KEY", "BOT_API"];
const question = (id: string, more: Partial<Question> = {}): Question => ({ id, area: "maths", prompt: `Explain ${id}`, checklist: ["One?", "Two?", "Three?"], ...more });
const questions = ["a", "b", "c", "d", "e"].map((id) => question(id));

let folder: string;
let lines: string[];
const options = (more: Partial<Options> = {}): Options => ({
  questions, results: join(folder, "results.json"), limit: parseLimit("100"), pauseMs: 0, commit: "abc123", yes: true, log: (line) => lines.push(line), ...more,
});
const saved = () => Object.keys(load(join(folder, "results.json")).answers);

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "quality-"));
  lines = [];
  process.env.GROQ_API_KEY = "k";
  // Web search and the weather tool use GET: nothing may leave this machine.
  mock.method(axios, "get", async () => { throw new Error("offline"); });
});
afterEach(() => {
  mock.restoreAll();
  for (const key of KEYS) delete process.env[key];
  rmSync(folder, { recursive: true, force: true });
});

const answers = (n: number) => Array.from({ length: n }, (_, i) => compatStream(`Answer ${i + 1}.`));

test("each answer is saved with its model, time and commit", async () => {
  const api = stubGemini({ compatReplies: answers(5) });

  await run(options());

  assert.equal(api.compatCalls().length, 5);
  const results = load(join(folder, "results.json"));
  const a = results.answers.a;
  assert.equal(a.answer, "Answer 1.");
  assert.equal(a.model, GROQ);
  assert.equal(a.commit, "abc123");
  assert.ok(a.ms >= 0 && !Number.isNaN(Date.parse(a.askedAt)));
  assert.deepEqual(a.sources, []);
  assert.deepEqual(Object.values(results.usage)[0], { groq: 5 });
});

test("the sources of a search are saved with the answer", async () => {
  stubGemini({ compatReplies: [compatToolStream("gravity"), compatStream("It pulls.")], wiki: { query: { pages: { 1: { title: "Gravity", extract: "Gravity pulls.", index: 1 } } } } });

  await run(options({ questions: [question("a", { prompt: "Explain gravity" })] }));

  const a = load(join(folder, "results.json")).answers.a;
  assert.deepEqual(a.sources.map(({ title, url }: { title: string; url: string }) => ({ title, url })), [{ title: "Gravity", url: "https://en.wikipedia.org/wiki/Gravity" }]);
  assert.deepEqual(a.tools, [{ name: "web_search", failed: false }]);
});

test("every tool the model is offered can be called, and Python only says that it cannot run here", async () => {
  const wiki = { query: { pages: { 1: { title: "Gravity", extract: "Gravity pulls.", index: 1 } } } };
  const api = stubGemini({ wiki, compatReplies: [compatToolStream("print(6*7)", { name: "run_python", argument: "code" }), compatStream("42."), compatToolStream("gravity"), compatStream("It pulls [1].")] });

  await run(options({ questions: [question("a"), question("b")] }));

  const { a, b } = load(join(folder, "results.json")).answers;
  assert.equal(a.answer, "42.");
  assert.deepEqual(a.tools, [{ name: "run_python", failed: true }]);
  assert.match(JSON.stringify(api.compatCalls()[1]), /The code could not be run/);
  assert.equal((b.sources[0] as { n?: number }).n, 1, "sources are saved with their numbers");
});

test("a stopped pass goes on where it stopped, and a finished one asks nothing", async () => {
  const first = stubGemini({ compatReplies: answers(5) });
  let done = 0;
  await run(options({ stop: () => done++ === 2 }));
  assert.deepEqual(saved(), ["a", "b"]);
  assert.equal(first.compatCalls().length, 2);

  mock.restoreAll();
  mock.method(axios, "get", async () => { throw new Error("offline"); });
  const second = stubGemini({ compatReplies: answers(3) });
  await run(options());
  await run(options());
  assert.equal(second.compatCalls().length, 3);
  assert.deepEqual(saved(), ["a", "b", "c", "d", "e"]);
});

test("a question that was changed since its answer is asked again", async () => {
  stubGemini({ compatReplies: answers(2) });
  await run(options({ questions: [questions[0]] }));
  await run(options({ questions: [question("a", { prompt: "Explain something else" })] }));
  assert.equal(load(join(folder, "results.json")).answers.a.answer, "Answer 2.");
});

test("a failing provider saves no answer, and the pass stops after three failures in a row", async () => {
  const api = stubGemini({ compatReplies: Array.from({ length: 9 }, () => failure(500)) });

  await run(options());

  assert.deepEqual(saved(), []);
  assert.equal(api.compatCalls().length, 9); // the engine tries each question three times
  assert.equal(lines.filter((line) => line.endsWith("failed, nothing saved")).length, 3);
  assert.match(lines.join("\n"), /3 failures in a row/);
  // Those that failed go to the back, so that they cannot keep the others from being asked.
  assert.deepEqual(plan(options()).pending.map((q) => q.id), ["d", "e", "a", "b", "c"]);
});

test("a day's limit is never passed, not even by a second start on the same day", async () => {
  const api = stubGemini({ compatReplies: answers(5) });

  await run(options({ limit: parseLimit("groq=2") }));
  await run(options({ limit: parseLimit("groq=2") }));

  assert.equal(api.compatCalls().length, 2);
  assert.deepEqual(saved(), ["a", "b"]);
  await run(options({ limit: parseLimit("groq=3"), today: () => "2099-01-01" }));
  assert.equal(api.compatCalls().length, 5);
});

test("an answer that needed a request over the limit is not saved, and no other provider is asked instead", async () => {
  process.env.BOT_API = "k";
  const api = stubGemini({ compatReplies: [compatToolStream("x")], replies: [stream([{ text: "From Gemini." }])] });

  await run(options({ limit: parseLimit("groq=1,gemini=5") }));

  assert.equal(api.compatCalls().length, 1);
  assert.equal(api.chatCalls().length, 0);
  assert.deepEqual(saved(), []);
  assert.match(lines.join("\n"), /limit/i);
});

test("the plan counts requests per provider and leaves out what the keys cannot answer, asking nothing", () => {
  const api = stubGemini();
  const withPdf = [...questions, question("p", { files: ["invoice.pdf"] })];

  const planned = plan(options({ questions: withPdf }));

  assert.deepEqual(planned.byProvider, { groq: 5 });
  assert.deepEqual(planned.cannot.map((q) => q.id), ["p"]);
  assert.equal(api.compatCalls().length + api.chatCalls().length, 0);
});

test("without --yes nothing is asked", async () => {
  const api = stubGemini({ compatReplies: answers(5) });
  await run(options({ yes: false }));
  assert.equal(api.compatCalls().length + api.chatCalls().length, 0);
  assert.match(lines.join("\n"), /5 to ask[^]*--yes/);
});

test("a limit that is not a number is refused", () => {
  for (const text of [undefined, "", "lots", "groq=", "grok=5", "-1"]) assert.throws(() => parseLimit(text), String(text));
});

test("nothing is scored until a person has marked it, and only what they marked counts", async () => {
  stubGemini({ compatReplies: [compatStream("Red \u001b[31mtext"), ...answers(2)] });
  await run(options({ questions: [question("a"), question("b"), question("w", { area: "writing" })] }));
  const file = join(folder, "results.json");
  assert.match(summary(load(file), 100), /0 of 100 questions marked/);
  assert.doesNotMatch(summary(load(file), 100), /%/);

  const shown: string[] = [];
  // a: yes, yes, no. b: left for later. w: no, no, no.
  const typed = ["y", "y", "maybe", "n", "s", "n", "n", "n"];
  await mark(file, async () => typed.shift() ?? "q", (line) => shown.push(line));

  assert.ok(!shown.join("\n").includes("\u001b"), "control characters of an answer must not reach the terminal");
  const report = summary(load(file), 100);
  assert.match(report, /2 of 100 questions marked/);
  assert.match(report, /maths\s+1 marked, 1 not yet\s+2 of 3 points \(67%\)/);
  assert.match(report, /writing\s+1 marked, 0 not yet\s+0 of 3 points \(0%\)/);
  assert.match(report, /Weak areas \(under 70% of points\): writing \(0%\), maths \(67%\)/);
});

test("a results file that cannot be read is left as it is", async () => {
  const file = join(folder, "results.json");
  writeFileSync(file, "{ half");
  const api = stubGemini({ compatReplies: answers(1) });
  await assert.rejects(run(options()));
  assert.equal(readFileSync(file, "utf8"), "{ half");
  assert.equal(api.compatCalls().length + api.chatCalls().length, 0);
});
