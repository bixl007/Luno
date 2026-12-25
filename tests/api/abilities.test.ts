import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, mock, test } from "node:test";
import { append, claim, finishRun, finishStep, startStep } from "@/lib/engine/store";
import type { ModelOutput, ToolOutput } from "@/lib/engine/types";
import { addPerson, everything } from "../helpers/engine";
import { request } from "../helpers/routes";
import { mockRunServer, withId } from "../helpers/runsApi";

// Search, rename and pin, branches, "Restart from here", the timeline and results of code the browser ran.

const { db, signInAs, background, left } = mockRunServer();
const worked: string[] = [];
mock.module("../../src/lib/runs/deps", { exports: { work: async (runId: string) => void worked.push(runId) } });
let runs: typeof import("@/app/api/runs/route");
let steps: typeof import("@/app/api/runs/[id]/steps/route");
let results: typeof import("@/app/api/runs/[id]/steps/[index]/route");
let chats: typeof import("@/app/api/chat/route");
let chat: typeof import("@/app/api/chat/[id]/route");
let messages: typeof import("@/app/api/message/route");

before(async () => {
  runs = await import("@/app/api/runs/route");
  steps = await import("@/app/api/runs/[id]/steps/route");
  results = await import("@/app/api/runs/[id]/steps/[index]/route");
  chats = await import("@/app/api/chat/route");
  chat = await import("@/app/api/chat/[id]/route");
  messages = await import("@/app/api/message/route");
});
beforeEach(async () => {
  await db.reset();
  await addPerson(db, "ann");
  await addPerson(db, "bob");
  signInAs("ann");
  worked.length = left.length = 0;
});
after(() => db.close());

const post = (body: object) => runs.POST(request("POST", "/api/runs", { clientKey: randomUUID(), ...body }));
type Sent = { runId: string; chatId: number; questionId: number; remaining: number };
const sent = async (body: object): Promise<Sent> => {
  const res = await post(body);
  const answer = await res.json();
  assert.equal(res.status, 201, JSON.stringify(answer));
  left.length = 0; // titles and clean-up are tested elsewhere
  return answer;
};
const patch = (id: number, body: object) => chat.PATCH(request("PATCH", `/api/chat/${id}`, body), withId(String(id)));
const list = async (q = "") => (await chats.GET(request("GET", `/api/chat?q=${encodeURIComponent(q)}`))).json();
const open = async (chatId: number) => (await messages.GET(request("GET", `/api/message?chatId=${chatId}`))).json();
const timeline = (id: string) => steps.GET(request("GET", `/api/runs/${id}/steps`), withId(id));
const one = async <T = any>(sql: string, params?: unknown[]) => (await db.query<T>(sql, params))[0];
const expire = (chatId: number) => db.query(`UPDATE "Chat" SET "updatedAt" = engine_now() AT TIME ZONE 'UTC' - interval '25 hours' WHERE id = $1`, [chatId]);

const SEARCH = { id: "c1", name: "web_search", args: { query: "tea news" } };
const PAGES = [
  { title: "A", url: "https://a.com/1", excerpt: "Green tea is up." },
  { title: "B", url: "https://b.com/1", excerpt: "Black tea is down." },
];
/** Finishes a run: with a search, a model turn that asks for it, its result and the answer; otherwise with an answer alone. */
async function end(runId: string, search = false): Promise<number> {
  const claimed = (await claim(db, runId))!;
  const { epoch } = claimed;
  let { seq } = claimed;
  const at = () => ({ runId, epoch, seq });
  const step = async (index: number, kind: "model" | "tool", name: string, input: unknown, label: string, output: ModelOutput | ToolOutput) => {
    const mark = (state: "started" | "finished") => ({ type: "step" as const, data: { step: index, kind, name, label, state } });
    seq = (await startStep(db, at(), { index, kind, name, input }, [mark("started")]))!.seq;
    seq = (await finishStep(db, at(), { index, output }, [mark("finished")]))!.seq;
  };
  if (search) {
    await step(0, "model", "answer", null, "Thinking", { text: "", toolCalls: [SEARCH], model: "m", raw: { signed: true } });
    await step(1, "tool", "web_search", SEARCH, "Searching the web", { result: { query: "tea news", summary: "Green tea is up. Black tea is down.", sources: ["A", "B"] }, sources: PAGES });
    await step(2, "model", "answer", null, "Thinking", { text: "Answer", toolCalls: [], model: "m" });
  }
  seq = (await append(db, at(), [{ type: "text", data: { step: 2, text: "Answer" } }]))!.seq;
  return (await finishRun(db, at(), { status: "done", content: "Answer", sources: [], events: [] }))!.message.id;
}
const copied = async (runId: string) => db.query<any>(`SELECT index, kind, name, input, output FROM "RunStep" WHERE "runId" = $1 ORDER BY index`, [runId]);

