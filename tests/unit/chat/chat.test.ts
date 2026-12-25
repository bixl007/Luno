import { test, before, beforeEach, afterEach, after, mock } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import React, { act, createElement } from "react";
import type { Root } from "react-dom/client";
import type { ModelOption } from "@/lib/ai/models";
import type { RunEventBody } from "@/lib/engine/types";
import { DEFAULT_PREFERENCES } from "@/lib/preferences";

const { window } = new JSDOM("<!doctype html><body></body>", { url: "http://localhost/dashboard", pretendToBeVisual: true });
const { document } = window;

type Call = { url: string; method: string; body: any };
type Answer = { status: number; body?: unknown };

let createRoot: typeof import("react-dom/client").createRoot;
let Chat: typeof import("@/components/chat/Chat").default;
let ThemeProvider: typeof import("@/components/theme/ThemeProvider").ThemeProvider;
let root: Root;
let calls: Call[];
/** What the server answers; a test replaces the routes it cares about. */
let server: Record<string, (call: Call) => Answer | Promise<Answer>>;
let tokenRefreshes: number;
let streams: FakeEventSource[];

class FakeEventSource {
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { lastEventId: string; data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  private seq = 0;
  constructor(readonly url: string) { streams.push(this); }
  close() { this.readyState = 2; }
  send(event: RunEventBody) { this.onmessage?.({ lastEventId: String(++this.seq), data: JSON.stringify(event) }); }
}

const MODELS: ModelOption[] = [
  { id: "auto", label: "Auto", provider: "auto", note: "" },
  { id: "gemini-x", label: "Gemini X", provider: "gemini", note: "" },
  { id: "groq-a", label: "Groq A", provider: "groq", note: "" },
  { id: "groq-b", label: "Groq B", provider: "groq", note: "" },
];
const user = { id: "user_1", firstName: "Asha" };

before(async () => {
  mock.module("@clerk/nextjs", {
    namedExports: {
      useUser: () => ({ user }),
      useClerk: () => ({ signOut: async () => {} }),
      useAuth: () => ({ getToken: async () => { tokenRefreshes++; return "token"; } }),
      UserButton: () => null,
    },
  });
  mock.module("next/navigation", { namedExports: { useRouter: () => ({ refresh() {} }) } });
  window.matchMedia = ((query: string) => ({ matches: query.includes("reduced-motion"), addEventListener() {}, removeEventListener() {} })) as never;
  window.HTMLElement.prototype.scrollTo = () => {};
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  // tsx compiles the components' JSX to `React.createElement`.
  Object.assign(globalThis, { React, window, document, localStorage: window.localStorage, matchMedia: window.matchMedia, MutationObserver: window.MutationObserver, EventSource: FakeEventSource, IS_REACT_ACT_ENVIRONMENT: true });
  // Loaded after `window` exists: React decides then how to listen for typing.
  ({ createRoot } = await import("react-dom/client"));
  ({ default: Chat } = await import("@/components/chat/Chat"));
  ({ ThemeProvider } = await import("@/components/theme/ThemeProvider"));
});

const realFetch = globalThis.fetch;
beforeEach(() => {
  calls = []; streams = []; tokenRefreshes = 0;
  window.history.replaceState(null, "", "/dashboard");
  server = {
    "GET /api/chat": () => ({ status: 200, body: [{ id: 1, title: "First", isPrivate: false }, { id: 2, title: "Second", isPrivate: false }] }),
    "GET /api/preferences": () => ({ status: 404 }),
    "GET /api/message": () => ({ status: 200, body: { messages: [], activeRun: null, isPrivate: false } }),
    "POST /api/runs": ({ body }) => ({ status: 201, body: { runId: "run-1", chatId: body.chatId ?? 7, questionId: 70, title: "New one", remaining: 19 } }),
    "POST /api/runs/run-1/stop": () => ({ status: 200, body: {} }),
  };
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, "http://localhost");
    const call: Call = { url: input, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const { status, body } = await server[`${call.method} ${url.pathname}`](call);
    return new Response(JSON.stringify(body ?? null), { status });
  }) as never;
  document.body.innerHTML = "<div id=root></div>";
  root = createRoot(document.getElementById("root")!);
});
afterEach(async () => {
  await act(async () => root.unmount());
  globalThis.fetch = realFetch;
});
after(() => window.close());

const open = () => act(async () => root.render(createElement(ThemeProvider, null, createElement(Chat, { models: MODELS }))));
const later = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
const box = () => document.querySelector("textarea")!;
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent!.trim()) === label)!;
const click = (label: string) => act(async () => { assert.ok(button(label), `no button "${label}"`); button(label).click(); });
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(box(), value);
  box().dispatchEvent(new window.Event("input", { bubbles: true }));
});
const emit = async (event: RunEventBody, stream = streams.at(-1)!) => {
  await act(async () => stream.send(event));
  await later(80);
};
const talk = () => document.querySelector("main")!.textContent!;
const sends = () => calls.filter((c) => c.method === "POST" && c.url === "/api/runs");
const text = (value: string): RunEventBody => ({ type: "text", data: { step: 0, text: value } });
const end = (content: string, over: object = {}): RunEventBody => ({
  type: "end",
  data: { status: "done", message: { id: 71, chatId: 7, role: "assistant", content, createdAt: "2026-12-25T00:00:00Z", parentId: 70, runId: "run-1", sources: null, ...over } },
});
const count = (part: string) => talk().split(part).length - 1;

