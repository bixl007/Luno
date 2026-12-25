import assert from "node:assert/strict";
import { before, test } from "node:test";
import * as cheerio from "cheerio";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/components/theme/ThemeProvider";
import type { LabEvent, LabRun } from "@/lib/lab/log";

// What the page says about a run. Only true things may be on it.

let LabStage: typeof import("@/components/lab/LabStage").LabStage;
let Lab: typeof import("@/components/lab/Lab").Lab;
before(async () => {
  Object.assign(globalThis, { React }); // tsx compiles JSX to `React.createElement`
  ({ LabStage } = await import("@/components/lab/LabStage"));
  ({ Lab } = await import("@/components/lab/Lab"));
});

const at = (s: number) => new Date(Date.parse("2026-01-01T12:00:00Z") + s * 1000).toISOString();
const run: LabRun = { id: "r", question: 1, standIn: false, crashMode: "exit", crashedAt: null };
const crashed = { ...run, crashedAt: at(2) };
const event = (seq: number, s: number, epoch: number, body: object) => ({ seq, at: at(s), epoch, worker: `${epoch}00-abc`, ...body }) as LabEvent;
const text = (value: string) => ({ type: "text", data: { step: 0, text: value } });
const log = [event(1, 1, 1, text("Sun")), event(2, 10, 2, { type: "takeover", data: { epoch: 2 } }), event(3, 10.4, 2, text("light")), event(4, 11, 2, { type: "end", data: { status: "done", message: { content: "Sunlight" } } })];

const show = (props: Partial<Parameters<typeof LabStage>[0]> = {}) => {
  const $ = cheerio.load(renderToStaticMarkup(createElement(LabStage, { run, events: log.slice(0, 1), recorded: false, connected: true, crashing: false, crashSeenAt: null, onCrash() {}, ...props })));
  return { $, page: $.root().text(), status: $("[role=status]").text(), button: $("button") };
};

test("a recording is labelled and cannot be crashed", () => {
  const { page, button } = show({ recorded: true });
  assert.match(page, /Recorded/);
  assert.match(page, /not live/);
  assert.match(page, /1 January 2026/);
  assert.equal(button.length, 0);
  assert.doesNotMatch(show().page, /Recorded|not live/);
});

test("stand-in text is labelled, and an AI's answer is not", () => {
  assert.match(show({ run: { ...run, standIn: true } }).page, /Stand-in text, real crash and recovery/);
  assert.doesNotMatch(show().page, /stand-in|No AI/i);
});

test("the button can be used only while a worker writes, and only once", () => {
  const usable = (props: Parameters<typeof show>[0]) => show(props).button.attr("aria-disabled") !== "true";
  assert.ok(usable({}));
  assert.ok(!usable({ events: [] }), "nothing has begun");
  assert.ok(!usable({ crashing: true }));
  assert.ok(!usable({ run: crashed, events: log.slice(0, 3) }), "crashed before");
  assert.ok(!usable({ events: log }), "ended");
});

test("the page says who is gone, who took over, and how long it took by the log", () => {
  assert.match(show({ run: crashed }).status, /Nothing has come from process 100-abc since it was told to crash/);
  assert.match(show({ run: crashed, events: log.slice(0, 2) }).status, /Process 200-abc took over/);
  const { page, status } = show({ run: crashed, events: log });
  assert.match(status, /finished, by process 200-abc/);
  assert.match(page, /Written by process100-abc → 200-abc/);
  assert.match(page, /\d\d:\d\d:02\.000 Process 100-abc: told to crash, ending now/);
  assert.match(page, /From the crash to the next words8\.4 s/);
  assert.match(page, /Identical, 8 characters/);
  assert.match(show({ run: crashed, events: [...log.slice(0, 3), event(4, 11, 2, { type: "end", data: { status: "done", message: { content: "Sun" } } })] }).page, /Different/);
});

test("a worker that is only stopped is never called an ended server", () => {
  const halted = { ...crashed, crashMode: "halt" as const };
  const { page, button } = show({ run: halted });
  assert.match(page, /Worker in process 100-abc: told to crash, stopping now/);
  assert.match(button.text(), /Stop the worker/);
  assert.doesNotMatch(page, /Crash the server|ending|ended/);
  const whole = (crashMode: "exit" | "halt") => renderToStaticMarkup(createElement(Page, { crashMode }));
  assert.match(whole("halt"), /the server process itself keeps running/);
  assert.doesNotMatch(whole("halt"), /Crash the server|ends the server process/);
  assert.match(whole("exit"), /ends the server process itself/);
});

function Page({ crashMode }: { crashMode: "exit" | "halt" }) {
  return createElement(ThemeProvider, null, createElement(Lab, { crashMode, initial: null }));
}
