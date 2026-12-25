import { test } from "node:test";
import assert from "node:assert/strict";
import { errorSummary } from "@/lib/errorSummary";

test("an error is summarised by its name, code and status only", () => {
  const http = Object.assign(new Error("said: MARKER"), { name: "AxiosError", code: "ERR_BAD_REQUEST", config: { data: "MARKER" }, response: { status: 429, data: "MARKER" } });

  assert.equal(errorSummary(http), "AxiosError ERR_BAD_REQUEST 429");
  assert.equal(errorSummary(Object.assign(new Error("MARKER"), { status: 404 })), "Error 404");
  assert.equal(errorSummary(new SyntaxError("MARKER is not valid JSON")), "SyntaxError");
});

test("a thrown value that is not an error is summarised by its type", () => {
  assert.equal(errorSummary("MARKER"), "string");
  assert.equal(errorSummary({ code: "a MARKER sentence", message: "MARKER" }), "object");
  assert.equal(errorSummary(undefined), "undefined");
});
