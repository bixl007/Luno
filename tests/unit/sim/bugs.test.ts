import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { BUGS, seedsToCatch } from "../../../sim/bugs";
import { RULES } from "../../../sim/rules";
import { createSimulator } from "../../../sim/run";

// The simulator is only worth something if it finds bugs that are there. run.test.ts shows that the engine as it is
// breaks no rule on the same seeds.

let sim: Awaited<ReturnType<typeof createSimulator>>;
before(async () => void (sim = await createSimulator()));
after(() => sim.close());

test("there is a deliberate bug for every rule", () => assert.deepEqual([...new Set(BUGS.map(({ rule }) => rule))].sort(), RULES.map((_, i) => i + 1)));

for (const bug of BUGS)
  test(`finds the bug: ${bug.name}`, async () => {
    const { seeds, what } = await seedsToCatch(sim, bug);
    assert.ok(what, `rule ${bug.rule} was not broken in ${seeds} seeds`);
  });
