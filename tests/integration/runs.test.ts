import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { append, claim, startStep } from "@/lib/engine/store";
import { textOf } from "@/lib/engine/transcript";
import type { RunEvent } from "@/lib/engine/types";
import { addPerson } from "../helpers/engine";
import { compatStream, hang, restoreGemini, sseEvent, stream, stubGemini } from "../helpers/gemini";
import { request } from "../helpers/routes";
import { eventsRequest, listen, mockRunServer, withId } from "../helpers/runsApi";

// The routes with the real engine, models and tools. Only the providers, Clerk and the network are replaced.

const { db, signInAs, background, left } = mockRunServer();
let runs: typeof import("@/app/api/runs/route");
let events: typeof import("@/app/api/runs/[id]/events/route");
let stops: typeof import("@/app/api/runs/[id]/stop/route");
let messages: typeof import("@/app/api/message/route");
let chats: typeof import("@/app/api/chat/route");

before(async () => {
  runs = await import("@/app/api/runs/route");
  events = await import("@/app/api/runs/[id]/events/route");
  stops = await import("@/app/api/runs/[id]/stop/route");
  messages = await import("@/app/api/message/route");
  chats = await import("@/app/api/chat/route");
});
beforeEach(async () => {
  await db.reset();
  await addPerson(db, "ann");
  signInAs("ann");
  left.length = 0;
});
afterEach(() => {
  restoreGemini();
  delete process.env.GROQ_API_KEY;
});
after(() => db.close());

const send = async (body: object = {}) => {
  const res = await runs.POST(request("POST", "/api/runs", { clientKey: randomUUID(), content: "Tell me about tea", ...body }));
  assert.equal(res.status, 201);
  return (await res.json()) as { runId: string; chatId: number; questionId: number };
};
const follow = async (runId: string, query = "", headers?: Record<string, string>) => listen(await events.GET(eventsRequest(runId, query, headers), withId(runId)));
const open = async (chatId: number) => (await messages.GET(request("GET", `/api/message?chatId=${chatId}`))).json();
const written = (log: RunEvent[]) => textOf(log);
const has = (text: string) => (log: RunEvent[]) => written(log).includes(text);
/** A Gemini answer that is written when the test says so. The models that are asked beside a silent one never answer. */
const slowly = () => {
  const data = new PassThrough();
  return { replies: [{ data }, hang(), hang()], say: (text: string) => data.write(sseEvent([{ text }])), finish: (text: string) => data.end(sseEvent([{ text }], "STOP")) };
};
const endOf = (log: RunEvent[]) => {
  const last = log.at(-1)!;
  assert.ok(last.type === "end", "the log ends with an end event");
  return last.data;
};

test("a reply goes on when the browser leaves, and is read on from where it left", async () => {
  const answer = slowly();
  const api = stubGemini({ replies: answer.replies, title: "Tea" });
  const { runId, chatId, questionId } = await send();
  assert.deepEqual([api.chatCalls().length, api.titleCalls().length], [0, 0], "nothing is asked before the answer is sent");
  const working = background();

  const first = await follow(runId);
  answer.say("Tea is ");
  const seen = await first.until(has("Tea is"));
  await first.leave();
  assert.deepEqual((await open(chatId)).activeRun, { id: runId, questionId });

  answer.say("a drink ");
  const again = await follow(runId, "?after=0", { "Last-Event-ID": String(seen.at(-1)!.seq) });
  await again.until(has("drink"));
  answer.finish("from leaves.");
  const log = [...seen, ...(await again.until())];
  await working;

  assert.deepEqual(log.map((e) => e.seq), log.map((_, i) => i + 1), "every event once, in order");
  const { status, message } = endOf(log);
  assert.equal(status, "done");
  assert.equal(message.content, "Tea is a drink from leaves.");
  assert.equal(written(log), message.content);
  assert.deepEqual(await (await follow(runId)).until(), log, "a refresh reads the same log");
  const opened = await open(chatId);
  assert.equal(opened.activeRun, null);
  assert.deepEqual(opened.messages.map((m: any) => [m.role, m.content]), [["user", "Tell me about tea"], ["assistant", message.content]]);
  const [listed] = await (await chats.GET(request("GET", "/api/chat"))).json();
  assert.deepEqual([listed.id, listed.title, listed.isPrivate], [chatId, "Tea", false]);
});

test("a follow-up is asked with the conversation before it", async () => {
  const api = stubGemini({ replies: [stream([{ text: "Green or black." }]), stream([{ text: "Green." }])] });
  const { chatId } = await send();
  await background();
  await send({ chatId, content: "Which is lighter?" });
  await background();

  const asked = api.chatCalls()[1].body.contents.map((c) => [c.role, c.parts.map((p) => p.text).join("")]);
  assert.deepEqual(asked, [["user", "Tell me about tea"], ["model", "Green or black."], ["user", "Which is lighter?"]]);
  assert.equal((await open(chatId)).messages.length, 4);
});

test("Stop keeps what was written and frees the chat", async () => {
  const answer = slowly();
  stubGemini({ replies: answer.replies });
  const { runId, chatId } = await send();
  const working = background();
  const reader = await follow(runId);
  answer.say("Tea is ");
  await reader.until(has("Tea is"));

  assert.equal((await stops.POST(request("POST", `/api/runs/${runId}/stop`), withId(runId))).status, 200);
  const { status, message } = endOf(await reader.until());
  await working;

  assert.deepEqual([status, message.content.trim()], ["stopped", "Tea is"]);
  assert.equal((await open(chatId)).activeRun, null);
  await send({ chatId });
});

