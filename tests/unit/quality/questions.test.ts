import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { parseAttachments } from "@/lib/attachments";
import { attachmentsOf, loadQuestions } from "../../../quality/runner";

const AREAS = ["current", "coding", "maths", "writing", "science", "documents", "images", "planning", "hinglish", "unanswerable"];
const questions = loadQuestions();

test("100 questions, 10 in each area, each with 3 to 5 points to mark", () => {
  assert.equal(questions.length, 100);
  for (const area of AREAS) assert.equal(questions.filter((q) => q.area === area).length, 10, area);
  assert.equal(new Set(questions.map((q) => q.id)).size, 100);
  assert.equal(new Set(questions.map((q) => q.prompt)).size, 100);
  for (const q of questions) assert.ok(q.prompt.trim() && q.checklist.length >= 3 && q.checklist.length <= 5 && q.checklist.every((point) => point.trim().endsWith("?")), q.id);
});

test("every file exists, is small, is one Luno accepts, and is used", () => {
  const used = new Set<string>();
  for (const q of questions) {
    const files = attachmentsOf(q);
    assert.deepEqual(parseAttachments(files), { attachments: files }, q.id);
    for (const file of files) assert.ok(file.data.length < 100_000, file.name);
    for (const name of q.files ?? []) used.add(name);
  }
  assert.deepEqual([...used].sort(), readdirSync("quality/files").sort());
  for (const q of questions) if (q.area === "documents" || q.area === "images") assert.ok(q.files?.length, q.id);
});
