import assert from "node:assert/strict";
import { test } from "node:test";
import { createRandom } from "../../../sim/random";
import { createScheduler, Process } from "../../../sim/scheduler";

const world = (seed = 1) => {
  const random = createRandom(seed);
  return createScheduler(random);
};

test("time jumps to the next thing that is due, and a sleep ends early when it is aborted", async () => {
  const s = world();
  const clock = s.clockOf(null);
  const from = clock.now();
  const woke: [string, number][] = [];
  const stop = new AbortController();
  void clock.sleep(60_000).then(() => (woke.push(["long", clock.now() - from]), stop.abort()));
  void clock.sleep(500_000, stop.signal).then(() => woke.push(["aborted", clock.now() - from]));
  await s.run(Infinity);
  assert.deepEqual(woke.map(([name]) => name), ["long", "aborted"]);
  assert.equal(woke[1][1], woke[0][1]);
  assert.ok(woke[0][1] >= 60_000 && woke[0][1] < 60_100);
});

test("a dead process never hears anything again, and a frozen one hears it when it wakes", async () => {
  const s = world();
  const [dead, frozen] = [new Process("a", 0), new Process("b", 0)];
  const heard: [string, number][] = [];
  const from = s.now();
  void s.clockOf(dead).sleep(100).then(() => heard.push(["dead", s.now() - from]));
  void s.clockOf(frozen).sleep(100).then(() => heard.push(["frozen", s.now() - from]));
  dead.kill();
  frozen.frozenUntil = from + 9000;
  await s.run(Infinity);
  assert.equal(heard.length, 1);
  assert.ok(heard[0][0] === "frozen" && heard[0][1] >= 9000);
});

test("the seed decides the order of things that are due together", async () => {
  const order = async (seed: number) => {
    const s = world(seed);
    const seen: number[] = [];
    for (let i = 0; i < 8; i++) s.post(null, 5, `thing ${i}`, () => void seen.push(i));
    await s.run(Infinity);
    return seen.join("");
  };
  assert.equal(await order(1), await order(1));
  assert.ok(new Set(await Promise.all([1, 2, 3, 4, 5].map(order))).size > 1);
});

test("what is not done by the limit is reported", async () => {
  const s = world();
  s.post(null, 5000, "too late", () => {});
  assert.deepEqual(await s.run(s.now() + 1000), ["too late"]);
});