test("a first message starts a chat, and its reply is followed until it ends", async () => {
  await open();
  await type("Why is the sky blue?");
  await click("Send message");

  const [{ body }] = sends();
  assert.match(body.clientKey, /^[0-9a-f-]{36}$/);
  assert.deepEqual({ ...body, clientKey: 0 }, { clientKey: 0, content: "Why is the sky blue?", attachments: [], model: "auto", isPrivate: false });
  assert.equal(streams[0].url, "/api/runs/run-1/events?after=0");
  assert.match(talk(), /Why is the sky blue\?.*Luno is thinking…/);
  assert.equal(box().value, "");

  await emit(text("Because of "));
  await emit(text("scattering."));
  assert.match(talk(), /Because of scattering\./);
  await emit(end("Because of scattering."));
  assert.equal(count("Because of scattering."), 1);
  assert.equal(count("Why is the sky blue?"), 1);
  assert.equal(streams[0].readyState, 2);
  assert.ok(button("Send message"));
});

test("a suggestion on the first screen is sent when it is tapped, with its file", async () => {
  Object.assign(globalThis, { File: window.File, FileReader: window.FileReader });
  await open();
  await click("Read a sample budget file");
  await later(50);
  const [{ body }] = sends();
  assert.match(body.content, /two months/);
  assert.deepEqual(body.attachments.map((a: any) => [a.name, a.mimeType]), [["sample-budget.csv", "text/csv"]]);
  assert.match(atob(body.attachments[0].data), /^month,rent/);
  await click("New chat");
  await click("Work out a loan");
  assert.equal(sends().length, 2);
});

test("a double click sends once and does not stop the reply it started", async () => {
  await open();
  await type("Hello");
  await act(async () => { button("Send message").click(); button("Send message").click(); });
  await click("Stop the reply");
  assert.equal(sends().length, 1);
  assert.equal(calls.filter((c) => c.url.endsWith("/stop")).length, 0);
});

test("Stop asks the server once, and what was written stays", async () => {
  await open();
  await type("Tell me a long story");
  await click("Send message");
  await emit(text("Once upon a time"));
  await later(600);
  await click("Stop the reply");
  await click("Stopping the reply");
  assert.equal(calls.filter((c) => c.url === "/api/runs/run-1/stop").length, 1);
  await emit({ ...end("Once upon a time"), data: { ...(end("Once upon a time") as any).data, status: "stopped" } });
  assert.match(talk(), /Once upon a time/);
  assert.ok(button("Send message"));
});

