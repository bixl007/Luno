import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PrismaClient } from "@/generated/prisma";
import { followRun } from "@/lib/engine/reader";
import { createRun, finishWaiting, requestStop } from "@/lib/engine/store";
import type { Clock, Db } from "@/lib/engine/types";
import { addPerson, send } from "../../tests/helpers/engine";
import { withMigratedDatabase } from "../../tests/helpers/testDatabase";
import { JOURNAL, readRows } from "../journal";
import { createRandom } from "../random";
import type { One } from "../results";
import { check, type Call, type Evidence, type Page } from "../rules";

/** What breaks here. The model also sometimes repeats itself or starts over, which is not counted. */
export const REAL_FAULTS = [
  "server process killed while it works (SIGKILL)",
  "server process frozen past the lease, then woken (SIGSTOP, SIGCONT)",
  "reader disconnects",
  "second tab",
  "same send twice",
  "stop",
  "chat deleted",
] as const;

const CHATS = 8;
const PROCESSES = 3;
/** Far longer than the lease of 8 seconds and a wake-up, for whatever is left when the failures stop. */
const HEALING_MS = 90_000;
const clock: Clock = { now: () => Date.now(), sleep: (ms, signal) => delay(ms, undefined, { signal }).catch(() => {}) };

/**
 * One round on a real Postgres: server processes take the runs of several chats at once, and for `breakFor` ms they are
 * killed and frozen at moments that the seed picks. The seed does not fix the timing here, so a round cannot be replayed.
 */
