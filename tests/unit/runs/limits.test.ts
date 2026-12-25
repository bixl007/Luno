import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { readLimits } from "@/lib/runs/limits";

const NAMES = ["DAILY_REPLIES", "DAILY_RESEARCH", "DAILY_RESEARCH_TOTAL", "FILE_STORAGE_MB"];
const DEFAULTS = { replies: 20, research: 1, researchForEveryone: 6, storageBytes: 20_000_000 };
afterEach(() => NAMES.forEach((name) => delete process.env[name]));
const setAll = (value: string) => NAMES.forEach((name) => (process.env[name] = value));

test("limits come from the environment, and zero turns something off", () => {
  assert.deepEqual(readLimits(), DEFAULTS);
  setAll("3");
  assert.deepEqual(readLimits(), { replies: 3, research: 3, researchForEveryone: 3, storageBytes: 3_000_000 });
  setAll("0");
  assert.deepEqual(readLimits(), { replies: 0, research: 0, researchForEveryone: 0, storageBytes: 0 });
});

test("a value that is not a number gives the default, and a huge one stays a whole number Postgres can hold", () => {
  for (const bad of ["", " ", "many", "-1", "NaN"]) {
    setAll(bad);
    assert.deepEqual(readLimits(), DEFAULTS, bad);
  }
  setAll("1e30");
  assert.ok(Object.values(readLimits()).every((limit) => limit === 2 ** 31 - 1));
  setAll("1.5");
  assert.equal(readLimits().replies, 1);
});
