import assert from "node:assert/strict";
import { test } from "node:test";
import { REAL_FAULTS, realRound } from "../../sim/real/controller";
import { RULES } from "../../sim/rules";

test("server processes that are killed and frozen on a real Postgres break none of the simulator's rules", async () => {
  const { violations, faults, checked, takeovers } = await realRound(1, 30_000);
  assert.deepEqual(violations, []);
  assert.deepEqual(REAL_FAULTS.slice(0, 2).filter((kind) => !faults[kind]), [], "failures that never happened");
  assert.deepEqual(RULES.filter((_, i) => !checked[i]), [], "rules that looked at nothing");
  assert.ok(takeovers > 0);
});
