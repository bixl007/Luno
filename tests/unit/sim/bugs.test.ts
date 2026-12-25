import assert from "node:assert/strict";
import { test } from "node:test";
import { BUGS, engineWith } from "../../../sim/bugs";
import { RULES } from "../../../sim/rules";

// That the simulator finds them takes longer: `npm run sim:bugs`, and part of every large run.

test("there is a deliberate bug for every rule", () => assert.deepEqual([...new Set(BUGS.map(({ rule }) => rule))].sort(), RULES.map((_, i) => i + 1)));

test("every deliberate bug still fits the engine's code", async () => {
  for (const { patches = [] } of BUGS) await engineWith(patches);
});
