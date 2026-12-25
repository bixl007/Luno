import { addSeed, emptyTotal, publish } from "../results";
import { REAL_FAULTS, realRound } from "./controller";

// npm run sim:real -- [rounds] [seconds of failures in each] [file]   needs TEST_DATABASE_URL on this machine

const NOTES = [
  "Real server processes, the real Prisma client and a real Postgres. Processes are stopped by the operating system.",
  "The seed picks what breaks and when, but real processes do not run the same way twice: a round cannot be replayed.",
  "Statements counts changed rows of runs, not queries.",
  "The model and the tools are the simulator's, and the browser is a reader in the test's own process.",
];

async function main() {
  const [rounds = 4, seconds = 60, file = "src/data/sim-real-results.json"] = [Number(process.argv[2] ?? 4), Number(process.argv[3] ?? 60), process.argv[4]];
  const total = emptyTotal(REAL_FAULTS);
  const start = performance.now();
  for (let seed = 1; seed <= rounds; seed++) addSeed(total, await realRound(seed, seconds * 1000));
  publish(file, "real processes", total, 1, (performance.now() - start) / 1000, NOTES);
}
void main();
