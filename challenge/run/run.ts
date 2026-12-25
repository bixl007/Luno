// Runs every system through the same failures at the same time: real processes, a real Postgres, one model for all.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, openSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { cpus, loadavg } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PrismaClient } from "@/generated/prisma";
import { localDatabaseUrl } from "../../tests/helpers/testDatabase";
import { openDoor } from "./door";
import { failures, type Failure, type Person, type Server } from "./failures";
import { judge, judgeStop, longestPause, progress } from "./judge";
import { answerTo, questionOf, startModel } from "./model";
import { randomFrom } from "./random";
import { summary, table, type Trial } from "./report";
import { systems, type System } from "./systems";
import { openTab, type Tab } from "./tab";

/** 5 characters each time: a reply takes about 6 seconds. */
const PIECE_MS = 40;
/** The questions are sent within this time, so that the failure meets the replies at different places. */
const SEND_WITHIN_MS = 4000;
const STRIKE_MS = 5000;
/** A person looks at an open page this long after the failure before loading it again. */
const PATIENCE_MS = 45_000;
const RELOAD_EVERY_MS = 5000;
/** After this long a reply that is not there counts as never finished. */
const GIVE_UP_MS = 90_000;
/** Then nobody does anything for a while: work that is still going on somewhere could spoil a reply that was complete. */
const AFTERMATH_MS = 10_000;

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: { rounds: { type: "string", default: "4" }, people: { type: "string", default: "5" }, seed: { type: "string", default: "1" }, only: { type: "string" }, together: { type: "string", default: "2" } },
});
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const git = (...args: string[]) => execFileSync("git", args, { cwd: here("."), encoding: "utf8" }).trim();

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function until(done: () => boolean, deadline: number): Promise<void> {
  while (!done() && Date.now() < deadline) await delay(100);
}

const running = new Set<ChildProcess>();
process.on("exit", () => running.forEach((child) => child.kill("SIGKILL")));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(1));

async function startServer({ server }: System, databaseUrl: string, modelUrl: string, log: string): Promise<Server> {
  const port = await freePort();
  let child: ChildProcess;
  const start = async () => {
    const output = openSync(log, "a");
    child = spawn(process.execPath, server.args, {
      cwd: server.cwd,
      stdio: ["ignore", output, output],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...server.env, PORT: String(port), DATABASE_URL: databaseUrl, MODEL_URL: modelUrl } as unknown as NodeJS.ProcessEnv,
    });
    const mine = child;
    running.add(mine);
    mine.on("exit", () => running.delete(mine));
    for (const deadline = Date.now() + 60_000; ; await delay(50)) {
      if (await fetch(`http://127.0.0.1:${port}/`).then((res) => res.arrayBuffer(), () => null)) return;
      if (mine.exitCode !== null || Date.now() > deadline) throw new Error(`A server did not start, see ${log}`);
    }
  };
  await start();
  return { port, kill: () => void child.kill("SIGKILL"), freeze: () => void child.kill("SIGSTOP"), wake: () => void child.kill("SIGCONT"), restart: start };
}

