import { appendFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { PrismaClient } from "@/generated/prisma";
import { execute } from "@/lib/engine/execute";
import type { Clock, Db } from "@/lib/engine/types";
import type { Faults } from "../faults";
import { depsOf } from "../model";
import { createRandom } from "../random";
import type { Call } from "../rules";

// One server process of the test with real processes: takes every run that needs a worker, until it is killed.
// Arguments: its name, the seed, the file for its notes.

const [name, seed, notes] = [process.argv[2], Number(process.argv[3]), process.argv[4]];
const clock: Clock = { now: () => Date.now(), sleep: (ms, signal) => delay(ms, undefined, { signal }).catch(() => {}) };
const random = createRandom(seed);
// Here only processes break. The model still sometimes repeats itself, starts over or has nothing to add.
const faults = { flaky: () => false, chance: (p: number) => random.chance(p), count() {} } as unknown as Faults;

function connect(application: string, connections: number) {
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.set("application_name", application);
  url.searchParams.set("connection_limit", String(connections));
  const client = new PrismaClient({ datasourceUrl: url.href });
  const db: Db = { query: (sql, params = []) => client.$queryRawUnsafe(sql, ...params) };
  return { client, db };
}

async function work(runId: string, worker: string) {
  // A connection name for each claim, so that the database's own journal can tell them apart.
  const { client, db } = connect(worker, 2);
  // Written at once and synchronously, at the start and with every change: a killed process has no time to say anything.
  const save = (call: Call) => appendFileSync(notes, `${JSON.stringify({ id: `${worker} ${call.step} ${call.at}`, ...call })}\n`);
  const record = (call: Call) => (save(call), new Proxy(call, { set: (target, key, value) => (Reflect.set(target, key, value), save(target), true) }));
  try {
    await execute(runId, depsOf({ name: worker, clock, db }, { seed: Number(process.argv[5]), random, faults, record, note() {} }), { startedAt: Date.now() });
  } catch (error) {
    appendFileSync(notes, `${JSON.stringify({ error: `${worker} on ${runId}: ${(error as Error).message}` })}\n`);
  } finally {
    await client.$disconnect();
  }
}

async function main() {
  const { db } = connect(name, 2);
  const mine = new Set<string>();
  for (let n = 0; ; await delay(random.int(100, 300))) {
    const open = await db
      .query<{ id: string }>(`SELECT id FROM "Run" WHERE status = 'queued' OR (status = 'running' AND "leaseUntil" < engine_now())`)
      .catch(() => []);
    for (const { id } of open) {
      if (mine.has(id)) continue;
      mine.add(id);
      void work(id, `${name}.${++n}`).finally(() => mine.delete(id));
    }
  }
}
void main();