test("typing goes on during a reply, and Enter does not send", async () => {
  await open();
  await type("One");
  await click("Send message");
  await type("Two");
  await act(async () => void box().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  assert.equal(sends().length, 1);
  await emit(end("Answer"));
  assert.equal(box().value, "Two");
});

test("text typed while the first message of a chat is on its way stays in the box", async () => {
  let answer = (_: Answer) => {};
  server["POST /api/runs"] = () => new Promise((resolve) => { answer = resolve; });
  await open();
  await type("One");
  await click("Send message");
  await type("Two");
  await act(async () => answer({ status: 201, body: { runId: "run-1", chatId: 7, questionId: 70, title: "New one", remaining: 3 } }));
  assert.equal(box().value, "Two");
  await click("New chat");
  assert.equal(box().value, "");
});

test("a failed send gives the text back, and sending it again uses the same key", async () => {
  const answers: Answer[] = [{ status: 503, body: { error: "The database is busy." } }];
  const accept = server["POST /api/runs"];
  server["POST /api/runs"] = (call) => answers.shift() ?? accept(call);
  await open();
  await click("First");
  await type("Keep me");
  await click("Send message");
  assert.equal(box().value, "Keep me");
  assert.match(document.body.textContent!, /The database is busy\./);

  await click("Send message");
  await emit(end("Fine"));
  await type("Keep me");
  await later(600);
  await click("Send message");
  const keys = sends().map((c) => c.body.clientKey);
  assert.equal(keys.length, 3);
  assert.equal(keys[0], keys[1], "the same send");
  assert.notEqual(keys[1], keys[2], "the same words again are a new send");
});

test("a send the server refused is a new send the next time", async () => {
  server["POST /api/runs"] = () => ({ status: 404, body: { error: "Chat not found" } });
  await open();
  await type("Again");
  await click("Send message");
  await click("Send message");
  const keys = sends().map((c) => c.body.clientKey);
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
  assert.equal(box().value, "Again");
});

test("sending again what the server had received after all shows it once", async () => {
  const accept = server["POST /api/runs"];
  server["POST /api/runs"] = () => { throw new TypeError("Failed to fetch"); };
  await open();
  await click("First");
  await type("Did you get this?");
  await click("Send message");
  server["POST /api/runs"] = accept;
  server["GET /api/message"] = () => ({ status: 200, body: { messages: [{ id: 70, role: "user", content: "Did you get this?" }, { id: 71, role: "assistant", content: "Yes, I did." }], activeRun: null } });
  await click("First");
  await click("Send message");
  await emit(text("Yes, I did."));
  await emit(end("Yes, I did."));
  assert.equal(count("Did you get this?"), 1);
  assert.equal(count("Yes, I did."), 1);
});

test("text typed while a send was failing is kept behind the text given back, and is a new send", async () => {
  let fail = () => {};
  server["POST /api/runs"] = () => new Promise((_, reject) => { fail = () => reject(new TypeError("Failed to fetch")); });
  await open();
  await type("First");
  await click("Send message");
  await type("Second");
  await act(async () => fail());
  assert.equal(box().value, "First\n\nSecond");
  await click("Send message");
  const keys = sends().map((c) => c.body.clientKey);
  assert.notEqual(keys[0], keys[1]);
  await act(async () => fail());
});

test("a limit is explained in the server's words", async () => {
  server["POST /api/runs"] = () => ({ status: 429, body: { error: "You have used today's 20 replies." } });
  await open();
  await type("One more");
  await click("Send message");
  assert.match(document.body.textContent!, /You have used today's 20 replies\./);
  assert.equal(box().value, "One more");
});

test("an expired sign-in is renewed and the message sent once more with the same key", async () => {
  const answers: Answer[] = [{ status: 401, body: { error: "Unauthorized" } }];
  const accept = server["POST /api/runs"];
  server["POST /api/runs"] = (call) => answers.shift() ?? accept(call);
  await open();
  await type("Good morning");
  await click("Send message");
  assert.equal(tokenRefreshes, 1);
  assert.equal(sends().length, 2);
  assert.equal(sends()[0].body.clientKey, sends()[1].body.clientKey);
  assert.equal(streams.length, 1);
});

test("a chat that is busy shows the reply in progress and keeps the text", async () => {
  await open();
  await click("First");
  server["POST /api/runs"] = () => ({ status: 409, body: { error: "busy", runId: "run-9" } });
  server["GET /api/message"] = () => ({ status: 200, body: { messages: [{ id: 5, role: "user", content: "Asked in another tab" }], activeRun: { id: "run-9", questionId: 5 } } });
  await type("My own question");
  await click("Send message");
  assert.equal(streams.at(-1)!.url, "/api/runs/run-9/events?after=0");
  await emit(text("Working on it"));
  assert.match(talk(), /Asked in another tab.*Working on it/);
  assert.equal(box().value, "My own question");
  assert.equal(count("My own question"), 1, "only in the box");
});

test("a refresh in the middle of a reply comes back to the chat and follows it from the start", async () => {
  window.history.replaceState(null, "", "/dashboard?chat=2");
  server["GET /api/message"] = () => ({ status: 200, body: { messages: [{ id: 5, role: "user", content: "Long question" }], activeRun: { id: "run-1", questionId: 5 } } });
  await open();
  assert.equal(calls.filter((c) => c.url === "/api/message?chatId=2").length, 1);
  await emit(text("Half an answer"));
  assert.match(talk(), /Long question.*Half an answer/);
  assert.match(document.querySelector("header")!.textContent!, /Second/);
});

test("the open chat is kept in the address", async () => {
  await open();
  await click("First");
  assert.equal(window.location.search, "?chat=1");
  await click("New chat");
  assert.equal(window.location.search, "");
  await type("Hi");
  await click("Send message");
  assert.equal(window.location.search, "?chat=7");
});

test("leaving a chat during its reply closes the stream, and coming back follows it again", async () => {
  await open();
  await click("First");
  await type("Question");
  await click("Send message");
  await emit(text("Part one"));
  await click("Second");
  assert.equal(streams[0].readyState, 2);
  assert.doesNotMatch(talk(), /Part one|Question/);
  assert.ok(button("Send message"), "the other chat is free");

  server["GET /api/message"] = () => ({ status: 200, body: { messages: [{ id: 70, role: "user", content: "Question" }], activeRun: { id: "run-1", questionId: 70 } } });
  await click("First");
  assert.equal(streams.length, 2);
  await emit(text("Part one"));
  await emit(text(" and two"));
  assert.equal(count("Part one and two"), 1);
  assert.equal(count("Question"), 1);
});

test("a send that is answered after another chat was opened does not take over the screen", async () => {
  let answer = (_: Answer) => {};
  server["POST /api/runs"] = () => new Promise((resolve) => { answer = resolve; });
  await open();
  await type("For a new chat");
  await click("Send message");
  await click("Second");
  await act(async () => answer({ status: 201, body: { runId: "run-1", chatId: 7, questionId: 70, title: "New one", remaining: 3 } }));
  assert.equal(window.location.search, "?chat=2");
  assert.equal(streams.length, 0);
  assert.ok(button("New one"), "it is in the list");
});

test("a send that fails after another chat was opened gives its text back where it was typed", async () => {
  let answer = (_: Answer) => {};
  server["POST /api/runs"] = () => new Promise((resolve) => { answer = resolve; });
  await open();
  await click("Private");
  await type("Something personal");
  await click("Send message");
  await click("Second");
  await act(async () => answer({ status: 503, body: { error: "Busy" } }));
  assert.equal(box().value, "");
  await click("New chat");
  assert.equal(box().value, "Something personal");
  assert.equal(button("Private").getAttribute("aria-checked"), "true");
});

test("a chat does not send again before its last send was answered, also after a look at another chat", async () => {
  let answer = (_: Answer) => {};
  server["POST /api/runs"] = () => new Promise((resolve) => { answer = resolve; });
  await open();
  await click("First");
  await type("One");
  await click("Send message");
  await click("Second");
  await click("First");
  await type("Two");
  await click("Send message");
  assert.equal(sends().length, 1);
  assert.equal(box().value, "Two");
  server["GET /api/message"] = () => ({ status: 200, body: { messages: [{ id: 70, role: "user", content: "One" }], activeRun: { id: "run-1", questionId: 70 } } });
  await act(async () => answer({ status: 201, body: { runId: "run-1", chatId: 1, questionId: 70, title: "First", remaining: 3 } }));
  assert.equal(streams.length, 1, "the reply is followed");
  assert.equal(count("One"), 1);
});

test("messages that load after another chat was opened are ignored", async () => {
  const waiting: ((a: Answer) => void)[] = [];
  server["GET /api/message"] = () => new Promise((resolve) => waiting.push(resolve));
  await open();
  await click("First");
  await click("Second");
  await act(async () => waiting[1]({ status: 200, body: { messages: [{ id: 2, role: "user", content: "From the second" }], activeRun: null } }));
  await act(async () => waiting[0]({ status: 200, body: { messages: [{ id: 1, role: "user", content: "From the first" }], activeRun: null } }));
  assert.match(talk(), /From the second/);
  assert.doesNotMatch(talk(), /From the first/);
});

test("a conversation that cannot be loaded says so and can be tried again", async () => {
  const load = server["GET /api/message"];
  server["GET /api/message"] = () => ({ status: 503 });
  await open();
  await click("First");
  assert.match(talk(), /Couldn't load this conversation/);
  server["GET /api/message"] = load;
  await click("Try again");
  assert.doesNotMatch(talk(), /Couldn't load/);
});

test("leaving the page closes the stream", async () => {
  await open();
  await type("Hi");
  await click("Send message");
  await act(async () => root.render(null));
  assert.equal(streams[0].readyState, 2);
});

test("a private chat is chosen only at the start, stays marked, and offers only the models allowed in it", async () => {
  await open();
  await click("Private");
  const options = () => [...document.querySelectorAll("select[aria-label=Model] option")].map((o) => o.textContent);
  assert.deepEqual(options(), ["Groq A", "Groq B"]);
  assert.match(talk(), /Groq only/);
  await type("Just between us");
  await click("Send message");
  assert.equal(sends()[0].body.isPrivate, true);
  assert.equal(sends()[0].body.model, "groq-a");
  await emit(end("Of course"));

  assert.equal(document.querySelectorAll("main [role=switch]").length, 0);
  assert.match(document.querySelector("header")!.textContent!, /Private/);
  assert.deepEqual(options(), ["Groq A", "Groq B"]);
  await type("And this");
  await later(600);
  await click("Send message");
  assert.equal(sends()[1].body.chatId, 7);
  assert.equal(sends()[1].body.isPrivate, true, "the server refuses this for a normal chat");

  await click("New chat");
  assert.equal(button("Private").getAttribute("aria-checked"), "false");
  assert.equal(options().length, 4);
});

test("sources are listed under the answer and in the context panel, saved ones and those in older texts", async () => {
  server["GET /api/message"] = () => ({ status: 200, body: { activeRun: null, messages: [
    { id: 1, role: "assistant", content: "Old\n\n---\n**Sources**\n- [Old page](https://old.example/a)" },
    { id: 2, role: "assistant", content: "New", sources: [{ title: "New page", url: "https://new.example/b" }, { title: "Bad", url: "javascript:alert(1)" }] },
  ] } });
  await open();
  await click("First");
  const links = (within: string) => [...document.querySelectorAll(`${within} a`)].filter((a) => !a.closest("form")).map((a) => a.getAttribute("href"));
  assert.deepEqual(links("main"), ["https://old.example/a", "https://new.example/b"]);
  assert.deepEqual(links("aside[aria-label=Context]"), ["https://old.example/a", "https://new.example/b"]);
});

test("a reply stopped before its first word says so", async () => {
  await open();
  await type("Hi");
  await click("Send message");
  await emit(end(""));
  assert.match(talk(), /Stopped before an answer was written/);
  assert.ok(button("Answer again"));
  assert.equal(button("Copy message"), undefined, "there is nothing to copy");
});

// What is written in private stays in private.

const isOn = () => button("Private")?.getAttribute("aria-checked");
const marked = () => /Private/.test(document.querySelector("header")!.textContent!);
const pick = (file: File) => act(async () => {
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new window.Event("change", { bubbles: true }));
});
/** Holds the answer to a send back until the returned function is called. */
function holdSends() {
  let answer = (_: Answer) => {};
  server["POST /api/runs"] = () => new Promise((resolve) => { answer = resolve; });
  return (over: Partial<Answer> = {}) => act(async () => answer({ status: 201, body: { runId: "run-1", chatId: 7, questionId: 70, title: "New one", remaining: 19 }, ...over }));
}

test("text typed while a private chat is being started stays private when the chat is left first", async () => {
  const answer = holdSends();
  await open();
  await click("Private");
  await type("Secret one");
  await click("Send message");
  await type("Secret two");
  assert.ok(marked());
  await click("Second");
  await answer();
  await click("New chat");
  assert.equal(box().value, "Secret two");
  assert.equal(isOn(), "true");
  assert.ok(marked());
  await click("Send message");
  assert.deepEqual([sends()[1].body.content, sends()[1].body.isPrivate, sends()[1].body.model], ["Secret two", true, "groq-a"]);
  await answer();
});

test("the screen for a new chat does not turn from private to normal while someone is on it", async () => {
  const answer = holdSends();
  await open();
  await click("Private");
  await type("Secret one");
  await click("Send message");
  await click("New chat");
  assert.equal(isOn(), "true");
  await answer();
  assert.equal(isOn(), "true");
});

test("a new chat is normal again once a private one was started and nothing is left in the box", async () => {
  const answer = holdSends();
  await open();
  await click("Private");
  await type("Secret one");
  await click("Send message");
  await click("Second");
  await answer();
  await click("New chat");
  assert.equal(isOn(), "false");
});

test("a file picked for a private chat makes the chat it lands in private", async () => {
  const answer = holdSends();
  let read = () => {};
  const file = Object.assign(new File(["secret"], "secret.txt", { type: "text/plain" }));
  const realReader = globalThis.FileReader;
  globalThis.FileReader = class { result = "data:text/plain;base64,c2VjcmV0"; onload = () => {}; readAsDataURL() { read = () => this.onload(); } } as never;
  try {
    await open();
    await click("Private");
    await type("Secret one");
    await pick(file);
    await click("Send message");
    await click("Second");
    await answer(); // nothing is left in the box, and the file is still being read
    await act(async () => read());
    await click("New chat");
    assert.match(talk(), /secret\.txt/);
    assert.equal(isOn(), "true");
  } finally {
    globalThis.FileReader = realReader;
  }
});

test("a model picked in a private chat is not used or remembered for normal ones", async () => {
  const model = () => document.querySelector<HTMLSelectElement>("select[aria-label=Model]")!;
  const choose = (id: string) => act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")!.set!.call(model(), id);
    model().dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  await open();
  await choose("gemini-x");
  await click("Private");
  await choose("groq-b");
  assert.equal(model().value, "groq-b");
  await click("Private");
  assert.equal(model().value, "gemini-x");
  assert.equal(window.localStorage.getItem("luno.model"), "gemini-x");
  window.localStorage.clear();
});

test("the browser does not put old text, files or choices back into the box", async () => {
  await open();
  assert.equal(box().form!.getAttribute("autocomplete"), "off");
});

const modelNames = () => [...document.querySelectorAll("select[aria-label=Model] option")].map((o) => o.textContent);
const promises = () => /Private|Deleted 24 hours/.test(document.querySelector("header")!.textContent! + talk());
const opened = (isPrivate: boolean): Answer => ({ status: 200, body: { messages: [{ id: 1, role: "user", content: "Hello" }], activeRun: null, isPrivate } });

for (const list of ["fails", "never answers"]) {
  test(`a chat is private or normal as the server says when the list of chats ${list}`, async () => {
    server["GET /api/chat"] = () => (list === "fails" ? { status: 503 } : new Promise(() => {}));
    server["GET /api/message"] = () => opened(true);
    window.history.replaceState(null, "", "/dashboard?chat=1");
    await open();
    assert.ok(marked());
    assert.match(talk(), /Deleted 24 hours/);
    assert.deepEqual(modelNames(), ["Groq A", "Groq B"]);
    await act(async () => root.unmount());

    server["GET /api/message"] = () => opened(false);
    window.history.replaceState(null, "", "/dashboard?chat=1&private=1");
    root = createRoot(document.getElementById("root")!);
    await open();
    assert.ok(!promises());
    assert.equal(modelNames().length, 4);
    assert.equal(window.location.search, "?chat=1");
  });
}

test("until the server has said whether a chat is private, nothing is promised, offered or sent", async () => {
  let answer = (_: Answer) => {};
  server["GET /api/chat"] = () => ({ status: 503 });
  server["GET /api/message"] = () => new Promise((resolve) => { answer = resolve; });
  window.history.replaceState(null, "", "/dashboard?chat=1&private=1");
  await open();
  assert.ok(!promises());
  assert.deepEqual(modelNames(), []);
  await type("Hello?");
  await click("Send message");
  assert.equal(sends().length, 0);
  await act(async () => answer({ status: 503 }));
  assert.ok(!promises());
  await click("Send message");
  assert.equal(sends().length, 0);
  assert.equal(box().value, "Hello?");
});

test("what the server says when a chat is opened counts more than the list", async () => {
  server["GET /api/message"] = () => opened(true);
  await open();
  await click("First"); // normal in the list
  assert.ok(marked());
  assert.deepEqual(modelNames(), ["Groq A", "Groq B"]);
});

test("the answer to a normal first message leaves the Private switch of the next chat alone", async () => {
  const answer = holdSends();
  await open();
  await type("Nothing secret");
  await click("Send message");
  await click("New chat");
  await click("Private");
  await click("Second");
  await answer();
  await click("New chat");
  assert.equal(isOn(), "true");
});

// Sending again, and the button that changes under the pointer.

test("a sign-in that ran out does not make a send without a clear answer a new one", async () => {
  const answers: Answer[] = [{ status: 504 }, { status: 401 }, { status: 401 }];
  const accept = server["POST /api/runs"];
  server["POST /api/runs"] = (call) => answers.shift() ?? accept(call);
  await open();
  await type("Only once");
  await click("Send message");
  await click("Send message");
  await click("Send message");
  const keys = sends().map((c) => c.body.clientKey);
  assert.equal(keys.length, 4);
  assert.equal(new Set(keys).size, 1);
});

test("the same words typed anew after a send without a clear answer are a new send", async () => {
  const answers: Answer[] = [{ status: 504 }];
  const accept = server["POST /api/runs"];
  server["POST /api/runs"] = (call) => answers.shift() ?? accept(call);
  await open();
  await type("continue");
  await click("Send message");
  await type("");
  await type("continue");
  await click("Send message");
  assert.notEqual(sends()[0].body.clientKey, sends()[1].body.clientKey);
});

test("a click on Stop that comes just after the end does not send the draft; Enter and a later click do", async () => {
  await open();
  await type("One");
  await click("Send message");
  await type("Half a thou");
  await act(async () => streams[0].send(end("Answer")));
  const isOff = () => button("Send message").getAttribute("aria-disabled");
  assert.equal(isOff(), "true");
  await click("Send message");
  assert.equal(sends().length, 1);
  assert.equal(box().value, "Half a thou");
  await later(650);
  assert.equal(isOff(), "false");
  await click("Send message");
  assert.equal(sends().length, 2);

  await type("Quick");
  await act(async () => streams[1].send(end("Answer two", { id: 72 })));
  await act(async () => void box().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  assert.equal(sends().length, 3);
});

// Versions, citations, steps, research and Python.

const conversation = (over: object = {}) => ({ isPrivate: false, activeRun: null, messages: [
  { id: 1, role: "user", content: "Which is taller?", siblings: [1] },
  { id: 2, role: "assistant", content: "K2 is 8,611 m high [1]. Everest is 8,000 m high [2].", runId: "run-0", siblings: [2, 9], sources: [
    { n: 1, title: "K2 page", url: "https://k2.example/", site: "k2.example", date: "2026-01-02", excerpt: "K2 rises 8,611 m", claims: [{ quote: "K2 is 8,611 m high [1].", status: "found" }] },
    { n: 2, title: "Everest page", url: "https://everest.example/", site: "everest.example", excerpt: "8,849 m", claims: [{ quote: "Everest is 8,000 m high [2].", status: "notFound" }] },
  ] },
], ...over });
const editQuestion = async (text: string) => {
  const field = document.querySelector<HTMLTextAreaElement>("textarea[aria-label='Edit your question']")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
const openFirst = async () => {
  server["GET /api/message"] = () => ({ status: 200, body: conversation() });
  await open();
  await click("First");
};

test("a citation shows its page, and says mildly when a number was not matched to it", async () => {
  await openFirst();
  assert.ok(button("Source 1: K2 page"));
  await click("Source 2: Everest page, a number not matched to this page");
  const card = document.querySelector("[role=group][data-citation]")!;
  assert.match(card.textContent!, /Everest page.*everest\.example.*couldn't match a number in this sentence.*8,849 m/);
  await act(async () => void document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" })));
  assert.equal(document.querySelectorAll("[role=group][data-citation]").length, 0);
});

test("Answer again asks for another answer to the same question, then shows how many there are", async () => {
  await openFirst();
  await click("Answer again");
  const { clientKey, ...body } = sends()[0].body;
  assert.ok(clientKey);
  assert.deepEqual(body, { retryOf: 2, chatId: 1, model: "auto", isPrivate: false });
  assert.doesNotMatch(talk(), /K2 is/);
  assert.equal(count("Which is taller?"), 1);
  server["GET /api/message"] = () => ({ status: 200, body: conversation({ messages: [{ id: 1, role: "user", content: "Which is taller?", siblings: [1] }, { id: 71, role: "assistant", content: "Everest.", runId: "run-1", siblings: [2, 9, 71] }] }) });
  await emit(end("Everest."));
  assert.match(talk(), /3 of 3/);
});

test("an edited question replaces what came after it, and a refused one brings everything back", async () => {
  await openFirst();
  const edit = async (text: string) => {
    await click("Edit question");
    await editQuestion(text);
    await click("Ask again");
  };
  const accept = server["POST /api/runs"];
  server["POST /api/runs"] = () => ({ status: 429, body: { error: "No replies left today." } });
  await edit("Which is older?");
  assert.match(talk(), /K2 is/);
  await click("Cancel");
  server["POST /api/runs"] = accept;
  await edit("Which is older?");
  assert.deepEqual([sends()[1].body.editOf, sends()[1].body.content], [1, "Which is older?"]);
  assert.match(talk(), /Which is older\?.*Luno is thinking/);
  assert.doesNotMatch(talk(), /Which is taller|K2 is/);
});

test("another version is shown through the server", async () => {
  await openFirst();
  server["PATCH /api/chat/1"] = () => ({ status: 200, body: {} });
  server["GET /api/message"] = () => ({ status: 200, body: conversation({ messages: [{ id: 9, role: "assistant", content: "The other answer", siblings: [2, 9] }] }) });
  await click("Next version");
  assert.deepEqual(calls.find((c) => c.method === "PATCH")!.body, { leafId: 9 });
  assert.match(talk(), /The other answer.*2 of 2/);
});

test("the timeline lists the steps and restarts from one of them, also without a source", async () => {
  server["GET /api/runs/run-0/steps"] = () => ({ status: 200, body: { status: "done", seconds: 6.2, takeovers: 1, forkOf: null, steps: [
    { index: 0, kind: "tool", name: "web_search", label: "Searching the web", state: "finished", seconds: 1.2, query: "tallest", sources: [{ n: 1, title: "K2 page", url: "https://k2.example/" }] },
    { index: 1, kind: "model", name: "answer", label: "Thinking", state: "finished", seconds: 5 },
  ] } });
  await openFirst();
  await click("Open context panel");
  const panel = document.querySelector("aside[aria-label=Context]")!;
  assert.match(panel.textContent!, /Searching the web “tallest”.*Another server took over once/);
  await click("Answer again without source 1");
  assert.deepEqual(sends()[0].body.fork, { runId: "run-0", step: 1, change: { removeSource: 1 } });
});

test("Research is sent for one message, and never in a private chat", async () => {
  await open();
  await click("Research");
  await type("Compare them");
  await click("Send message");
  assert.equal(sends()[0].body.mode, "research");
  await emit(end("Done"));
  assert.equal(button("Research").getAttribute("aria-pressed"), "false");
  await click("New chat");
  await click("Research");
  await click("Private");
  assert.equal(button("Research"), undefined);
  await type("Quietly");
  await later(600);
  await click("Send message");
  assert.equal(sends()[1].body.mode, undefined);
  assert.equal(sends()[1].body.isPrivate, true);
});

test("Python a reply waits for runs once in the page and its result goes back", async () => {
  mock.module("@/lib/python/runPython", { exports: { runPython: async (code: string) => ({ ok: true, stdout: `ran ${code}`, stderr: "", images: [new Uint8Array([1, 2, 3])], seconds: 1 }) } });
  server["POST /api/runs/run-1/steps/3"] = () => ({ status: 200, body: {} });
  await open();
  await type("Add them up");
  await click("Send message");
  await emit({ type: "step", data: { step: 3, kind: "tool", name: "run_python", label: "Running Python", state: "waiting", input: { code: "1+1" } } });
  await later(400);
  const posted = () => calls.filter((c) => c.url === "/api/runs/run-1/steps/3");
  const posts = posted();
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body, { ok: true, stdout: "ran 1+1", stderr: "", images: ["AQID"] });
  assert.match(talk(), /ran 1\+1/);
  await emit(end("It is 2."));
  assert.match(talk(), /ran 1\+1.*It is 2\./, "it stays in view when the answer is finished");

  // Read again from the start, as after a refresh: the step waited once and has finished since.
  server["GET /api/message"] = () => ({ status: 200, body: { messages: [{ id: 70, role: "user", content: "Add them up" }], activeRun: { id: "run-2", questionId: 70 }, isPrivate: false } });
  server["POST /api/runs/run-2/steps/3"] = () => ({ status: 200, body: {} });
  await click("First");
  await emit({ type: "step", data: { step: 3, kind: "tool", name: "run_python", label: "Running Python", state: "waiting", input: { code: "2+2" } } });
  await emit({ type: "step", data: { step: 3, kind: "tool", name: "run_python", label: "Running Python", state: "finished" } });
  await later(400);
  assert.equal(calls.filter((c) => c.url === "/api/runs/run-2/steps/3").length, 0);
});

/** The start of a PNG of this size: all that is looked at. */
const png = (width: number, height: number) => {
  const bytes = Buffer.alloc(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes.toString("base64");
};
const pictures = () => [...document.querySelectorAll<HTMLImageElement>("main img[alt^=Chart]")].map((img) => img.getAttribute("src")!.split(",")[1]);

test("after a refresh a saved chart is in the answer itself, once also when the steps are open, and checked like a fresh one", async () => {
  const [good, huge] = [png(2, 2), png(100_000, 100_000)];
  server["GET /api/message"] = () => ({ status: 200, body: { isPrivate: false, activeRun: null, messages: [
    { id: 1, role: "user", content: "Draw it" }, { id: 2, role: "assistant", content: "Here it is.", runId: "run-7", ranPython: true },
    { id: 3, role: "user", content: "Thanks" }, { id: 4, role: "assistant", content: "Any time.", runId: "run-8", ranPython: false },
  ] } });
  server["GET /api/runs/run-7/steps"] = () => ({ status: 200, body: { status: "done", seconds: 3, takeovers: 0, forkOf: null, steps: [
    { index: 1, kind: "tool", name: "run_python", label: "Running Python", state: "finished", seconds: 2, code: "draw()", output: { stdout: "printed", stderr: "", images: [good, huge, "not a picture"] } },
  ] } });
  await open();
  await click("First");
  assert.deepEqual(pictures(), [good]);
  assert.equal(count("printed"), 1);
  assert.equal(calls.filter((c) => c.url.endsWith("/steps")).length, 1, "steps are loaded only for the answer that ran Python");

  await click("How Luno answered");
  assert.match(talk(), /Ran Python once/);
  assert.deepEqual(pictures(), [good]);
  assert.equal(count("printed"), 1);
});

test("output made in this visit is shown once when the steps are opened", async () => {
  server["POST /api/runs"] = () => ({ status: 201, body: { runId: "run-5", chatId: 7, questionId: 70, title: "New one", remaining: 19 } });
  server["POST /api/runs/run-5/steps/3"] = () => ({ status: 200, body: {} });
  server["GET /api/runs/run-5/steps"] = () => ({ status: 200, body: { status: "done", seconds: 3, takeovers: 0, forkOf: null, steps: [
    { index: 3, kind: "tool", name: "run_python", label: "Running Python", state: "finished", seconds: 2, code: "3+3", output: { stdout: "ran 3+3", stderr: "", images: [] } },
  ] } });
  await open();
  await type("Add them up");
  await click("Send message");
  await emit({ type: "step", data: { step: 3, kind: "tool", name: "run_python", label: "Running Python", state: "waiting", input: { code: "3+3" } } });
  await later(400);
  await emit(end("It is 6.", { runId: "run-5" }));
  assert.equal(count("ran 3+3"), 1);
  await click("How Luno answered");
  assert.match(talk(), /Ran Python once/);
  assert.equal(count("ran 3+3"), 1);
});

test("a retry stopped before its first word still leads back to the earlier answer", async () => {
  await openFirst();
  await click("Answer again");
  server["GET /api/message"] = () => ({ status: 200, body: conversation({ messages: [{ id: 1, role: "user", content: "Which is taller?", siblings: [1] }, { id: 71, role: "assistant", content: "", runId: "run-1", siblings: [2, 71] }] }) });
  await emit(end(""));
  assert.match(talk(), /Stopped before an answer was written.*2 of 2/);
  assert.equal(button("Previous version").disabled, false);
});

test("a follow-up names the message it follows on screen", async () => {
  await openFirst();
  await type("Make it shorter");
  await click("Send message");
  assert.equal(sends()[0].body.parentId, 2);
});

test("an edited question that meets a busy chat is given back in the message box", async () => {
  await openFirst();
  server["POST /api/runs"] = () => ({ status: 409, body: { error: "Luno is still answering in this chat.", runId: "run-9" } });
  await click("Edit question");
  await editQuestion("A long question, rewritten");
  await click("Ask again");
  assert.equal(document.querySelectorAll("textarea[aria-label='Edit your question']").length, 0);
  assert.equal(box().value, "A long question, rewritten");
});

test("an open editor does not move to the question of another version", async () => {
  const both = (second: object) => ({ status: 200, body: conversation({ messages: [{ id: 1, role: "user", content: "First", siblings: [1, 5] }, { id: 2, role: "assistant", content: "One" }, second] }) });
  server["GET /api/message"] = () => both({ id: 3, role: "user", content: "Second", siblings: [3] });
  server["PATCH /api/chat/1"] = () => ({ status: 200, body: {} });
  await open();
  await click("First");
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>("button[aria-label='Edit question']")].at(-1)!.click());
  await editQuestion("Second, changed");
  server["GET /api/message"] = () => both({ id: 7, role: "user", content: "Another second", siblings: [7] });
  await click("Next version");
  assert.match(talk(), /Another second/);
  assert.equal(document.querySelectorAll("textarea[aria-label='Edit your question']").length, 0);
});

test("the settings open with what is saved now, and not at all when that cannot be loaded", async () => {
  const personalise = () => act(async () => [...document.querySelectorAll("button")].find((b) => /^Personalise/.test(b.textContent!))!.click());
  const dialog = () => document.querySelector<HTMLInputElement>("dialog input[placeholder=Nickname]")!;
  server["GET /api/preferences"] = () => ({ status: 503 });
  await open();
  await personalise();
  assert.equal(dialog().closest("dialog")!.open, false);
  assert.match(document.body.textContent!, /Couldn't load your settings/);

  server["GET /api/preferences"] = () => ({ status: 200, body: { ...DEFAULT_PREFERENCES, nickname: "Ash", memory: false } });
  await personalise();
  assert.equal(dialog().closest("dialog")!.open, true);
  assert.equal(dialog().value, "Ash");
});

test("over a conversation Chopper floats and is quiet, and on the first screen he has his place and his bubble", async () => {
  await open();
  const chopper = () => document.querySelector("[aria-label^=Chopper]")!.parentElement!;
  assert.ok(!chopper().classList.contains("absolute") && !chopper().querySelector("p")!.classList.contains("invisible"));
  await click("First");
  assert.ok(chopper().classList.contains("absolute") && chopper().querySelector("p")!.classList.contains("invisible"));
});

test("an error of Python that Luno got over is with the steps, not in the answer", async () => {
  server["GET /api/message"] = () => ({ status: 200, body: { isPrivate: false, activeRun: null, messages: [
    { id: 1, role: "user", content: "Read it" }, { id: 2, role: "assistant", content: "It says 5.", runId: "run-9", ranPython: true },
  ] } });
  server["GET /api/runs/run-9/steps"] = () => ({ status: 200, body: { status: "done", seconds: 3, takeovers: 0, forkOf: null, steps: [
    { index: 1, kind: "tool", name: "run_python", label: "Running Python", state: "finished", seconds: 1, code: "print(4); open('a')", output: { stdout: "printed first", stderr: "", images: [], error: "FileNotFoundError" } },
  ] } });
  await open();
  await click("First");
  assert.deepEqual([count("printed first"), count("FileNotFoundError")], [1, 0]);
  await click("How Luno answered");
  assert.deepEqual([count("printed first"), count("FileNotFoundError")], [1, 1]);
});
