import { createHash } from "node:crypto";
import * as engine from "@/lib/engine/execute";
import * as reader from "@/lib/engine/reader";
import * as store from "@/lib/engine/store";
import type { Db, RunEvent } from "@/lib/engine/types";
import { createTestDb } from "../tests/helpers/pglite";
import { addPerson, send } from "../tests/helpers/engine";
import { createFaults, kindOf, type FaultKind } from "./faults";
import { JOURNAL, readRows } from "./journal";
import { depsOf } from "./model";
import { createRandom } from "./random";
import { check, type Call, type Evidence, type Page, type Violation } from "./rules";
import { createScheduler, Process, START, type Item } from "./scheduler";

export type Engine = Pick<typeof engine, "execute"> & Pick<typeof reader, "followRun"> & Pick<typeof store, "createRun" | "requestStop" | "findAbandoned" | "finishWaiting">;
export type Options = {
  /** Another engine than the real one: a copy with a deliberate bug. */
  engine?: Engine;
  /** A deliberate bug: the memory is saved in a statement of its own. */
  memoryApart?: boolean;
  trace?: boolean;
};
export type SeedResult = {
  seed: number;
  /** Of everything that happened and of every row at the end. */
  hash: string;
  faults: Partial<Record<FaultKind, number>>;
  /** Statements sent to the database. */
  statements: number;
  runs: number;
  /** How the runs ended. */
  endings: Record<string, number>;
  resets: number;
  takeovers: number;
  violations: Violation[];
  /** How many things each rule looked at. */
  checked: number[];
  trace?: string[];
};

const REAL: Engine = { ...engine, ...reader, ...store };
/** Everything has to be over this long after the failures stop: a silent model, a paused run and a frozen worker one after another, with room to spare. */
const HEALING_MS = 15 * 60_000;
/** The host ends a request after 300 seconds; the reader's route closes earlier and the page opens it again. */
const CONNECTION_MS = 270_000;

/** One database for many seeds. PGlite has one connection, so statements never overlap here. */
export async function createSimulator() {
  const pg = await createTestDb();
  await pg.exec(`CREATE OR REPLACE FUNCTION engine_now() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$ SELECT current_setting('sim.now')::timestamptz $$; ${JOURNAL}`);
  return {
    runSeed: (seed: number, options: Options = {}) => runSeed(pg, seed, options),
    close: () => pg.close(),
  };
}

