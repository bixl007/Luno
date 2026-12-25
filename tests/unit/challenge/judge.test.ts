import assert from "node:assert/strict";
import { test } from "node:test";
import { judge, judgeStop, longestPause, progress } from "../../../challenge/run/judge";
import { answerTo, questionOf } from "../../../challenge/run/model";

// The judge gets wrong conversations on purpose: each kind of damage has to be named, and nothing else.

const question = questionOf("K7Q2");
const answer = answerTo(question)!;
const words = answer.split(" ");
const said = (...replies: string[]) => [{ role: "user", content: question }, ...replies.map((content) => ({ role: "assistant", content }))];
const right = { complete: true, lost: 0, repeated: 0, added: 0, unfinished: false, questions: 1 };
const some = (from: number, to?: number) => words.slice(from, to).join(" ");

test("the whole reply, once, is complete, whatever its white space", () => {
  assert.deepEqual(judge(question, answer, said(answer)), right);
  assert.deepEqual(judge(question, answer, said(`${answer.replaceAll(" ", "\n ")} `)), right);
});

test("text that is missing is lost", () => {
  assert.deepEqual(judge(question, answer, said()), { ...right, complete: false, lost: words.length, unfinished: true }, "no reply");
  assert.deepEqual(judge(question, answer, said(some(0, 50))), { ...right, complete: false, lost: words.length - 50, unfinished: true }, "half a reply");
  assert.deepEqual(judge(question, answer, said(`${some(0, 50)} ${some(53)}`)), { ...right, complete: false, lost: 3 }, "a hole");
  assert.deepEqual(judge(question, answer, said(some(1))), { ...right, complete: false, lost: 1 }, "the first word");
  assert.deepEqual(judge(question, answer, said(some(0, -1))), { ...right, complete: false, lost: 1, unfinished: true }, "the last word");
  assert.deepEqual(judge(question, answer, []), { ...right, complete: false, lost: words.length, unfinished: true, questions: 0 }, "nothing at all");
});

test("text that comes twice is repeated", () => {
  assert.deepEqual(judge(question, answer, said(`${some(0, 50)} ${some(45)}`)), { ...right, complete: false, repeated: 5 }, "an overlap");
  assert.deepEqual(judge(question, answer, said(some(0, 50), answer)), { ...right, complete: false, repeated: 50 }, "a half reply beside the whole one");
  assert.deepEqual(judge(question, answer, said(answer, answer)), { ...right, complete: false, repeated: words.length }, "two replies");
  assert.deepEqual(judge(question, answer, [...said(answer), ...said()]), { ...right, complete: false, questions: 2 }, "the question");
});

test("text the model never wrote is added, also a word that was cut and joined wrongly", () => {
  assert.deepEqual(judge(question, answer, said(`${answer} (interrupted)`)), { ...right, complete: false, added: 1 });
  const cut = judge(question, answer, said(`${some(0, 50)} ${words[50].slice(0, 1)} ${words[50].slice(1)} ${some(51)}`));
  assert.deepEqual([cut.complete, cut.lost], [false, 1]);
});

test("words in the wrong order are not complete", () => {
  const swapped = judge(question, answer, said(`${some(50)} ${some(0, 50)}`));
  assert.ok(!swapped.complete && swapped.lost > 0 && swapped.repeated === swapped.lost);
});

test("another person's reply is not this one", () => {
  const other = judge(question, answer, said(answerTo(questionOf("B3XX"))!));
  assert.ok(!other.complete && other.lost > 0);
});

test("a stopped reply is a true beginning that stays as it was", () => {
  const screen = said(some(0, 40));
  assert.equal(judgeStop(answer, some(0, 30).length, screen, said(some(0, 40))), true);
  assert.equal(judgeStop(answer, some(0, 30).length, said(`${some(0, 40)} ${words[40].slice(0, 1)}`), said(`${some(0, 40)} ${words[40].slice(0, 1)}`)), true, "cut inside a word");
  assert.equal(judgeStop(answer, some(0, 30).length, screen, said(some(0, 60))), false, "it went on");
  assert.equal(judgeStop(answer, some(0, 30).length, said(answer), said(answer)), false, "it was not stopped");
  assert.equal(judgeStop(answer, some(0, 30).length, said(some(0, 20)), said(some(0, 20))), false, "text that was shown is gone");
  assert.equal(judgeStop(answer, 0, said("Sorry"), said("Sorry")), false, "it is something else");
});

test("progress counts how much of the reply is on the screen", () => {
  assert.equal(progress(answer, said()), 0);
  assert.equal(progress(answer, said(answer.slice(0, 33))), 33);
  assert.equal(progress(answer, said(answer)), answer.length);
  assert.equal(progress(answer, said("Something else")), 0);
});

test("the longest pause is between two moments with new text, counted from the failure", () => {
  const seen = [[0, 10], [1000, 50], [1200, 50], [9000, 0], [9500, 50], [10_000, 60], [10_500, 100]].map(([at, shown]) => ({ at, shown }));
  assert.equal(longestPause(seen, 1100, 100), 8900);
  assert.equal(longestPause(seen, 10_200, 100), 300);
  assert.equal(longestPause(seen.slice(0, -1), 1100, 100), null, "it never got to the end");
});