test("search finds titles and messages of the person's living chats", async () => {
  const tea = await sent({ content: "Tell me about 100% green tea" });
  await end(tea.runId);
  const secret = await sent({ content: "a private tea", isPrivate: true });
  await sent({ content: "Coffee_beans" });
  signInAs("bob");
  await sent({ content: "tea of bob" });
  signInAs("ann");

  const ids = async (q: string) => (await list(q)).map((c: any) => c.id);
  assert.deepEqual(await ids("TEA"), [secret.chatId, tea.chatId]);
  assert.deepEqual(await ids("100%"), [tea.chatId]);
  assert.deepEqual(await ids("e_b"), [3]);
  assert.deepEqual([await ids("%"), await ids("nothing"), await ids("\0")], [[tea.chatId], [], []]);
  await expire(secret.chatId);
  assert.deepEqual(await ids("tea"), [tea.chatId]);
});

test("renaming and pinning do not count as activity, and only the owner can", async () => {
  const { chatId } = await sent({ content: "Hi" });
  await db.query(`UPDATE "Chat" SET "updatedAt" = '2026-01-01'`);
  const before = await one(`SELECT "updatedAt" FROM "Chat"`);
  assert.equal((await patch(chatId, { title: "  My  tea ", pinned: true })).status, 200);
  assert.deepEqual(await list(), [{ id: chatId, title: "My tea", isPrivate: false, pinned: true, updatedAt: "2026-01-01T00:00:00.000Z" }]);
  assert.deepEqual(await one(`SELECT "updatedAt" FROM "Chat"`), before);

  const rows = await everything(db);
  for (const bad of [{}, { title: " " }, { title: 5 }, { title: "x".repeat(101) }, { pinned: "yes" }, { leafId: "x" }]) assert.equal((await patch(chatId, bad)).status, 400, JSON.stringify(bad));
  signInAs("bob");
  assert.equal((await patch(chatId, { title: "Bob's" })).status, 404);
  signInAs(null);
  assert.equal((await patch(chatId, { title: "Nobody's" })).status, 401);
  assert.deepEqual(await everything(db), rows);
});

test("a retry adds an answer, an edit adds a question, and the chat moves between them", async () => {
  const file = { name: "a.txt", mimeType: "text/plain", data: "SGk=" };
  const first = await sent({ content: "One", attachments: [file] });
  const answer = await end(first.runId);

  const again = await sent({ retryOf: answer });
  assert.deepEqual([again.chatId, again.questionId, again.remaining], [first.chatId, first.questionId, 18]);
  const second = await end(again.runId);
  const edited = await sent({ editOf: first.questionId, content: "Two" });
  assert.notEqual(edited.questionId, first.questionId);
  const third = await end(edited.runId);

  assert.equal((await one(`SELECT count(*)::int AS n FROM "File"`)).n, 1, "the file is stored once");
  const files = await db.query<any>(`SELECT input->'fileIds' AS ids FROM "Run"`);
  assert.equal(new Set(files.map((row) => JSON.stringify(row.ids))).size, 1, "and used by all three");
  assert.equal(files[0].ids.length, 1);

  const shown = async () => (await open(first.chatId)).messages.map((m: any) => [m.id, m.content, m.siblings]);
  const questions = [first.questionId, edited.questionId];
  assert.deepEqual(await shown(), [[edited.questionId, "Two", questions], [third, "Answer", [third]]]);
  assert.deepEqual((await open(first.chatId)).messages[0].attachments, [{ name: "a.txt", mimeType: "text/plain" }]);
  assert.equal((await patch(first.chatId, { leafId: first.questionId })).status, 200);
  assert.deepEqual(await shown(), [[first.questionId, "One", questions], [second, "Answer", [answer, second]]], "the newest answer below it");
  assert.equal((await patch(first.chatId, { leafId: answer })).status, 200);
  assert.deepEqual((await shown())[1], [answer, "Answer", [answer, second]]);

  const other = await sent({ content: "Another chat" });
  assert.equal((await patch(first.chatId, { leafId: other.questionId })).status, 404, "a message of another chat");
});

