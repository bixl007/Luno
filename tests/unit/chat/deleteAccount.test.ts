import { test, mock, before, beforeEach, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import React, { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DEFAULT_PREFERENCES } from "@/lib/preferences";

const { window } = new JSDOM("<!doctype html><body></body>");
const { document } = window;
let SettingsDialog: typeof import("@/components/chat/SettingsDialog").SettingsDialog;
let Chat: typeof import("@/components/chat/Chat").default;
let ThemeProvider: typeof import("@/components/theme/ThemeProvider").ThemeProvider;
let root: Root;
const signOuts: unknown[] = [];

before(async () => {
  // tsx compiles the components' JSX to `React.createElement`.
  Object.assign(globalThis, { React, window, document, IS_REACT_ACT_ENVIRONMENT: true });
  // jsdom has no modal dialogs; only whether one is open matters here.
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  Object.assign(globalThis, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), localStorage: { getItem: () => null }, fetch: async () => Response.json([]) });
  window.HTMLElement.prototype.scrollTo = () => {};
  mock.module("@clerk/nextjs", { exports: { UserButton: () => null, useUser: () => ({ user: null }), useAuth: () => ({ getToken: async () => null }), useClerk: () => ({ signOut: async (options: unknown) => void signOuts.push(options) }) } });
  mock.module("next/navigation", { exports: { useRouter: () => ({ refresh() {} }) } });
  ({ SettingsDialog } = await import("@/components/chat/SettingsDialog"));
  ({ default: Chat } = await import("@/components/chat/Chat"));
  ({ ThemeProvider } = await import("@/components/theme/ThemeProvider"));
});
beforeEach(() => {
  document.body.innerHTML = "<div id=root></div>";
  root = createRoot(document.getElementById("root")!);
});
afterEach(() => act(async () => root.unmount()));
after(() => window.close());

const show = (onDeleteAccount: () => Promise<void>, onClose = () => {}) =>
  act(async () => root.render(createElement(SettingsDialog, { open: true, preferences: DEFAULT_PREFERENCES, onClose, onSave: async () => {}, onDeleteAccount })));
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === label)!;
const click = (label: string) => act(async () => button(label).click());
const confirmation = () => button("Delete account").closest("dialog")!;

test("deleting the account asks first, and says what is deleted and that it is final", async () => {
  let deletions = 0;
  await show(async () => void deletions++);

  assert.equal(confirmation().open, false);
  await click("Delete my account");
  assert.equal(confirmation().open, true);
  assert.match(confirmation().textContent!, /chats.*messages.*settings.*can't be undone/);
  assert.equal(document.getElementById(confirmation().getAttribute("aria-labelledby")!)!.textContent, "Delete your account?");

  await click("Cancel");
  await click("Delete my account");
  assert.equal(deletions, 0);
  await click("Delete account");
  assert.equal(deletions, 1);
});

test("settings say where they are sent, and link to the download and the privacy page", async () => {
  await show(async () => {});

  assert.match(document.querySelector("dialog header")!.textContent!, /sent to the AI services that answer you/);
  const link = (href: string) => document.querySelector<HTMLAnchorElement>(`a[href="${href}"]`)!;
  assert.equal(link("/api/account/export").textContent, "Download my data");
  assert.equal(link("/api/account/export").hasAttribute("download"), true);
  assert.equal(link("/privacy").target, "_blank");
});

test("what Luno remembers is listed, and one can be deleted", async (t) => {
  const requests: unknown[][] = [];
  t.mock.method(globalThis, "fetch", async (...args: any[]) => {
    requests.push(args);
    return Response.json(args[1] ? { success: true } : [{ id: 2, text: "Has a cat" }, { id: 1, text: "Likes tea" }]);
  });
  await show(async () => {});
  const items = () => [...document.querySelectorAll("[aria-label='What Luno remembers'] li")].map((li) => li.textContent);
  assert.deepEqual(items(), ["Has a cat", "Likes tea"]);

  await act(async () => document.querySelector<HTMLButtonElement>("[aria-label='Forget: Has a cat']")!.click());

  assert.deepEqual(requests.at(-1), ["/api/memories/2", { method: "DELETE" }]);
  assert.deepEqual(items(), ["Likes tea"]);
});

test("Escape closes the confirmation and leaves the settings open", async () => {
  let closed = 0;
  await show(async () => {}, () => void closed++);
  await click("Delete my account");

  // What browsers send for Escape.
  await act(async () => void confirmation().dispatchEvent(new window.Event("cancel", { cancelable: true })));

  assert.equal(confirmation().open, false);
  assert.equal(closed, 0);
});

test("the buttons are off while the account is being deleted, and a failure is shown with a way to try again", async () => {
  let fail = (_: Error) => {};
  await show(() => new Promise((_, reject) => { fail = reject; }));
  await click("Delete my account");
  await click("Delete account");

  assert.equal(button("Deleting…").disabled, true);
  assert.equal(button("Delete my account").disabled, true);

  await act(async () => fail(new Error("Your account wasn't deleted.")));
  assert.equal(document.querySelector("[role=alert]")!.textContent, "Your account wasn't deleted.");
  assert.equal(confirmation().open, false);
  assert.equal(button("Delete my account").disabled, false);
});

test("the dashboard signs out to the home page once the account is deleted, and not before", async (t) => {
  const answers = [Response.json({ error: "Not yet." }, { status: 502 }), Response.json({ success: true })];
  const requests: unknown[][] = [];
  t.mock.method(globalThis, "fetch", async (...args: unknown[]) => (requests.push(args), answers.shift()!));
  await act(async () => root.render(createElement(ThemeProvider, null, createElement(Chat, { models: [] }))));
  const note = [...document.querySelectorAll("form p")].find((p) => p.textContent!.startsWith("Files go to"))!;
  assert.equal(note.querySelector("a")!.getAttribute("href"), "/privacy", "the note at the file button");

  await click("Delete my account");
  await click("Delete account");
  assert.equal(document.querySelector("[role=alert]")!.textContent, "Not yet.");
  assert.deepEqual(signOuts, []);

  await click("Delete my account");
  await click("Delete account");
  assert.deepEqual(requests, [["/api/account", { method: "DELETE" }], ["/api/account", { method: "DELETE" }]]);
  assert.deepEqual(signOuts, [{ redirectUrl: "/" }]);
});
