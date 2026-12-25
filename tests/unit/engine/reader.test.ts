import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { followRun } from "@/lib/engine/reader";
import { append, claim, finishRun, release, type Position, type Progress } from "@/lib/engine/store";
import type { RunEvent } from "@/lib/engine/types";
import { createTestDb } from "../../helpers/pglite";
import { accepted, addPerson } from "../../helpers/engine";
import { createWorld } from "../../helpers/world";

let pg: Awaited<ReturnType<typeof createTestDb>>;
let world: Awaited<ReturnType<typeof createWorld>>;
before(async () => {
  pg = await createTestDb();
  world = await createWorld(pg);
});
beforeEach(async () => {
  await pg.reset();
  world.reset();
  await addPerson(world.db, "ann");
});
after(() => pg.close());

const text = (text: string): Progress => ({ type: "text", data: { step: 0, text } });
const working = async () => {
  const run = (await claim(world.db, (await accepted(world.db)).id))!;
  return { runId: run.id, epoch: 1, seq: 0 } as Position;
};
const finish = (at: Position) => finishRun(world.db, at, { status: "done", content: "abc", sources: [], events: [] });

/** Follows a run in the background and notes what came at which time. */
function follow(runId: string, after = 0) {
  const start = world.clock.now();
  const stop = new AbortController();
  const seen: RunEvent[] = [];
  const times: number[] = [];
  let claimable = 0;
  const done = (async () => {
    for await (const event of followRun(runId, after, world, { signal: stop.signal, onClaimable: () => void claimable++ })) {
      seen.push(event);
      times.push(world.clock.now() - start);
    }
  })();
  return { seen, times, stop, done, claimable: () => claimable };
}

test("a reader gets what is saved, then new events within 250 ms, and ends after the end", async () => {
  const at = await working();
  await append(world.db, at, [text("a"), text("b")]);
  const reader = follow(at.runId);
  await world.pass(100);
  assert.deepEqual(reader.seen.map((e) => e.seq), [1, 2]);
  await append(world.db, { ...at, seq: 2 }, [text("c")]);
  await world.pass(200);
  await finish({ ...at, seq: 3 });
  await world.until(reader.done);
  assert.deepEqual(reader.seen.map((e) => [e.seq, e.type]), [[1, "text"], [2, "text"], [3, "text"], [4, "end"]]);
  assert.deepEqual(reader.times, [0, 0, 250, 500]);
  assert.equal(reader.claimable(), 0);
  assert.deepEqual(await world.busy(), { sleepers: 0, queries: 0 });
});

test("a reader that comes back gets only what it has not seen", async () => {
  const at = await working();
  await append(world.db, at, [text("a"), text("b"), text("c")]);
  await finish({ ...at, seq: 3 });
  for (const [after, seqs] of [[0, [1, 2, 3, 4]], [2, [3, 4]], [4, []]] as const) {
    const reader = follow(at.runId, after);
    await world.until(reader.done);
    assert.deepEqual(reader.seen.map((e) => e.seq), seqs);
  }
});

test("a waiting run is looked at once a second", async () => {
  const at = await working();
  await pg.query(`UPDATE "Run" SET status = 'waiting', "leaseUntil" = '2026-01-01T12:02:00Z'`);
  const reader = follow(at.runId);
  await world.pass(300);
  await pg.query(`INSERT INTO "RunEvent" ("runId", seq, epoch, type, data) VALUES ($1, 1, 1, 'text', '{"step":0,"text":"x"}')`, [at.runId]);
  await world.pass(1000);
  assert.deepEqual(reader.times, [1000]);
  reader.stop.abort();
  await world.until(reader.done);
});

test("a reader says when the run needs a worker: queued, handed over, or its lease ran out", async () => {
  const run = await accepted(world.db);
  const reader = follow(run.id);
  await world.pass(1);
  assert.equal(reader.claimable(), 1);
  await claim(world.db, run.id);
  await world.pass(7000);
  assert.equal(reader.claimable(), 1);
  await world.pass(1500);
  assert.ok(reader.claimable() > 1);

  await claim(world.db, run.id);
  await world.pass(300);
  const before = reader.claimable();
  await world.pass(1000);
  assert.equal(reader.claimable(), before);
  await release(world.db, { runId: run.id, epoch: 2, seq: 0 });
  await world.pass(300);
  assert.ok(reader.claimable() > before);
  reader.stop.abort();
  await world.until(reader.done);
});

test("a reader stops when its run is deleted or it is told to", async () => {
  const at = await working();
  const deleted = follow(at.runId);
  const left = follow(at.runId);
  await world.pass(100);
  left.stop.abort();
  await world.until(left.done);
  await pg.query(`DELETE FROM "Chat"`);
  await world.until(deleted.done);
  assert.deepEqual(await world.busy(), { sleepers: 0, queries: 0 });
});
