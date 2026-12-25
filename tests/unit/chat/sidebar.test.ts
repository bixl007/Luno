import { test, before, beforeEach, afterEach, after, mock } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import React, { act, createElement, useState } from "react";
import type { Root } from "react-dom/client";
import type { Chat } from "@/components/chat/types";
import { groupChats } from "@/components/chat/chatGroups";

const { window } = new JSDOM("<!doctype html><body></body>", { url: "http://localhost/dashboard", pretendToBeVisual: true });
const { document } = window;

let createRoot: typeof import("react-dom/client").createRoot;
let Sidebar: typeof import("@/components/chat/Sidebar").Sidebar;
let ThemeProvider: typeof import("@/components/theme/ThemeProvider").ThemeProvider;
let root: Root;
let calls: { url: string; method: string; body: any }[];
let used: string[];
let status: number;

before(async () => {
  mock.module("@clerk/nextjs", { namedExports: { useAuth: () => ({ getToken: async () => "token" }) } });
  window.matchMedia = ((query: string) => ({ matches: query.includes("reduced-motion"), addEventListener() {}, removeEventListener() {} })) as never;
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new window.Event("close")); };
  Object.assign(globalThis, { React, window, document, localStorage: window.localStorage, matchMedia: window.matchMedia, MutationObserver: window.MutationObserver, Element: window.Element, IS_REACT_ACT_ENVIRONMENT: true });
  ({ createRoot } = await import("react-dom/client"));
  ({ Sidebar } = await import("@/components/chat/Sidebar"));
  ({ ThemeProvider } = await import("@/components/theme/ThemeProvider"));
});

const CHATS: Chat[] = [
  { id: 1, title: "Trip", updatedAt: new Date().toISOString() },
  { id: 2, title: "Secret", isPrivate: true, updatedAt: "2020-01-01T00:00:00Z" },
];
const realFetch = globalThis.fetch;

function Screen() {
  const [chats, setChats] = useState(CHATS);
  const note = (name: string) => () => void used.push(name);
  return createElement(ThemeProvider, null,
    createElement("main", null, createElement("textarea", { "aria-label": "Message Luno" })),
    createElement(Sidebar, {
      chats, loading: false, selectedId: null, open: true, collapsed: false, onNewChat: note("new"), onSelect: note("select"), onDelete: note("delete"), onOpen: note("open"),
      onChanged: (id, change) => setChats((prev) => prev.map((c) => (c.id === id ? { ...c, ...change } : c))),
      onClose() {}, onCollapse() {}, onOpenSettings() {}, onStop: note("stop"),
    }));
}

beforeEach(async () => {
  calls = []; used = []; status = 200;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify([CHATS[1]]), { status });
  }) as never;
  document.body.innerHTML = "<div id=root></div>";
  root = createRoot(document.getElementById("root")!);
  await act(async () => root.render(createElement(Screen)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  globalThis.fetch = realFetch;
});
after(() => window.close());

const later = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
const click = (label: string) => act(async () => (document.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement).click());
const fill = (label: string, value: string) => act(async () => {
  const input = document.querySelector(`input[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
});
const press = (key: string, on: Element = document.body, more: object = {}) =>
  act(async () => void on.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more })));
const groups = () => [...document.querySelectorAll("nav section")].map((s) => [s.getAttribute("aria-label"), ...[...s.querySelectorAll("li > button")].map((b) => b.textContent)]);

test("chats are grouped by the reader's own calendar days, pinned ones first", () => {
  const now = new Date(2026, 2, 1, 0, 30);
  const at = (...when: [number, number, number, number, number]) => new Date(...when).toISOString();
  const chats: Chat[] = [
    { id: 1, title: null, updatedAt: at(2026, 2, 1, 0, 0) },
    { id: 2, title: null, updatedAt: at(2026, 1, 28, 23, 59) },
    { id: 3, title: null, updatedAt: at(2026, 1, 28, 0, 0) },
    { id: 4, title: null, updatedAt: at(2026, 1, 27, 23, 59) },
    { id: 5, title: null, updatedAt: at(2025, 0, 1, 0, 0), pinned: true },
    { id: 6, title: null },
  ];
  assert.deepEqual(groupChats(chats, now).map((g) => [g.name, ...g.chats.map((c) => c.id)]), [["Pinned", 5], ["Today", 1, 6], ["Yesterday", 2, 3], ["Earlier", 4]]);
});

test("a chat is renamed and pinned once the server has saved it", async () => {
  await click("Rename Trip");
  await fill("New name for Trip", "  Rome ");
  await press("Enter", document.querySelector('input[aria-label="New name for Trip"]')!);
  await click("Pin Secret");
  assert.deepEqual(calls, [
    { url: "/api/chat/1", method: "PATCH", body: { title: "Rome" } },
    { url: "/api/chat/2", method: "PATCH", body: { pinned: true } },
  ]);
  assert.deepEqual(groups(), [["Pinned", "Secret"], ["Today", "Rome"]]);

  status = 500;
  await click("Unpin Secret");
  assert.equal(groups()[0][0], "Pinned");
});

test("search asks the server once typing pauses, and private chats stay marked", async () => {
  await fill("Search chats", "se");
  await fill("Search chats", "sec&");
  await later(300);
  assert.deepEqual(calls.map((c) => c.url), ["/api/chat?q=sec%26"]);
  assert.deepEqual(groups(), [["Results", "Secret"]]);
  assert.ok(document.querySelector('nav section [aria-label="Private"]'));
  await press("Escape", document.querySelector('input[aria-label="Search chats"]')!);
  assert.equal(groups().length, 2);
});

test("shortcuts work outside text boxes only, and leave the browser's keys alone", async () => {
  const box = document.querySelector("textarea")!;
  await press("n", box);
  for (const held of ["ctrlKey", "metaKey", "altKey"]) await press("n", document.body, { [held]: true });
  assert.deepEqual(used, []);
  await press("n");
  await press("x");
  await press("s");
  await later(5);
  assert.deepEqual(used, ["new", "stop", "open"]);
  assert.equal(document.activeElement!.getAttribute("aria-label"), "Search chats");
  await press("m");
  assert.equal(document.activeElement, box);
  await press("Escape", box);
  assert.equal(document.activeElement, document.body);

  await press("?", document.body, { shiftKey: true });
  assert.ok(document.querySelector("dialog")!.open);
  await press("n");
  assert.equal(used.length, 3);
});
