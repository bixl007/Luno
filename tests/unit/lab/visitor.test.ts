import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { labSettings } from "@/lib/lab/config";
import { newVisitor, visitorOf } from "@/lib/lab/visitor";

const SECRET = "a-test-secret-of-at-least-32-characters";
beforeEach(() => {
  process.env.LAB_SECRET = SECRET;
  process.env.LAB_CRASH = "exit";
  delete process.env.LAB_DAILY_RUNS;
});

test("a visitor is known again by the cookie they were given", () => {
  const ann = newVisitor();
  assert.equal(visitorOf(ann.cookie), ann.id);
  assert.notEqual(newVisitor().id, ann.id);
});

test("a cookie that is missing, changed or signed with another secret names nobody", () => {
  const { id, cookie } = newVisitor();
  const [, signature] = cookie.split(".");
  const other = newVisitor();
  for (const bad of [undefined, "", ".", id, `${id}.`, `${other.id}.${signature}`, `${cookie}x`, cookie.slice(0, -1), `.${signature}`]) assert.equal(visitorOf(bad), null, String(bad));
  process.env.LAB_SECRET = "another-secret-of-at-least-32-characters";
  assert.equal(visitorOf(cookie), null);
});

test("without a long enough secret nothing is signed or accepted", () => {
  const { cookie } = newVisitor();
  for (const secret of [undefined, "", "   ", "short"]) {
    if (secret === undefined) delete process.env.LAB_SECRET;
    else process.env.LAB_SECRET = secret;
    assert.throws(() => labSettings(), /LAB_SECRET/);
    assert.throws(() => newVisitor(), /LAB_SECRET/);
    assert.throws(() => visitorOf(cookie), /LAB_SECRET/);
  }
});

test("what a crash does has to be chosen", () => {
  for (const mode of ["exit", "halt"]) {
    process.env.LAB_CRASH = mode;
    assert.equal(labSettings().crash, mode);
  }
  for (const mode of ["", "kill"]) {
    process.env.LAB_CRASH = mode;
    assert.throws(() => labSettings(), /LAB_CRASH/);
  }
});

test("the daily number of runs is low unless it is set, and nonsense is refused", () => {
  assert.equal(labSettings().dailyRuns, 20);
  process.env.LAB_DAILY_RUNS = "0";
  assert.equal(labSettings().dailyRuns, 0);
  for (const bad of ["-1", "many", "1.5"]) {
    process.env.LAB_DAILY_RUNS = bad;
    assert.throws(() => labSettings(), /LAB_DAILY_RUNS/);
  }
});