export async function realRound(seed: number, breakFor: number): Promise<One> {
  let result!: One;
  await withMigratedDatabase(async (url) => {
    url.searchParams.set("connection_limit", "10");
    const client = new PrismaClient({ datasourceUrl: url.href });
    const db: Db = { query: (sql, params = []) => client.$queryRawUnsafe(sql, ...params) };
    const random = createRandom(seed);
    const faults: Record<string, number> = Object.fromEntries(REAL_FAULTS.map((kind) => [kind, 0]));
    const count = (kind: (typeof REAL_FAULTS)[number]) => void faults[kind]++;
    const folder = mkdtempSync(join(tmpdir(), "luno-real-"));
    const notes = join(folder, "calls.jsonl");
    const servers = new Set<ChildProcess>();
    let started = 0;
    const serve = () => {
      const child = spawn(process.execPath, ["--import", "tsx", "sim/real/worker.ts", `server${++started}`, String(seed * 1000 + started), notes, String(seed)], {
        env: { ...process.env, DATABASE_URL: url.href },
        stdio: ["ignore", "ignore", "inherit"],
      });
      servers.add(child);
      child.once("exit", () => servers.delete(child));
    };
    const evidence: Omit<Evidence, "rows"> = { pages: [], calls: [], sends: [], deleted: new Set(), stopped: new Set(), hanging: [], crashed: [], hurt: new Set() };
    const { pages, sends, deleted, stopped } = evidence;
    /** Server processes that were killed or frozen, by name. */
    const hurt = new Set<string>();
    const from = Date.now();
    const breaking = () => Date.now() - from < breakFor;
    const giveUp = AbortSignal.timeout(breakFor + HEALING_MS);

    async function follow(name: string, runId: string, steady = false) {
      const page: Page = { name, runId, state: "open", seen: [] };
      pages.push(page);
      while (page.state === "open" && !giveUp.aborted) {
        const left = new AbortController();
        const signal = AbortSignal.any([left.signal, giveUp]);
        const drop = !steady && breaking() && random.chance(0.5);
        if (drop) setTimeout(() => page.state === "open" && breaking() && (count("reader disconnects"), left.abort()), random.int(200, 5000)).unref();
        try {
          for await (const event of followRun(runId, page.seen.at(-1)?.seq ?? 0, { db, clock }, { signal, onClaimable() {} })) {
            page.seen.push(event);
            if (event.type === "end") page.state = "ended";
            // Every open page runs the code a run waits for and sends the result.
            if (event.type === "step" && event.data.state === "waiting") {
              const [{ userId }] = await db.query<{ userId: string }>(`SELECT "userId" FROM "Run" WHERE id = $1`, [runId]);
              await delay(random.int(20, 500));
              await finishWaiting(db, { runId, userId, index: event.data.step, output: { result: { printed: "42" } } });
            }
          }
          if (!signal.aborted && page.state === "open" && deleted.has(runId)) page.state = "gone";
        } catch {}
        if (page.state === "open") await delay(random.int(50, 500));
      }
    }

    async function chat(number: number) {
      let chatId: number | undefined;
      for (let n = 0; breaking(); n++) {
        const key = `${number}-${n}`;
        const once = async (tab: string) => {
          const answer = await createRun(db, { ...send({ chatId, content: `Question ${key}` }), runId: `run-${key}-${tab}`, clientKey: key, userId: `person${number}`, limits: { replies: 1e6, research: 0, researchForEveryone: 0, storageBytes: 0 } });
          if ("run" in answer) sends.push({ key, runId: answer.run.id });
          return answer;
        };
        const twice = random.chance(0.4);
        if (twice) count("same send twice");
        const [answer] = await Promise.all(twice ? [once("a"), once("b")] : [once("a")]);
        if (!("run" in answer)) return void evidence.hanging.push(`the send ${key} was refused: ${answer.kind}`);
        const { id } = answer.run;
        chatId = answer.chat.id;
        const watching = [follow(`page ${key}`, id)];
        if (random.chance(0.4)) count("second tab"), watching.push(follow(`second tab ${key}`, id));
        if (random.chance(0.15)) {
          await delay(random.int(100, 4000));
          stopped.add(id);
          count("stop");
          await requestStop(db, id, `person${number}`);
        }
        if (random.chance(0.08)) {
          await delay(random.int(100, 4000));
          const [{ ids }] = await db.query<{ ids: string[] }>(`DELETE FROM "Chat" WHERE id = $1 RETURNING ARRAY(SELECT id FROM "Run" WHERE "chatId" = $1) AS ids`, [chatId]);
          for (const gone of ids) deleted.add(gone);
          count("chat deleted");
          chatId = undefined;
        }
        await Promise.all(watching);
      }
    }

    async function breakServers() {
      for (let kill = true; breaking(); ) {
        await delay(random.int(500, 2500));
        const child = random.pick([...servers]);
        // Only a process that holds a run counts.
        const holds = await db.query(`SELECT 1 FROM "Run" r WHERE status = 'running' AND "leaseUntil" > engine_now() AND split_part((SELECT writer FROM "SimWrite" w WHERE w.run = r.id AND NOT w."onlyStop" IS TRUE ORDER BY n DESC LIMIT 1), '.', 1) = $1`, [child.spawnargs[4]]);
        if (!holds.length) continue;
        hurt.add(child.spawnargs[4]);
        if (kill) {
          child.kill("SIGKILL");
          count("server process killed while it works (SIGKILL)");
          serve();
        } else {
          child.kill("SIGSTOP");
          await delay(random.int(8200, 11_000));
          child.kill("SIGCONT");
          count("server process frozen past the lease, then woken (SIGSTOP, SIGCONT)");
        }
        kill = !kill;
      }
    }

    try {
      for (const sql of JOURNAL.split(/;\n(?=CREATE)/)) await client.$executeRawUnsafe(sql);
      for (let i = 0; i < CHATS; i++) await addPerson(db, `person${i}`);
      for (let i = 0; i < PROCESSES; i++) serve();
      await Promise.all([...Array.from({ length: CHATS }, (_, i) => chat(i)), breakServers()]);
      const runs = await db.query<{ id: string }>(`SELECT id FROM "Run" ORDER BY id`);
      await Promise.all(runs.map(({ id }) => follow(`later ${id}`, id, true)));
      // Whoever was replaced may still be busy: it gets a moment to write something it should not.
      await delay(3000);
      for (const child of servers) child.kill("SIGKILL");
      const rows = await readRows(db);
      const calls = new Map<string, Call>();
      for (const line of readFileSync(notes, "utf8").split("\n").filter(Boolean)) {
        const { id, error, ...call } = JSON.parse(line);
        if (error) {
          // Only a claim whose answer came too late, because its process was frozen, may fail.
          if (!hurt.has(error.split(".")[0])) evidence.crashed.push(error);
          continue;
        }
        calls.set(id, call); // the last note about a call holds all of it
      }
      for (const { writer } of rows.writes) if (hurt.has(writer.split(".")[0])) evidence.hurt.add(writer);
      const { violations, checked } = check({ ...evidence, rows, calls: [...calls.values()] });
      result = {
        seed,
        faults,
        statements: rows.writes.length,
        runs: rows.runs.length + deleted.size,
        endings: Object.fromEntries(["done", "failed", "stopped"].map((status) => [status, rows.runs.filter((r) => r.status === status).length])),
        resets: rows.events.filter(({ type }) => type === "reset").length,
        takeovers: rows.runs.reduce((sum, run) => sum + run.takeovers, 0),
        violations,
        checked,
      };
    } finally {
      for (const child of servers) child.kill("SIGKILL");
      await client.$disconnect();
      rmSync(folder, { recursive: true });
    }
  });
  return result;
}
