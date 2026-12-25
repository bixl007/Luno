// npm run quality [-- --yes --limit gemini=40,groq=40] | -- mark | -- summary
import { execSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { load, loadQuestions, mark, parseLimit, run, summary } from "./runner";

const RESULTS = "quality/results/results.json";
const USAGE = `Usage:
  npm run quality -- --limit gemini=40,groq=40          what would be asked (asks nothing)
  npm run quality -- --limit gemini=40,groq=40 --yes    ask, save each answer, stop at the limit
  npm run quality -- mark                               mark the answers
  npm run quality -- summary                            scores by area, from your marks
Options: --model <id from the composer's list> (default Auto), --pause <seconds between questions> (default 30)
Keys are read from the environment: BOT_API, GROQ_API_KEY, OPENROUTER_API_KEY.`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { yes: { type: "boolean" }, limit: { type: "string" }, model: { type: "string" }, pause: { type: "string" }, help: { type: "boolean" } },
  });
  const [command] = positionals;
  const questions = loadQuestions();
  if (values.help || (command && command !== "mark" && command !== "summary")) return console.log(USAGE);
  if (command === "summary") return console.log(summary(load(RESULTS), questions.length));
  if (command === "mark") {
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    lines.on("SIGINT", () => process.exit(0)); // every finished answer is already saved
    await mark(RESULTS, (text) => lines.question(text), console.log);
    lines.close();
    return console.log(summary(load(RESULTS), questions.length));
  }

  const pause = Number(values.pause ?? 30);
  if (!(pause >= 0)) throw new Error("--pause takes seconds");
  const git = (args: string) => execSync(`git ${args}`, { encoding: "utf8" }).trim();
  const commit = git("rev-parse --short HEAD") + (git("status --porcelain") ? "+changes" : "");
  const options = { questions, results: RESULTS, limit: parseLimit(values.limit), model: values.model, pauseMs: pause * 1000, commit, log: console.log, yes: !!values.yes };
  await run(options);
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error instanceof Error ? error.message : "Failed");
    process.exit(1);
  },
);