async function runSeed(pg: Awaited<ReturnType<typeof createTestDb>>, seed: number, { engine = REAL, memoryApart = false, trace }: Options): Promise<SeedResult> {
  const random = createRandom(seed);
  const scheduler = createScheduler(random);
  const { now, post } = scheduler;
  const healAt = START + random.int(8000, 60_000);
  const faults = createFaults(random, now, healAt);
  const lines: string[] = [];
  const note = (what: string) => void lines.push(`${String(now() - START).padStart(7)} ${what}`);

  const calls: Call[] = [];
  const pages: Page[] = [];
  const sends: Evidence["sends"] = [];
  const stopped = new Set<string>();
  const deleted = new Set<string>();
  const working = new Set<{ name: string; process: Process }>();
  let statements = 0;
  let lateSend = false;
  /** What was done to each worker: whether its claim was disturbed, whether it went on after it, and whether it was cut off. */
  const workers = new Map<string, { process: Process; claimHurt: boolean; wentOn: boolean; cutOff: boolean }>();
  const crashed: string[] = [];
  /** For each run, who took it last and whether that worker has written since. */
  const held = new Map<string, { writer: string; wrote: boolean }>();
  /** Workers that froze with a run, and the write they will wake up with. */
  const asleep = new Map<string, { process: Process; item: Item }>();

  /** Runs one statement in the database, on the connection of `writer`. */
  async function run<T>(writer: string, sql: string, params?: unknown[]): Promise<T[]> {
    statements++;
    await pg.exec(`SET sim.now = '${new Date(now()).toISOString()}'; SET application_name = '${writer}'`);
    return pg.query<T>(sql, params);
  }
  const direct: Db = { query: (sql, params) => run("sim", sql, params) };

  await pg.exec('TRUNCATE "User", "SimWrite" RESTART IDENTITY CASCADE');
  await addPerson(direct, "ann");

  // --- Servers

  let made = 0;
  const server = (what: string) => new Process(`${what}${++made}`, now() - (faults.chance(0.1) ? random.int(200_000, 269_000) : 0));
  const never = new Promise<never>(() => {});

  /** The database as one worker or request reaches it: every statement takes time and may break. */
  function dbOf(process: Process, writer: string): Db {
    let holds = false;
    return {
      query: <T>(sql: string, params: unknown[] = []) =>
        new Promise<T[]>((resolve, reject) => {
          const kind = kindOf(sql, params);
          const label = `${writer} ${kind ?? "reads"}`;
          const answer = (what: string, tell: () => void) => void post(process, random.int(1, 25), what, tell);
          const fail = (why: string) => answer(why, () => reject(new Error(why)));
          const go = async () => {
            const rows = await run<T>(writer, sql, params);
            if (kind) note(`${label}${rows.length ? "" : ": nothing"}`);
            const runId = String(params[0]);
            const holder = held.get(runId);
            if (kind === "claim" && rows.length) {
              holds = true;
              held.set(runId, { writer, wrote: false });
              // The moment before the new worker's first write: the event number still fits the old worker, too.
              const old = asleep.get(runId);
              if (old && old.process !== process && faults.chance(0.8)) scheduler.wake(old.process, old.item, random.int(0, 40));
              asleep.delete(runId);
            } else if (holder?.writer === writer) holder.wrote ||= rows.length > 0 && kind !== "renew";
            else if (holder && !holder.wrote && holds && kind) faults.count("replaced worker writes before the new one's first write");
            if (kind === "release" && rows.length) faults.count("worker runs out of time");
            const [sent] = kind === "create" ? (rows as unknown as { kind: string; run: { id: string } }[]) : [];
            // A send that is saved after every chat was opened again: its run waits for somebody to open the chat, as intended.
            if (sent?.kind === "created" && now() >= healAt) later(random.int(0, 5000), "a chat is opened once more", () => void follow("last", sent.run.id));
            if (kind === "delete") for (const { ids } of rows as { ids: string[] }[]) for (const id of ids) deleted.add(id);
            return rows;
          };
          const finish = async () => {
            // A statement that fails in the database fails for the worker, never for the simulator.
            const rows = await go().catch((error: Error) => (note(`${label}: ${error.message}`), error));
            if (rows instanceof Error) fail(rows.message);
            else answer("is answered", () => resolve(rows));
          };
          post(process, random.int(1, 25), label, async () => {
            const fault = faults.database(kind, process);
            const me = workers.get(writer);
            if (me && kind === "claim") me.claimHurt ||= fault !== undefined || process.frozenUntil > 0;
            else if (me) me.wentOn = true;
            // One refusal or one lost answer is not enough to lose a run: the worker tries again.
            if (me && (fault === "never answers" || fault === "lands late" || faults.outage())) me.cutOff = true;
            if (fault) note(`${label}: ${fault}`);
            if (fault === "refused") return faults.count("database refuses a call"), fail("the database refused the call");
            if (fault === "never answers") {
              faults.count(writer.startsWith("reader") ? "reader's query never answers" : "query never answers");
              // Nobody can know whether it did anything.
              if (random.chance(0.5)) await go().catch((error: Error) => note(`${label}: ${error.message}`));
              return;
            }
            if (fault === "dies before") return faults.count("worker dies before a write"), process.kill();
            if (fault === "dies after") {
              const rows = await go().catch(() => []);
              if (rows.length) faults.count("worker dies after a write succeeded");
              return process.kill();
            }
            if (fault === "answer lost") {
              const rows = await go().catch(() => []);
              if (rows.length) faults.count("answer to a successful write is lost");
              return fail("the connection was lost");
            }
            if (fault === "lands late") {
              if (kind === "create") lateSend = true;
              post(null, random.int(50, 20_000), `${label}, late`, async () => {
                faults.count("write lands after its connection was lost");
                if (kind === "create" && sends.some(({ key, runId }) => key === params[2] && deleted.has(runId))) faults.count("send lands after its chat was deleted");
                await go().catch((error: Error) => note(`${label}: ${error.message}`));
              });
              // Either the connection drops, or the worker waits until its own patience ends.
              return random.chance(0.5) ? fail("the connection was lost") : undefined;
            }
            if (fault === "freezes") {
              const ms = faults.freeze();
              process.frozenUntil = now() + ms;
              const from = now();
              const item = post(process, ms, label, () => {
                note(`${label}: wakes after ${now() - from} ms`);
                if (holds && now() - from > 8000) faults.count("worker freezes past its lease, then writes");
                return finish();
              });
              if (holds) asleep.set(String(params[0]), { process, item });
              return;
            }
            return finish();
          });
        }),
    };
  }

  /** Starts a worker in a server process, as the send route, the reader's route and the stop route do. */
  function work(runId: string, process: Process) {
    const name = `worker${++made}`;
    const me = { name: `${name} in ${process.name} on ${runId}`, process };
    const worker = { name, clock: scheduler.clockOf(process), db: dbOf(process, name) };
    working.add(me);
    workers.set(name, { process, claimHurt: false, wentOn: false, cutOff: false });
    void engine
      .execute(runId, depsOf(worker, { seed, random, faults, record: (call) => (calls.push(call), call), note: (what) => note(`${name}: ${what}`) }, memoryApart), { startedAt: process.startedAt })
      .catch((error: Error) => {
        note(`${name} gives up: ${error.message}`);
        // A claim that fails in the database is the only reason to throw, and then the worker does nothing else.
        const { claimHurt, wentOn } = workers.get(name)!;
        if (wentOn || !claimHurt) crashed.push(`${name} on ${runId}: ${error.message}`);
      })
      .then(() => working.delete(me));
  }

  // --- The browser

  const browser = scheduler.clockOf(null);
  /** One request. Undefined when no answer comes: the server failed, died, or took too long. */
  function ask<T>(what: string, handle: (process: Process, db: Db) => Promise<T>): Promise<T | undefined> {
    const process = server(what);
    return new Promise((resolve) => {
      const tell = (value?: T) => void post(null, random.int(1, 60), `${process.name} answers`, () => resolve(value));
      process.onDeath(() => tell());
      post(null, 12_000, `${process.name} takes too long`, () => resolve(undefined));
      post(process, random.int(1, 60), what, () => void handle(process, dbOf(process, process.name)).then(tell, () => tell()));
    });
  }
  async function insist<T>(what: string, handle: (process: Process, db: Db) => Promise<T>): Promise<T> {
    for (;;) {
      const answer = await ask(what, handle);
      if (answer !== undefined) return answer;
      await browser.sleep(1000);
    }
  }

  /** Sends a message until it is answered, always with the same key, and follows the run that is made or already there. */
  async function say(tab: string, key: string, chatId?: number) {
    let tries = 0;
    const once = () =>
      insist(`send-${key}-`, async (process, db) => {
        const result = await engine.createRun(db, send({ runId: `run-${key}-${++tries}`, clientKey: key, chatId, content: `Question ${key}` }));
        const runId = "run" in result ? result.run.id : result.kind === "busy" ? result.runId : undefined;
        if (runId) work(runId, process);
        const abandoned = await engine.findAbandoned(db).catch(() => null);
        if (abandoned) work(abandoned, process);
        return { result, runId };
      });
    const twice = faults.chance(0.25);
    if (twice) faults.count("same send twice");
    const answers = await Promise.all(twice ? [once(), once()] : [once()]);
    for (const { result } of answers) if ("run" in result) sends.push({ key, runId: result.run.id });
    note(`${tab} hears ${answers.map(({ result }) => result.kind)}`);
    const { result, runId } = answers[0];
    if (runId) void follow(tab, runId);
    return { runId, chatId: "chat" in result ? result.chat.id : chatId };
  }

  /** A page that shows a run: it reads the log and, whenever that breaks off, reads on from the last number it has. */
  async function follow(tab: string, runId: string): Promise<Page> {
    const page: Page = { name: `${tab} (page ${pages.length + 1})`, runId, state: "open", seen: [] };
    pages.push(page);
    const leaves = faults.chance(0.25);
    let useless = 0;
    while (page.state === "open") {
      const process = server("reader");
      const had = page.seen.length;
      let connected = true;
      let over = false; // the server closed the stream by itself
      const left = new AbortController();
      await new Promise<void>((resolve) => {
        const cut = () => {
          if (!connected) return;
          connected = false;
          post(process, random.int(1, 60), "notices that the page left", () => left.abort());
          resolve();
        };
        const drops = () => {
          if (!connected || !faults.active()) return;
          faults.count("reader disconnects");
          note(`${page.name} disconnects after event ${page.seen.at(-1)?.seq ?? 0}`);
          if (leaves) page.state = "closed";
          cut();
        };
        process.onDeath(() => post(null, random.int(1, 500), `${page.name} loses ${process.name}`, cut));
        post(null, CONNECTION_MS, "the connection is closed in time", cut);
        if (faults.chance(0.35)) post(null, random.int(100, 12_000), `${page.name} drops`, drops);
        const breaksInside = faults.chance(0.15) ? random.int(1, 12) : 0;
        void (async () => {
          let got = 0;
          const follows = { db: dbOf(process, process.name), clock: scheduler.clockOf(process) };
          // The new worker lives in the reader's process or in one of its own.
          const onClaimable = () => work(runId, random.chance(0.5) ? process : server("server"));
          for await (const event of engine.followRun(runId, page.seen.at(-1)?.seq ?? 0, follows, { signal: left.signal, onClaimable })) {
            if (!connected) return;
            page.seen.push(event as RunEvent);
            if (event.type === "end") page.state = "ended";
            if (event.type === "step" && event.data.state === "waiting") runCode(page, event.data.step);
            if (++got === breaksInside) return drops();
          }
          over = true;
        })().then(cut, cut);
      });
      if (page.state !== "open") break;
      if (over) {
        const found = await insist("open-chat-", async (_, db) => (await db.query(`SELECT id FROM "Run" WHERE id = $1`, [runId])).length > 0);
        if (!found) page.state = "gone";
        // A run that is over and never says so: a page cannot do more than ask a few times.
        else if (page.seen.length === had && ++useless === 5) break;
      }
      await browser.sleep(random.int(50, 3000));
    }
    note(`${page.name} ${page.state}`);
    return page;
  }

  /** Runs the code a run waits for, as an open page does, and sends back what came out of it. Two tabs both do. */
  function runCode(page: Page, step: number) {
    if (faults.chance(0.3)) return faults.count("browser never returns a result");
    const slow = faults.chance(0.2);
    if (slow) faults.count("browser returns a result about when the wait ends");
    later(slow ? random.int(110_000, 130_000) : random.int(50, 3000), "the code has run", () => {
      const answered = page.seen.some((e) => e.type === "step" && e.data.step === step && (e.data.state === "finished" || e.data.state === "failed"));
      if (page.state !== "open" || answered) return;
      return insist("code-", async (process, db) => {
        if (await engine.finishWaiting(db, { runId: page.runId, userId: "ann", index: step, output: { result: { printed: "42" } } })) work(page.runId, process);
        return true;
      });
    });
  }

  async function stop(runId: string) {
    stopped.add(runId);
    faults.count("stop");
    await insist("stop-", async (process, db) => {
      const found = await engine.requestStop(db, runId, "ann");
      if (found?.claimable) work(runId, process);
      return true;
    });
  }

  const later = (ms: number, what: string, act: () => unknown) => void post(null, ms, what, () => void act());

  // What the person does.
  void (async () => {
    const first = say("tab A", "a");
    if (random.chance(0.1)) later(random.int(0, 4000), "tab C", () => void say("tab C", "c")); // another chat
    const { runId, chatId } = await first;
    if (!runId || !chatId) return;
    if (faults.chance(0.45)) {
      later(random.int(0, 9000), "a second tab", () => {
        faults.count("second tab");
        void follow("tab B", runId);
        if (random.chance(0.5)) void say("tab B", "b", chatId);
      });
    }
    if (faults.chance(0.25)) later(random.int(0, 9000), "stop", () => stop(runId));
    if (faults.chance(lateSend ? 0.5 : 0.08)) {
      later(random.int(0, 12_000), "delete", async () => {
        faults.count("chat deleted");
        // Notes which runs go with the chat, in the same statement.
        await insist("delete-", async (_, db) => (await db.query(`DELETE FROM "Chat" WHERE id = $1 AND "userId" = 'ann' RETURNING ARRAY(SELECT id FROM "Run" WHERE "chatId" = $1) AS ids`, [chatId]), true));
      });
    }
    if (random.chance(0.25)) later(random.int(3000, 15_000), "the next question", () => void say("tab A", "d", chatId));
  })();
  // The failures stop. Somebody opens every chat again, which is enough to finish what was left.
  post(null, healAt - now(), "the failures stop", async () => {
    note("the failures stop");
    for (const { id } of await direct.query<{ id: string }>(`SELECT id FROM "Run" ORDER BY id`)) later(random.int(0, 5000), "a chat is opened again", () => void follow("later", id));
  });

  const waiting = await scheduler.run(healAt + HEALING_MS);
  const hanging = [...waiting, ...[...working].filter(({ process }) => !process.dead).map(({ name }) => name)];
  const hurt = new Set([...workers].filter(([, w]) => w.process.dead || w.process.frozenUntil > 0 || w.claimHurt || w.cutOff).map(([name]) => name));
  const rows = await readRows(direct);
  const { violations, checked } = check({ rows, pages, calls, sends, deleted, stopped, hanging, crashed, hurt });
  const hash = createHash("sha256").update(lines.join("\n")).update(JSON.stringify([rows, pages, calls])).digest("hex");
  return {
    seed,
    hash,
    faults: faults.counts,
    statements,
    runs: rows.runs.length + deleted.size,
    endings: Object.fromEntries(["done", "failed", "stopped"].map((status) => [status, rows.runs.filter((r) => r.status === status).length])),
    resets: rows.events.filter(({ type }) => type === "reset").length,
    takeovers: rows.runs.reduce((sum, { takeovers }) => sum + takeovers, 0),
    violations,
    checked,
    ...(trace && { trace: [...lines, ...rows.events.map((e) => `${e.runId} ${e.seq} (epoch ${e.epoch}) ${e.type} ${JSON.stringify(e.data).slice(0, 160)}`)] }),
  };
}