test("Stop also ends a reply whose conversation the database never delivers", async (t) => {
  stubGemini();
  const { runId } = await send();
  const { query } = db;
  const unanswered = new Set<string>();
  db.query = ((sql: string, params?: unknown[]) => {
    const what = /RECURSIVE line/.test(sql) ? "history" : /SELECT content FROM "Message"/.test(sql) ? "question" : null;
    if (!what) return query(sql, params);
    unanswered.add(what);
    return new Promise(() => {});
  }) as typeof query;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let done = false;
    const working = background().then(() => (done = true));
    const pass = async (enough: () => boolean) => {
      for (let ms = 0; ms < 20_000 && !enough(); ms += 50) {
        t.mock.timers.tick(50);
        for (let i = 0; i < 5; i++) await new Promise(setImmediate);
      }
    };
    await pass(() => unanswered.has("history"));
    assert.deepEqual([...unanswered], ["question", "history"], "the opening search gave up and the model was asked");
    await stops.POST(request("POST", `/api/runs/${runId}/stop`), withId(runId));
    await pass(() => done);
    assert.ok(done, "the worker is free again");
    await working;
  } finally {
    db.query = query;
  }
  assert.equal((await db.query<{ status: string }>(`SELECT status FROM "Run"`))[0].status, "stopped");
});

test("Stop ends a run that no worker ever took, without asking a model", async () => {
  const api = stubGemini();
  const { runId } = await send();
  left.length = 0; // the server was lost
  await stops.POST(request("POST", `/api/runs/${runId}/stop`), withId(runId));
  await background();
  assert.equal(endOf(await (await follow(runId)).until()).status, "stopped");
  assert.equal(api.chatCalls().length, 0);
});

test("reading a run whose worker is gone continues it, also when that reader leaves", async () => {
  const answer = slowly();
  const api = stubGemini({ replies: answer.replies });
  const { runId } = await send();
  left.length = 0;
  // A worker that wrote half an answer and was lost.
  const { epoch } = (await claim(db, runId))!;
  const begun = (await startStep(db, { runId, epoch, seq: 0 }, { index: 0, kind: "model", name: "answer", input: null }, [
    { type: "step", data: { step: 0, kind: "model", name: "answer", label: "Thinking", state: "started" } },
  ]))!;
  await append(db, { runId, epoch, seq: begun.seq }, [{ type: "text", data: { step: 0, text: "Tea is a drink that people make" } }]);
  await db.query(`UPDATE "Run" SET "leaseUntil" = engine_now() - interval '1 second'`);

  const reader = await follow(runId);
  await reader.until((log) => log.some((e) => e.type === "takeover"));
  await reader.leave();
  answer.finish(" by pouring hot water over cured leaves.");
  await background();

  const log = await (await follow(runId)).until();
  assert.equal(log.filter((e) => e.type === "takeover").length, 1);
  assert.equal(endOf(log).message.content, "Tea is a drink that people make by pouring hot water over cured leaves.");
  assert.equal(written(log), endOf(log).message.content);
  const asked = api.chatCalls().map((call) => call.model);
  assert.equal(new Set(asked).size, asked.length, "one worker asked, however often the reader looked");
  assert.match(JSON.stringify(api.chatCalls()[0].body.contents), /Tea is a drink that people make/);
});

test("a page whose database stops answering is told to connect again within seconds", async (t) => {
  const { runId } = await send();
  left.length = 0;
  await claim(db, runId); // somebody works on it, so this page only reads
  const { query } = db;
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  try {
    const page = await follow(runId);
    await page.until(() => true);
    db.query = (() => new Promise(() => {})) as typeof query;
    let closed = false;
    void page.until().then(() => (closed = true));
    let waited = 0;
    for (; waited < 20_000 && !closed; waited += 50) {
      t.mock.timers.tick(50);
      for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    }
    assert.ok(closed && waited < 6000, `closed after ${waited} ms`);
  } finally {
    db.query = query;
  }
});

test("a private reply contacts only Groq, from the question to its end", async () => {
  process.env.GROQ_API_KEY = "made-up";
  const words = "What is the news today about zebras?"; // a normal chat would search first
  const api = stubGemini({ compatReplies: [compatStream("Only ", "here."), new Error("Groq is down")] });
  const { runId, chatId } = await send({ isPrivate: true, content: words });
  await background();
  assert.equal(endOf(await (await follow(runId)).until()).message.content, "Only here.");

  const second = await send({ chatId, content: words, model: "gemini-3.8-flash" });
  await background();
  assert.equal(endOf(await (await follow(second.runId)).until()).status, "failed");

  const all = Object.values(api).flatMap((calls): any[] => calls());
  assert.ok(all.length >= 2);
  assert.deepEqual([...new Set(all.map((call) => new URL(call.url ?? call).hostname))], ["api.groq.com"]);
});

test("a run is lost with its chat, and nothing comes back", async () => {
  const answer = slowly();
  stubGemini({ replies: answer.replies });
  const { runId, chatId } = await send();
  const working = background();
  const reader = await follow(runId);
  answer.say("Tea is ");
  await reader.until(has("Tea is"));

  await db.query(`DELETE FROM "Chat" WHERE id = $1`, [chatId]);
  answer.finish("a drink.");
  assert.ok((await reader.until()).every((e) => e.type !== "end"));
  await working;
  assert.deepEqual(await db.query(`SELECT 1 FROM "Message"`), []);
  assert.equal((await events.GET(eventsRequest(runId), withId(runId))).status, 404);
});
