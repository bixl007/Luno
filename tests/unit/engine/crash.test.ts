import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execute } from "@/lib/engine/execute";
import { followRun } from "@/lib/engine/reader";
import { loadRun } from "@/lib/engine/store";
import { textOf } from "@/lib/engine/transcript";
import type { Db, EngineDeps, Model, RunEvent, RunRow } from "@/lib/engine/types";
import { createTestDb } from "../../helpers/pglite";
import { accepted, addPerson, everything } from "../../helpers/engine";
import { createWorld, depsWith, faulty, slowTool, type Fault } from "../../helpers/world";

// One reply with an opening search, a round of two tools and a long answer, broken at every database call its worker
// makes, in every way a call can break. A page follows the run and starts another worker when it needs one.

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

const INTRO = "Let me look that up for you 😀.";
const ANSWER = Array.from({ length: 60 }, (_, i) => `Fact ${i} is about thing number ${i * 7} 🎉.`).join(" ");
const SOURCE = { title: "T", url: "https://example.com" };

/** Always gives the same answer, and continues a half-written one from exactly where it stopped. */
const steady = (clock: EngineDeps["clock"]): Model => ({
  stream: async ({ steps, soFar, signal }, onText) => {
    const asks = !steps.some((step) => step.kind === "model");
    const whole = asks ? INTRO : ANSWER;
    assert.ok(whole.startsWith(soFar), `asked to continue something it never wrote: ${soFar.slice(-40)}`);
    for (let i = soFar.length; i < whole.length; i += 101) {
      await clock.sleep(90, signal);
      signal.throwIfAborted();
      onText(whole.slice(i, i + 101)); // cuts some of the emoji in two
    }
    const toolCalls = asks ? ["a", "b"].map((q) => ({ id: q, name: "look", args: { q } })) : [];
    return { text: whole.slice(soFar.length), toolCalls, model: "steady" };
  },
});
const depsFor = (worker: { db: Db; clock: EngineDeps["clock"] }) =>
  depsWith(worker, {
    model: steady(worker.clock),
    tools: { look: slowTool(worker.clock, 700, async ({ q }) => ({ result: q, sources: [SOURCE] })).tool },
    opening: async () => [{ id: "o", name: "look", args: { q: "first" } }],
  });

/** Runs one reply whose first worker breaks. Returns what the page saw, or null when the reply never made that many calls. */
async function broken(fault: Fault, at: number) {
  await pg.reset();
  world.reset();
  await addPerson(world.db, "ann");
  const run = await accepted(world.db);
  const worker = faulty(world, fault, at);
  const workers = [execute(run.id, depsFor(worker), { startedAt: world.clock.now() }).catch(() => {})];
  const seen: RunEvent[] = [];
  const page = (async () => {
    await world.clock.sleep(1);
    const signal = new AbortController().signal;
    const onClaimable = () => void workers.push(execute(run.id, depsFor(world), { startedAt: world.clock.now() }));
    for await (const event of followRun(run.id, 0, world, { signal, onClaimable })) seen.push(event);
  })();
  await world.until(page);
  await world.until(Promise.all([worker.late, ...(worker.dead ? workers.slice(1) : workers)]));
  if (!worker.dead) assert.deepEqual(await world.busy(), { sleepers: 0, queries: 0 }, "nothing keeps running");
  return worker.calls < at ? null : { run, seen, worker };
}

/** What has to be true of every run that ended. */
async function check({ id }: RunRow, seen: RunEvent[]) {
  const run = (await loadRun(world.db, id))!;
  const events = await pg.query<RunEvent & { epoch: number }>(`SELECT seq, epoch, type, data FROM "RunEvent" WHERE "runId" = $1 ORDER BY seq`, [id]);
  const messages = await pg.query(`SELECT content, sources FROM "Message" WHERE "runId" = $1`, [id]);

  assert.equal(messages.length, 1, "one answer");
  const ends = events.filter((e) => e.type === "end");
  assert.ok(ends.length === 1 && ends[0].type === "end" && events.at(-1) === ends[0], "one end, and it is last");
  assert.equal(run.status, ends[0].data.status);
  assert.deepEqual(events.map((e) => e.seq), Array.from({ length: run.seq }, (_, i) => i + 1), "no gaps or repeats");
  assert.ok(events.every((e, i) => i === 0 || e.epoch >= events[i - 1].epoch), "nothing from an old worker after a new one");
  assert.equal(events.filter((e) => e.type === "takeover").length, run.takeovers, "every takeover is told");
  assert.equal(messages[0].content, textOf(events), "the log and the message are the same text");
  assert.deepEqual(seen, events.map(({ seq, type, data }) => ({ seq, type, data })), "the page saw the log");
  const finished = new Set<number>();
  for (const e of events) {
    if (e.type !== "step") continue;
    assert.ok(!finished.has(e.data.step), `step ${e.data.step} went on after it was finished`);
    if (e.data.state !== "started") finished.add(e.data.step);
  }
  assert.equal((await pg.query(`SELECT count FROM "Usage"`))[0].count, 1);
  return { run, content: messages[0].content as string, sources: messages[0].sources };
}

for (const fault of ["refused", "answer lost", "dies before", "dies after", "is slow", "freezes", 100, 400, 20_000] as const) {
  test(`a worker whose database call is broken (${typeof fault === "number" ? `lands ${fault} ms late` : fault}), at any call, leaves a complete answer`, async () => {
    let at = 1;
    for (; ; at++) {
      const result = await broken(fault, at);
      if (!result) break;
      const where = `${fault} at call ${at}`;
      const { run, content, sources } = await check(result.run, result.seen).catch((error) => {
        throw new Error(`${where}: ${error.message}`, { cause: error });
      });
      assert.equal(content, `${INTRO}\n\n${ANSWER}`, where);
      assert.deepEqual([run.status, sources], ["done", [SOURCE]], where);
      // A worker that lives goes on by itself, unless it never learned that it had the run.
      if (at > 1 && (typeof fault === "number" || fault === "is slow" || fault === "refused" || fault === "answer lost")) assert.equal(run.epoch, 1, where);
      else assert.ok(run.epoch <= 2 && run.takeovers <= 1, where);
    }
    assert.ok(at > 20, `only ${at - 1} calls were tried`);

  });
}

test("Stop at any moment ends the run once, with the text that was saved", async () => {
  const statuses = new Set<string>();
  for (let at = 1; ; at++) {
    const result = await broken(() => pg.query(`UPDATE "Run" SET "stopRequested" = true WHERE status IN ('queued', 'running')`), at);
    if (!result) break;
    const { run, content } = await check(result.run, result.seen);
    statuses.add(run.status);
    assert.ok(`${INTRO}\n\n${ANSWER}`.startsWith(content), `at call ${at}`);
  }
  assert.deepEqual([...statuses].sort(), ["done", "stopped"]);
});

test("deleting the chat or the account at any moment stops the worker, and nothing comes back", async () => {
  for (const [what, people] of [[`DELETE FROM "Chat"`, 2], [`DELETE FROM "User" WHERE id = 'ann'`, 1]] as const) {
    for (let at = 1; ; at++) {
      const result = await broken(() => pg.query(what), at);
      if (!result) break;
      const all = await everything(world.db);
      assert.deepEqual([all.User.length, all.Chat, all.Message, all.Run, all.RunStep, all.RunEvent], [people, [], [], [], [], []], `at call ${at}`);
    }
  }
});
