// Runs the Crash Lab on this machine: npm run lab. Needs LAB_DATABASE_URL, a local Postgres database of its own.
// Two servers stand behind one address. When a visitor ends one of them, the other goes on, and a new one is started.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { globSync, statSync } from "node:fs";
import { connect, createServer } from "node:net";

const port = Number(process.env.LAB_PORT || 4000);
const ports = [port + 1, port + 2];
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

// The Lab ends processes and creates tables, so it must never meet a database that matters.
const database = URL.parse(process.env.LAB_DATABASE_URL ?? "");
if (!database || !["localhost", "127.0.0.1"].includes(database.hostname) || database.searchParams.has("host")) {
  fail("Set LAB_DATABASE_URL to an empty Postgres database on this machine, for example postgresql://USER:PASSWORD@localhost:5432/luno_lab");
}

const env = {
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_ZXhhbXBsZS5jbGVyay5hY2NvdW50cy5kZXYk", // made up: the build wants one, the Lab has no sign-in
  LAB_SECRET: randomBytes(32).toString("hex"), // cookies from an earlier start are not known any more
  LAB_CRASH: "exit",
  LAB_DAILY_RUNS: "200", // for rehearsals; a public Lab needs a low number
  ...process.env,
  DATABASE_URL: database.href,
  LAB_ENABLED: "1",
  NODE_ENV: "production",
  NEXT_DIST_DIR: ".next-lab",
  NEXT_TELEMETRY_DISABLED: "1",
  CHECKPOINT_DISABLE: "1",
};
const run = (bin, ...args) => {
  if (spawnSync(process.execPath, [`node_modules/${bin}`, ...args], { env, stdio: "inherit" }).status !== 0) fail(`${args.join(" ")} failed`);
};

run("prisma/build/index.js", "migrate", "deploy");
const changed = (file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
const built = changed(".next-lab/BUILD_ID");
if (globSync(["src/**/*", "public/**/*", "next.config.ts", "package-lock.json"]).some((file) => changed(file) > built)) {
  run("prisma/build/index.js", "generate");
  run("next/dist/bin/next", "build");
}

const servers = new Map();
const reached = new Set();
let stopping = false;
function start(port) {
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], { env, stdio: ["ignore", "ignore", "inherit"] });
  servers.set(port, server);
  reached.delete(port);
  console.log(`Server ${port} is process ${server.pid}`);
  server.on("exit", (code, signal) => {
    if (stopping) return;
    console.log(`Server ${port}, process ${server.pid}, ended (${signal ?? `exit code ${code}`})`);
    if (reached.has(port)) start(port);
    else stop(1); // nobody has used it, so it was not a crash: it cannot start
  });
}
function stop(code) {
  stopping = true;
  for (const server of servers.values()) server.kill();
  process.exit(code);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop(0));
ports.forEach(start);

/** Connects to a server that listens, starting with the next in turn. */
let turn = 0;
function reach(use, giveUp, tries = 100) {
  const port = ports[turn++ % ports.length];
  const socket = connect(port, "127.0.0.1");
  socket.once("connect", () => use(socket, port)).once("error", () => (tries ? setTimeout(reach, 100, use, giveUp, tries - 1) : giveUp()));
}
createServer((browser) => {
  browser.on("error", () => {}); // the browser left
  browser.pause();
  reach(
    (server, port) => {
      reached.add(port);
      server.on("error", () => {}).on("close", () => browser.destroy());
      browser.on("close", () => server.destroy());
      browser.pipe(server).pipe(browser);
    },
    () => browser.destroy(),
  );
})
  .on("error", (error) => (console.error(`Port ${port}: ${error.code}. Set LAB_PORT to another one.`), stop(1)))
  .listen(port, "127.0.0.1", async () => {
    // Asked directly: a server listens a moment before it has checked its settings.
    const ready = () => fetch(`http://127.0.0.1:${ports[0]}/lab`).then((res) => res.ok, () => false);
    while (!(await ready())) await new Promise((resolve) => setTimeout(resolve, 200));
    console.log(`\nThe Crash Lab is at http://localhost:${port}/lab`);
  });
