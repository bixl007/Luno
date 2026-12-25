import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readResults } from "@/lib/lab/results";

// The simulator writes the file; the page only shows what is in it.

const folder = mkdtempSync(join(tmpdir(), "lab-results-"));
after(() => rmSync(folder, { recursive: true }));
const RESULT = { kind: "simulated", problems: [], date: "2026-12-26T10:00:00Z", commit: "abc1234def5678", dirty: false, seeds: 10000, runs: 12345, violations: 0, resets: 17, takeovers: 4321, faults: { "worker dies before a write": 2000, "database refuses a call": 500 } };
const read = (content: unknown) => {
  const file = join(folder, "results.json");
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return readResults(file);
};

let LabResults: typeof import("@/components/lab/LabResults").LabResults;
before(async () => {
  Object.assign(globalThis, { React });
  ({ LabResults } = await import("@/components/lab/LabResults"));
});
const show = async (content: unknown) => renderToStaticMarkup(createElement(LabResults, { results: (await read(content))! })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("without a result file, or with one that is not complete, there are no results", async () => {
  assert.equal(await readResults(join(folder, "none.json")), null);
  const { commit, ...withoutCommit } = RESULT;
  for (const bad of ["", "{", "[]", "null", withoutCommit, { ...RESULT, violations: "0" }, { ...RESULT, violations: undefined }, { ...RESULT, faults: { a: "b" } }, { ...RESULT, date: "soon" }, { ...RESULT, kind: "real processes" }, { ...RESULT, bugs: [{ bug: "no epoch check" }] }]) assert.equal(await read(bad), null, JSON.stringify(bad));
  assert.ok(commit);
});

test("every number comes from the file, with its date and commit", async () => {
  const page = await show(RESULT);
  for (const part of ["26 December 2026", "abc1234", "10,000", "12,345", "4,321", "2,500", "worker dies before a write", "2,000", "Broken rules 0"]) assert.ok(page.includes(part), `${part} in ${page}`);
  assert.doesNotMatch(page, /uncommitted/);
});

test("a run that proves nothing is not a result, even without a broken rule", async () => {
  assert.equal(await read({ ...RESULT, problems: ["a kind of failure never happened"] }), null);
  assert.equal(await read({ ...RESULT, problems: undefined }), null);
});

test("planted bugs are shown when the file has them, with those that were missed", async () => {
  const bug = (name: string, found: boolean) => ({ bug: name, rule: "3", found, seeds: 5 });
  assert.match(await show({ ...RESULT, bugs: [bug("a", true), bug("b", true), bug("c", false)] }), /Planted bugs found 2 of 3/);
  assert.doesNotMatch(await show(RESULT), /Planted/);
  assert.doesNotMatch(await show({ ...RESULT, bugs: [] }), /Planted/);
});

test("broken rules and uncommitted changes are shown too", async () => {
  const page = await show({ ...RESULT, violations: 3, dirty: true });
  assert.match(page, /Broken rules 3/);
  assert.match(page, /uncommitted changes/);
});
