import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { RULES } from "../../../sim/rules";
import { createSimulator, type SeedResult } from "../../../sim/run";

let sim: Awaited<ReturnType<typeof createSimulator>>;
before(async () => void (sim = await createSimulator()));
after(() => sim.close());

// Few, because this runs before every commit. That every kind of failure happens is checked by the large run.
const SEEDS = 50;

test(`${SEEDS} seeds break no rule, and every rule looks at something`, async () => {
  const results: SeedResult[] = [];
  for (let seed = 1; seed <= SEEDS; seed++) results.push(await sim.runSeed(seed));
  assert.deepEqual(results.flatMap(({ seed, violations }) => violations.map((v) => `seed ${seed}, rule ${v.rule}: ${v.what}`)), []);
  assert.deepEqual(RULES.filter((_, i) => !results.some(({ checked }) => checked[i])), [], "rules that looked at nothing");
});

// What broke a rule in the first large runs. Seeds do something else when the engine changes, so some have replaced the
// ones that were found first (2093, 3279 and 1402).
const FOUND = {
  319: "a send that lands after its chat was deleted does not bring the chat back",
  371: "nor when its answer came from a repeated send",
  1016: "code asked for before another tool does not stop the worker",
  3561: "a send made twice is answered twice, and nobody watches its run until the chat is opened",
  4241: "a frozen server saves a send after every chat was opened again",
  910: "a send lands late, after every chat was opened again: its run ends once somebody opens the chat",
};
for (const [seed, what] of Object.entries(FOUND))
  test(`seed ${seed}: ${what}`, async () => assert.deepEqual((await sim.runSeed(Number(seed))).violations, []));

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