test("retry, edit and restart need the person's own message or run, and are counted once", async () => {
  const mine = await sent({ content: "One" });
  const answer = await end(mine.runId, true);
  signInAs("bob");
  const rows = await everything(db);
  const fork = { runId: mine.runId, step: 2 };
  for (const body of [{ retryOf: answer }, { editOf: mine.questionId, content: "x" }, { fork }, { retryOf: 999 }]) assert.equal((await post(body)).status, 404, JSON.stringify(body));
  assert.equal((await timeline(mine.runId)).status, 404);
  signInAs("ann");
  for (const body of [{ retryOf: "x" }, { editOf: mine.questionId }, { editOf: answer, content: "x" }, { retryOf: answer, fork }, { fork: { ...fork, step: 9 } }, { fork: { ...fork, step: -1 } }, { fork: { ...fork, change: { query: "a", removeSource: 1 } } }, { fork: { ...fork, change: { query: "a" } } }, { fork: { ...fork, change: { removeSource: 3 } } }]) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await everything(db), rows);

  const clientKey = randomUUID();
  const again = await sent({ clientKey, retryOf: answer });
  const repeated = await post({ clientKey, retryOf: answer });
  assert.deepEqual([repeated.status, (await repeated.json()).runId], [200, again.runId]);
  assert.equal((await one(`SELECT count FROM "Usage" WHERE key = 'replies:ann'`)).count, 2);
  assert.equal((await post({ fork })).status, 409, "one reply at a time");
});

test("Restart from here keeps the finished steps before it, with one thing changed", async () => {
  const first = await sent({ content: "One" });
  await end(first.runId, true);
  const original = await copied(first.runId);
  const restart = async (step: number, change?: object) => {
    const run = await sent({ fork: { runId: first.runId, step, change } });
    const kept = await copied(run.runId);
    await end(run.runId);
    return { run, kept };
  };

  const same = await restart(1);
  assert.deepEqual(same.kept, original.slice(0, 1));
  assert.equal(same.run.questionId, first.questionId);
  assert.deepEqual(await one(`SELECT "forkOf", "forkStep" FROM "Run" WHERE id = $1`, [same.run.runId]), { forkOf: first.runId, forkStep: 1 });

  const { kept: [turn] } = await restart(1, { query: "coffee news" });
  assert.deepEqual(turn.output, { text: "", toolCalls: [{ ...SEARCH, args: { query: "coffee news" } }], model: "" });

  const [, search] = (await restart(2, { removeSource: 1 })).kept;
  assert.deepEqual(search.output.sources, [PAGES[1]]);
  assert.ok(!JSON.stringify(search.output).includes("Green tea"), "nothing that was read on the page is left");
  assert.match(search.output.result.summary, /Black tea is down/);

  const other = await restart(1, { question: "Something else" });
  assert.notEqual(other.run.questionId, first.questionId);
  assert.equal((await one(`SELECT content FROM "Message" WHERE id = $1`, [other.run.questionId])).content, "Something else");
  assert.deepEqual(await copied(first.runId), original, "the first run is as it was");
});

