import { fork } from "node:child_process";
import { availableParallelism } from "node:os";
import { parseArgs } from "node:util";
import { BUGS, seedsToCatch } from "./bugs";
import { addSeed, emptyTotal, merge, publish, type Total } from "./results";
import { RULES } from "./rules";
import { createSimulator } from "./run";

// npm run sim -- --seeds 10000 --from 1 --jobs 3 --out file.json
// npm run sim:replay -- 42
// npm run sim:bugs

/** One seed in this many is run twice, to see that it goes the same way. */
const REPLAY_EVERY = 100;
const NOTES = [
  "The real engine code, with a simulated clock, network, model, tools and browser.",
  "The database is PGlite, which has one connection: statements are interleaved in many orders but never run at the same moment. This run says nothing about truly simultaneous writes.",
  "The engine has no tool yet that saves a memory. The simulator adds the memory to the engine's own statement that finishes a step.",
  "The engine cannot yet pause a run for the browser. The simulator puts the run into the waiting state, and the engine has to take it back.",
  "A run that nobody watches waits until somebody opens its chat. The simulator opens every chat after the failures stop, and once more when a send lands in the database after that.",
];

async function child(from: number, seeds: number, jobs: number, job: number) {
  const sim = await createSimulator();
  const total = emptyTotal();
  for (let seed = from + job; seed < from + seeds; seed += jobs) {
    const result = await sim.runSeed(seed);
    addSeed(total, result);
    if (seed % REPLAY_EVERY === 0) {
      total.replayed++;
      if ((await sim.runSeed(seed)).hash !== result.hash) total.different++;
    }
  }
  await sim.close();
  process.send!(total);
}

/** Tries every deliberate bug. */
async function tryBugs() {
  const sim = await createSimulator();
  const bugs = [];
  for (const bug of BUGS) {
    const { seeds, what } = await seedsToCatch(sim, bug);
    bugs.push({ bug: bug.name, rule: RULES[bug.rule - 1], found: what !== undefined, seeds });
  }
  await sim.close();
  return bugs;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { seeds: { type: "string", default: "10000" }, from: { type: "string", default: "1" }, jobs: { type: "string", default: String(availableParallelism()) }, job: { type: "string" }, out: { type: "string", default: "src/data/sim-results.json" } },
  });
  const [seeds, from, jobs] = [values.seeds, values.from, values.jobs].map(Number);
  if (positionals[0] === "replay") {
    const sim = await createSimulator();
    const { trace, ...result } = await sim.runSeed(Number(positionals[1]), { trace: true });
    console.log(trace!.join("\n"));
    console.log(JSON.stringify(result, null, 2));
    if (result.violations.length) process.exitCode = 1;
    return sim.close();
  }
  if (positionals[0] === "bugs") {
    const bugs = await tryBugs();
    console.log(bugs);
    if (bugs.some(({ found }) => !found)) process.exitCode = 1;
    return;
  }
  if (![seeds, from, jobs].every((n) => Number.isInteger(n) && n > 0)) throw new Error("--seeds, --from and --jobs have to be whole numbers above 0");
  if (values.job) return child(from, seeds, jobs, Number(values.job));

  const start = performance.now();
  const totals = await Promise.all(
    Array.from({ length: Math.min(jobs, seeds) }, (_, job, all = Math.min(jobs, seeds)) =>
      new Promise<Total>((resolve, reject) => {
        const worker = fork(__filename, ["--seeds", String(seeds), "--from", String(from), "--jobs", String(all), "--job", String(job)]);
        worker.once("message", (total) => resolve(total as Total));
        worker.once("exit", (code) => reject(new Error(`process ${job} ended with ${code} and no result`)));
      }),
    ),
  );
  publish(values.out, "simulated", merge(totals), from, (performance.now() - start) / 1000, NOTES, await tryBugs());
}

void main();
