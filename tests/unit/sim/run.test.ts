import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { FAULTS } from "../../../sim/faults";
import { RULES } from "../../../sim/rules";
import { createSimulator, type SeedResult } from "../../../sim/run";

let sim: Awaited<ReturnType<typeof createSimulator>>;
before(async () => void (sim = await createSimulator()));
after(() => sim.close());

const SEEDS = 200;

test(`${SEEDS} seeds break no rule, every kind of failure happens and every rule looks at something`, async () => {
  const results: SeedResult[] = [];
  for (let seed = 1; seed <= SEEDS; seed++) results.push(await sim.runSeed(seed));
  assert.deepEqual(results.flatMap(({ seed, violations }) => violations.map((v) => `seed ${seed}, rule ${v.rule}: ${v.what}`)), []);
  assert.deepEqual(FAULTS.filter((kind) => !results.some(({ faults }) => faults[kind])), [], "failures that never happened");
  assert.deepEqual(RULES.filter((_, i) => !results.some(({ checked }) => checked[i])), [], "rules that looked at nothing");
});

test("the same seed gives the same run, and another seed another one", async () => {
  const seeds = [1, 2, 3, 17, 99];
  const hashes = async () => {
    const all: string[] = [];
    for (const seed of seeds) all.push((await sim.runSeed(seed)).hash);
    return all;
  };
  const first = await hashes();
  assert.deepEqual(await hashes(), first);
  assert.equal(new Set(first).size, seeds.length);
});