test("a private chat stays private: no research, and a branch stays in it", async () => {
  const secret = await sent({ content: "Secret", isPrivate: true });
  const answer = await end(secret.runId);
  const normal = await sent({ content: "Normal" });
  await end(normal.runId);
  for (const body of [{ content: "x", isPrivate: true }, { content: "x", chatId: secret.chatId }, { retryOf: answer }]) assert.equal((await post({ ...body, mode: "research" })).status, 400, JSON.stringify(body));

  const again = await sent({ retryOf: answer, chatId: normal.chatId });
  assert.equal(again.chatId, secret.chatId);
  assert.equal((await one(`SELECT input->'isPrivate' AS p FROM "Run" WHERE id = $1`, [again.runId])).p, true);
  await end(again.runId);
  await expire(secret.chatId);
  for (const body of [{ retryOf: answer }, { editOf: secret.questionId, content: "x" }, { fork: { runId: secret.runId, step: 0 } }]) assert.equal((await post(body)).status, 404);
  assert.equal((await patch(secret.chatId, { pinned: true })).status, 404);
  assert.equal((await timeline(secret.runId)).status, 404);
});

test("the timeline shows what each step asked and read", async () => {
  const { runId } = await sent({ content: "One" });
  await end(runId, true);
  const { seconds, steps: shown, ...rest } = await (await timeline(runId)).json();
  assert.deepEqual(rest, { status: "done", takeovers: 0, forkOf: null });
  assert.equal(typeof seconds, "number");
  assert.deepEqual(shown.map(({ seconds, ...step }: any) => (assert.equal(typeof seconds, "number"), step)), [
    { index: 0, kind: "model", name: "answer", label: "Thinking", state: "finished" },
    { index: 1, kind: "tool", name: "web_search", label: "Searching the web", state: "finished", query: "tea news", sources: PAGES.map(({ title, url }, i) => ({ n: i + 1, title, url })) },
    { index: 2, kind: "model", name: "answer", label: "Thinking", state: "finished" },
  ]);
});

test("a result of Python counts once, only from the owner, and the run goes on", async () => {
  const PNG = "iVBORw0KGgoAAAAA";
  const { runId } = await sent({ content: "Draw" });
  const { epoch } = (await claim(db, runId))!;
  const input = { id: "c1", name: "run_python", args: { code: "print(1)" } };
  await startStep(db, { runId, epoch, seq: 0 }, { index: 0, kind: "tool", name: "run_python", input }, [
    { type: "step", data: { step: 0, kind: "tool", name: "run_python", label: "Running Python", state: "waiting", input: input.args } },
  ]);
  await db.query(`UPDATE "Run" SET status = 'waiting', "leaseUntil" = engine_now() + interval '2 minutes'`);
  const result = { ok: true, stdout: "1\n", stderr: "", images: [PNG] };
  const send = (body: object, id = runId, index = "0") =>
    results.POST(request("POST", `/api/runs/${id}/steps/${index}`, body), { params: Promise.resolve({ id, index }) });

  const rows = await everything(db);
  for (const bad of [{}, { ...result, images: ["<svg>"] }, { ...result, stdout: 1 }, { ...result, images: "x" }]) assert.equal((await send(bad)).status, 400);
  assert.equal((await send({ ...result, stdout: "x".repeat(1_000_001) })).status, 413);
  assert.equal((await send(result, runId, "7")).status, 409, "no such step waits");
  assert.equal((await send(result, runId, "x")).status, 404);
  signInAs("bob");
  assert.equal((await send(result)).status, 404);
  signInAs("ann");
  assert.deepEqual(await everything(db), rows);

  const answers = await Promise.all([send(result), send({ ...result, stdout: "2" })]);
  assert.deepEqual(answers.map((res) => res.status), [200, 200]);
  const kept = (await copied(runId))[0].output.result.stdout;
  assert.equal((await send({ ...result, stdout: "3" })).status, 200, "sent again because the answer was lost");
  assert.equal((await copied(runId))[0].output.result.stdout, kept);
  await background();
  assert.equal(new Set(worked).size, 1);
  const [step] = (await (await timeline(runId)).json()).steps;
  assert.deepEqual([step.code, step.output, step.state], ["print(1)", { stdout: kept, stderr: "", images: [PNG] }, "finished"]);
  assert.equal(step.label, "Running Python");
  const { output } = (await copied(runId))[0];
  assert.ok(!JSON.stringify(output.result).includes(PNG), "the model does not read the picture");
});