/** One start of a system, with some people whose replies meet the same failure at different places. */
async function round(system: System, name: string, failure: Failure, number: number, databaseUrl: string, model: Awaited<ReturnType<typeof startModel>>): Promise<Trial[]> {
  const log = here(`.logs/${system.name} ${name} ${number}.log`);
  const servers: Server[] = [];
  for (let i = 0; i < failure.servers; i++) servers.push(await startServer(system, databaseUrl, model.url, log));

  const people = await Promise.all(
    Array.from({ length: Number(options.people) }, async (_, i) => {
      const random = randomFrom([options.seed, name, number, i].join("/"));
      const code = Array.from({ length: 6 }, () => "BCDFGHJKLMNPQRSTVWXZ"[Math.floor(random() * 20)]).join("");
      const question = questionOf(code);
      const door = await openDoor(`person-${code}`);
      door.target = servers[0].port;
      const tabs: Tab[] = [await openTab(system, door.url)];
      await tabs[0].do("newChat");
      const person = {
        door, code, question, answer: answerTo(question)!, tabs, topic: `case ${code}`, random: random(), sendAfter: random() * SEND_WITHIN_MS, sentAt: 0, reloads: 0, shownBefore: 0,
        async reload(afterMs: number) {
          const { chatId } = tabs.at(-1)!.screen;
          await tabs.at(-1)!.close();
          await delay(afterMs);
          await person.look(chatId);
        },
        /** Opens the chat in a new tab. */
        async look(chatId = tabs.at(-1)!.screen.chatId) {
          const tab = await openTab(system, door.url);
          tabs.push(tab);
          await Promise.race([tab.do("open", chatId), delay(10_000)]);
          if (tab.screen.chatId === null) tab.screen.chatId = chatId; // it could not be loaded now; the address still has it
          return tab;
        },
        stop: () => tabs.at(-1)!.do("stop"),
      };
      return person satisfies Person;
    }),
  );
  type Someone = (typeof people)[number];
  const isComplete = ({ question, answer }: Someone, tab: Tab) => judge(question, answer, tab.screen.messages).complete;

  try {
    if (failure.stops && !people[0].tabs[0].screen.canStop) return [];
    failure.prepare?.({ servers, people });
    const begin = Date.now();
    for (const person of people)
      void delay(person.sendAfter).then(() => {
        person.sentAt = Date.now();
        return person.tabs[0].do("send", person.question);
      });
    await delay(begin + STRIKE_MS - Date.now());
    const struckAt = Date.now();
    for (const person of people) person.shownBefore = progress(person.answer, person.tabs[0].screen.messages);
    const over = failure.strike?.({ servers, people });
    over?.catch(() => {}); // awaited below

    await Promise.all(
      people.map(async (person) => {
        const { tabs } = person;
        const first = person.tabs.length;
        if (name === "page refreshed") await until(() => tabs.length > first, struckAt + 30_000);
        // The page that is open.
        const tab = () => tabs.at(-1)!;
        await delay(2000);
        await until(() => isComplete(person, tab()) || !tab().screen.busy, struckAt + PATIENCE_MS);
        // Loading it again, as people do when it stands still or shows an error.
        while (!failure.stops && !isComplete(person, tab()) && Date.now() < struckAt + GIVE_UP_MS) {
          person.reloads++;
          await person.look();
          await delay(RELOAD_EVERY_MS);
          await until(() => isComplete(person, tab()) || !tab().screen.busy, struckAt + GIVE_UP_MS);
        }
      }),
    );
    await over;
    await delay(AFTERMATH_MS);

    return await Promise.all(
      people.map(async (person, i): Promise<Trial> => {
        const { question, answer, tabs } = person;
        const used = tabs.at(-1)!;
        const screens = tabs.flatMap((tab) => tab.screens.map(({ at, messages }) => ({ at, shown: progress(answer, messages) }))).toSorted((a, b) => a.at - b.at);
        const last = await person.look();
        await until(() => !last.screen.busy, Date.now() + 5000);
        const end = judge(question, answer, last.screen.messages);
        const stopped = failure.stops ? judgeStop(answer, person.shownBefore, used.screen.messages, last.screen.messages) : null;
        return {
          system: system.name, failure: name, round: number, person: i + 1, shownBefore: person.shownBefore, end,
          untouched: person.reloads === 0 && (stopped ?? isComplete(person, used)),
          reloads: person.reloads,
          pauseMs: stopped === null ? longestPause(screens, failure.strike ? struckAt : person.sentAt, answer.length) : null,
          modelCalls: model.calls(person.code), stopped,
        };
      }),
    );
  } finally {
    await Promise.all(people.flatMap(({ tabs, door }) => (door.close(), tabs.map((tab) => tab.close()))));
    for (const server of servers) server.kill();
  }
}

