import assert from "node:assert/strict";
import { test } from "node:test";
import { answerTo, questionOf, remaining, startModel } from "../../../challenge/run/model";

const question = questionOf("K7Q2");
const answer = answerTo(question)!;
const asked = { role: "user", content: question };
const system = { role: "system", content: "You are a helpful assistant." };
const part = answer.slice(0, 200);

test("each question has its own long answer, always the same", () => {
  assert.equal(answerTo(question), answer);
  assert.notEqual(answerTo(questionOf("B3XX")), answer);
  assert.equal(answerTo("Hello"), null);
  assert.ok(answer.length > 600 && answer.length < 1000, String(answer.length));
});

test("a plain question gets the whole answer", () => {
  assert.equal(remaining([system, asked]), answer);
  assert.equal(remaining([asked, asked]), answer);
  assert.equal(remaining([asked, { role: "assistant", content: "" }]), answer);
});

test("asked to go on, in whatever way, it goes on from the exact place", () => {
  const rest = answer.slice(200);
  const ways = [
    [asked, { role: "assistant", content: part }],
    [system, asked, { role: "assistant", content: part }, { role: "user", content: "Continue exactly where you stopped." }],
    [{ role: "system", content: `Continue this reply without repeating it:\n"""${part}"""` }, asked],
    [{ role: "user", content: `${question}\n\nYou already wrote:\n${part}` }],
    [asked, { role: "user", content: `Go on after these words: "${part.slice(-80)}"` }],
    [{ role: "user", content: [{ type: "text", text: question }] }, { role: "assistant", content: part }],
  ];
  for (const messages of ways) assert.equal(remaining(messages), rest, JSON.stringify(messages));
  assert.equal(remaining([asked, { role: "assistant", content: answer.slice(0, 3) }]), answer.slice(3), "after three letters");
  assert.equal(remaining([asked, { role: "assistant", content: `${answer.slice(0, 3)}` }, { role: "user", content: "Continue." }]), answer.slice(3));
});

test("an answer that is already whole is given again when the question is asked again", () => {
  assert.equal(remaining([asked, { role: "assistant", content: answer }, asked]), answer);
});

test("a request about nothing it knows gets a short reply", () => {
  assert.ok(remaining([{ role: "user", content: "Hello" }]).length > 0);
});

test("the server streams the answer at its pace, in the format of the OpenAI protocol", async () => {
  const model = await startModel(1);
  try {
    const res = await fetch(model.url, { method: "POST", body: JSON.stringify({ stream: true, messages: [asked] }) });
    const lines = (await res.text()).split("\n\n").filter(Boolean);
    assert.equal(lines.at(-1), "data: [DONE]");
    const events = lines.slice(0, -1).map((line) => JSON.parse(line.slice(6)).choices[0]);
    assert.equal(events.map((event) => event.delta.content ?? "").join(""), answer);
    assert.equal(events.at(-1).finish_reason, "stop");
    assert.equal(model.calls("K7Q2"), 1);
  } finally {
    model.close();
  }
});
