import { test } from "node:test";
import assert from "node:assert/strict";
import { isRecognisable, joinContinuation } from "@/lib/engine/continuation";

const append = (text: string) => ({ kind: "append", text });
const restart = { kind: "restart" };

test("a continuation that goes on from the exact point is added as it is", () => {
  assert.deepEqual(joinContinuation("Paris has about 2", " million people."), append(" million people."));
});

test("a short overlap is not cut, because it can be right", () => {
  assert.deepEqual(joinContinuation("It costs 100", "00 dollars"), append("00 dollars"));
  assert.deepEqual(joinContinuation("in the year 2020", "2020 was a hard year"), append("2020 was a hard year"));
  // 19 characters, then 20
  assert.deepEqual(joinContinuation("So I like red blue green", "red blue green okay"), append("red blue green okay"));
  assert.deepEqual(joinContinuation("Well: one two three four!", "one two three four! five"), append("one two three four! five"));
  assert.deepEqual(joinContinuation("Well: one two three fours!", "one two three fours! five"), append(" five"));
});

test("a long overlap is only cut when it holds three different words", () => {
  assert.deepEqual(joinContinuation("It went ha ha ha ha ha ha ha ha", "ha ha ha ha ha ha ha ha and so on"), append("ha ha ha ha ha ha ha ha and so on"));
  assert.deepEqual(joinContinuation("| a |\n|--------------------|", "|--------------------|\n| 1 |"), append("|--------------------|\n| 1 |"));
  assert.deepEqual(joinContinuation("Intro. The river is long and wide", "The river is long and wide, and cold."), append(", and cold."));
});

test("a text is recognisable from 20 characters and three different words", () => {
  assert.equal(isRecognisable("one two three fours!"), true);
  assert.equal(isRecognisable("one two three four!"), false); // 19 characters
  assert.equal(isRecognisable("well then well then well then"), false); // two different words
  assert.deepEqual(joinContinuation("Ah: well then well then well then", "well then well then well then, go"), append("well then well then well then, go"));
});

test("the longest overlap is cut, also after blanks the model put first", () => {
  assert.deepEqual(joinContinuation("one two three four five one two three four five", "one two three four five one two three four five six"), append(" six"));
  assert.deepEqual(joinContinuation("Intro. The river is long and wide", "\n\nThe river is long and wide, and cold."), append(", and cold."));
});

test("words are counted in languages that write without spaces", () => {
  assert.deepEqual(joinContinuation("你好。今天天气很好我们一起去公园散步吧然后吃晚饭", "今天天气很好我们一起去公园散步吧然后吃晚饭，再回家。"), append("，再回家。"));
});

test("a model that starts again from the beginning, or says nothing, means writing the step again", () => {
  const saved = "Here are three good reasons to visit Lisbon in the spring. First, the light";
  assert.deepEqual(joinContinuation(saved, "Here are three good reasons to visit Lisbon: the weather"), restart);
  assert.deepEqual(joinContinuation(saved, "\nHere are three good reasons to visit Lisbon: the weather"), restart);
  assert.deepEqual(joinContinuation(saved, ""), restart);
  assert.deepEqual(joinContinuation(saved, " \n"), restart);
  assert.deepEqual(joinContinuation(saved, "Here are some more"), append("Here are some more"));
});

test("a short answer repeated in full and then continued is cut, not written again", () => {
  assert.deepEqual(joinContinuation("The capital of France is", "The capital of France is Paris."), append(" Paris."));
});