async function main() {
  const chosen = (positionals.length ? positionals : ["ordinary", "luno"]).map((name) => systems[name]());
  const names = options.only?.split(";") ?? Object.keys(failures);
  mkdirSync(here(".logs"), { recursive: true });
  const adminUrl = localDatabaseUrl();
  const admin = new PrismaClient({ datasourceUrl: adminUrl.href });
  // One each, only so that the calls of each system are counted apart.
  const models = await Promise.all(chosen.map(() => startModel(PIECE_MS)));
  const prefix = `challenge_${process.pid}`;
  const urlOf = (database: string) => Object.assign(new URL(adminUrl), { pathname: `/${database}` }).href;
  const drop = (database: string) => admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  const trials: Trial[] = [];
  const startedAt = new Date();
  const loads = [loadavg()[0]];
  try {
    for (const system of chosen) {
      await admin.$executeRawUnsafe(`CREATE DATABASE "${prefix}_${system.name}"`);
      system.prepare?.(urlOf(`${prefix}_${system.name}`));
    }
    const jobs = Array.from({ length: Number(options.rounds) }, (_, i) => names.map((name) => ({ name, number: i + 1 }))).flat();
    let making: Promise<unknown> = Promise.resolve();
    const worker = async () => {
      for (let job; (job = jobs.shift()); ) {
        const { name, number } = job;
        const results = await Promise.all(
          chosen.map(async (system, i) => {
            const database = `${prefix}_${system.name}_${names.indexOf(name)}_${number}`;
            const made = making.then(() => admin.$executeRawUnsafe(`CREATE DATABASE "${database}" TEMPLATE "${prefix}_${system.name}"`));
            making = made.catch(() => {});
            await made;
            try {
              return await round(system, name, failures[name], number, urlOf(database), models[i]);
            } finally {
              await drop(database);
            }
          }),
        );
        trials.push(...results.flat());
        loads.push(loadavg()[0]);
        console.log(`${name}, round ${number}: ${results.map((group, i) => `${chosen[i].name} ${group.length ? `${group.filter(({ end, stopped }) => stopped ?? end.complete).length}/${group.length}` : "–"}`).join(", ")}`);
      }
    };
    await Promise.all(Array.from({ length: Number(options.together) }, worker));
    const [{ version }] = await admin.$queryRawUnsafe<{ version: string }[]>("SELECT version()");

    const order = (trial: Trial) => names.indexOf(trial.failure) * 1e6 + chosen.findIndex(({ name }) => name === trial.system) * 1e4 + trial.round * 100 + trial.person;
    trials.sort((a, b) => order(a) - order(b));
    const rows = summary(trials);
    const result = {
      date: startedAt.toISOString(),
      minutes: Math.round((Date.now() - startedAt.getTime()) / 6000) / 10,
      runner: git("rev-parse", "HEAD") + (git("status", "--porcelain", "--", here(".")) ? " with uncommitted changes" : ""),
      systems: Object.fromEntries(chosen.map(({ name, version }) => [name, version])),
      settings: { seed: options.seed, rounds: Number(options.rounds), people: Number(options.people), PIECE_MS, SEND_WITHIN_MS, STRIKE_MS, PATIENCE_MS, RELOAD_EVERY_MS, GIVE_UP_MS, AFTERMATH_MS },
      machine: { node: process.version, postgres: version.split(" ").slice(0, 2).join(" "), processors: cpus().length, loadFrom: Math.min(...loads), loadTo: Math.max(...loads) },
      failures: Object.fromEntries(names.map((name) => [name, { what: failures[name].what, prompt: failures[name].prompt }])),
      summary: rows,
      trials,
    };
    const file = here(`${options.only ? ".logs" : "../results"}/${result.date.slice(0, 16).replace(":", "")}.json`);
    mkdirSync(here("../results"), { recursive: true });
    writeFileSync(file, `${JSON.stringify(result, null, 1)}\n`);
    console.log(`\n${table(rows)}\n\n${file}`);
  } finally {
    running.forEach((child) => child.kill("SIGKILL"));
    for (const model of models) model.close();
    for (const system of chosen) await drop(`${prefix}_${system.name}`);
    await admin.$disconnect();
  }
}
main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
