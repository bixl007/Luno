import { test } from "node:test";
import assert from "node:assert/strict";
import { textOf } from "@/lib/engine/transcript";
import type { RunEventBody } from "@/lib/engine/types";

const text = (step: number, text: string): RunEventBody => ({ type: "text", data: { step, text } });
const reset = (step: number): RunEventBody => ({ type: "reset", data: { step } });

test("pieces of a step are joined as they are, and steps are separated by a blank line in step order", () => {
  assert.equal(textOf([text(0, "Let me"), text(0, " look.\n"), text(2, "It is"), text(2, " 20 °C.")]), "Let me look.\n\n\nIt is 20 °C.");
  assert.equal(textOf([text(10, "ten"), text(9, "nine"), text(10, "!")]), "nine\n\nten!");
});

test("a reset drops the text of its own step only, and the step can be written again", () => {
  assert.equal(textOf([text(0, "Kept"), text(1, "Dropped"), reset(1)]), "Kept");
  assert.equal(textOf([text(0, "Kept"), text(1, "Dropped"), reset(1), text(1, "New")]), "Kept\n\nNew");
});

test("steps without text leave no gap, and other events add no text", () => {
  assert.equal(textOf([]), "");
  assert.equal(
    textOf([
      { type: "step", data: { step: 0, kind: "tool", name: "web_search", label: "Searching the web", state: "started" } },
      text(0, ""),
      { type: "takeover", data: { epoch: 2 } },
      text(1, "Answer"),
    ]),
    "Answer",
  );
});
