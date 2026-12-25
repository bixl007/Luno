// The answer-quality check: asks the questions through Luno's own engine, model, tools and prompt on a database in
// memory, and keeps the answers for a person to mark. Started by hand with `npm run quality`.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import axios from "axios";
import { createModel, describeFailure, maxToolRounds } from "@/lib/ai/model";
import { availableModels, fastFirstModel, pickModel } from "@/lib/ai/models";
import { createOpening, createTools, finish } from "@/lib/ai/tools";
import { isVisionReadable, kindOf, type Attachment } from "@/lib/attachments";
import { execute } from "@/lib/engine/execute";
import { createRun } from "@/lib/engine/store";
import type { Clock, EngineDeps, Source } from "@/lib/engine/types";
import { createTestDb } from "../tests/helpers/pglite";

export type Question = { id: string; area: string; prompt: string; files?: string[]; checklist: string[] };
export type Answer = Question & {
  answer: string;
  model: string;
  tools: { name: string; failed: boolean }[];
  sources: Source[];
  askedAt: string;
  ms: number;
  commit: string;
  /** One for each point of the checklist, once a person has marked the answer. */
  marks?: boolean[];
};
export type Results = {
  /** Requests made to AI providers, by UTC day. */
  usage: Record<string, Partial<Record<Provider, number>>>;
  failures: Record<string, number>;
  answers: Record<string, Answer>;
};

const PROVIDERS = ["gemini", "groq", "openrouter"] as const;
export type Provider = (typeof PROVIDERS)[number];
export type Limits = Record<Provider, number>;

const HOSTS: Record<string, Provider> = { "generativelanguage.googleapis.com": "gemini", "api.groq.com": "groq", "openrouter.ai": "openrouter" };
const KEY_OF: Record<Provider, string> = { gemini: "BOT_API", groq: "GROQ_API_KEY", openrouter: "OPENROUTER_API_KEY" };
/** Model requests of a reply that goes well: the answer, and one for each round of tools the model may ask for. */
const USUAL_MOST: Record<Provider, number> = { gemini: 3, groq: 2, openrouter: 2 };

export function loadQuestions(folder = "quality"): Question[] {
  return JSON.parse(readFileSync(join(folder, "questions.json"), "utf8"));
}

const TYPES: Record<string, string> = { png: "image/png", pdf: "application/pdf", csv: "text/csv", json: "application/json", md: "text/markdown" };

export const attachmentsOf = ({ files = [] }: Question, folder = "quality"): Attachment[] =>
  files.map((name) => ({ name, mimeType: TYPES[name.split(".").pop()!] ?? "text/plain", data: readFileSync(join(folder, "files", name)).toString("base64") }));

/** "90" is that many requests a day for each provider; "gemini=40,groq=90" names them, and the others get none. */
export function parseLimit(text = ""): Limits {
  const wrong = () => new Error('Give the most requests a day as --limit 90 (each provider) or --limit gemini=40,groq=90');
  if (/^\d+$/.test(text)) return { gemini: Number(text), groq: Number(text), openrouter: Number(text) };
  const limits: Limits = { gemini: 0, groq: 0, openrouter: 0 };
  for (const part of text.split(",")) {
    const [, provider, count] = /^(gemini|groq|openrouter)=(\d+)$/.exec(part.trim()) ?? [];
    if (!count) throw wrong();
    limits[provider as Provider] = Number(count);
  }
  return limits;
}

export function load(file: string): Results {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error: any) {
    if (error.code !== "ENOENT") throw error; // never start afresh over results that are only damaged
    return { usage: {}, failures: {}, answers: {} };
  }
}

/** Reads the file again for every change, so that marking while a pass runs loses neither. */
function change(file: string, apply: (results: Results) => void) {
  const results = load(file);
  apply(results);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(results, null, 2));
  renameSync(`${file}.tmp`, file);
}

export type Options = {
  questions: Question[];
  results: string;
  limit: Limits;
  /** A model id from the composer's list; Auto when missing. */
  model?: string;
  pauseMs: number;
  commit: string;
  log: (line: string) => void;
  /** Without it nothing is asked: only the plan is shown. */
  yes: boolean;
  today?: () => string;
  /** Asked before each question. */
  stop?: () => boolean;
};

const today = ({ today }: Options) => today?.() ?? new Date().toISOString().slice(0, 10);

/** The provider a question is asked first, as `answer` in src/lib/ai/model.ts chooses it. */
function providerOf(question: Question, model?: string): Provider {
  const picked = pickModel(model);
  const first = picked ?? fastFirstModel();
  const files = attachmentsOf(question);
  if (!first || first.provider === "gemini" || first.provider === "auto") return "gemini";
  return files.every(isVisionReadable) && files.filter((file) => kindOf(file.mimeType) === "image").length <= 3 ? first.provider : "gemini";
}

/** What a pass would ask. Asks nothing. */
export function plan({ questions, results, model }: Options) {
  if (model && !pickModel(model)) throw new Error(`Unknown model. Choose one of: ${availableModels().map((m) => m.id).join(", ")}`);
  const { answers, failures } = load(results);
  const open = questions.filter((q) => answers[q.id]?.prompt !== q.prompt).sort((a, b) => (failures[a.id] ?? 0) - (failures[b.id] ?? 0));
  const able = (q: Question) => !!process.env[KEY_OF[providerOf(q, model)]];
  const pending = open.filter(able);
  const byProvider: Partial<Record<Provider, number>> = {};
  for (const q of pending) byProvider[providerOf(q, model)] = (byProvider[providerOf(q, model)] ?? 0) + 1;
  return { pending, byProvider, cannot: open.filter((q) => !able(q)), answered: questions.length - open.length };
}

export function describePlan(options: Options): string {
  const { pending, byProvider, cannot, answered } = plan(options);
  const used = load(options.results).usage[today(options)] ?? {};
  const lines = [`${answered} answered, ${pending.length} to ask.`];
  for (const provider of PROVIDERS) {
    const questions = byProvider[provider];
    if (questions) lines.push(`  ${provider}: ${questions} questions, ${questions} to ${questions * USUAL_MOST[provider]} requests`);
    if (questions || used[provider]) lines.push(`    limit ${options.limit[provider]} a day, ${used[provider] ?? 0} used today`);
  }
  lines.push("A provider that fails or is slow adds requests, to itself or to the next one. The limit counts them all and is never passed.");
  if (cannot.length) lines.push(`${cannot.length} cannot be asked without another key: ${cannot.map((q) => q.id).join(", ")}`);
  return lines.join("\n");
}

const clock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) => delay(Math.max(0, ms), undefined, { signal }).catch(() => {}),
};

/** Asks what is left, one question at a time, and saves each answer as it comes. */
export async function run(options: Options): Promise<void> {
  const { results, limit, log, pauseMs } = options;
  const { pending } = plan(options);
  log(describePlan(options));
  if (!options.yes) return log("Nothing was asked. Add --yes to ask.");
  if (!pending.length) return log("Nothing to ask.");

  const db = await createTestDb();
  const tools = createTools({ db });
  // No page is open to run the code, and a run that waits for one never ends here.
  tools.run_python = { ...tools.run_python, effect: "read" };
  const deps: EngineDeps = { db, clock, model: createModel({ db }), tools, opening: createOpening({ db }), maxToolRounds, describeFailure, finish };

  // Every AI request of the app is an axios.post: count it before it is sent, and send none over the limit.
  const send = axios.post;
  let refused = false;
  axios.post = (async (url: string, ...rest: any[]) => {
    const provider = HOSTS[new URL(url).hostname];
    if (provider) {
      const day = today(options);
      refused ||= (load(results).usage[day]?.[provider] ?? 0) >= limit[provider];
      // Once one is refused, so is every other: the answer is thrown away, so it may not use up another provider.
      if (refused) throw Object.assign(new Error("The day's limit is reached"), { code: "ERR_QUALITY_LIMIT" });
      change(results, ({ usage }) => (usage[day] = { ...usage[day], [provider]: (usage[day]?.[provider] ?? 0) + 1 }));
    }
    return send.call(axios, url, ...(rest as []));
  }) as typeof axios.post;

  let inARow = 0;
  let asked = 0;
  try {
    for (const question of pending) {
      if (options.stop?.()) break;
      const first = providerOf(question, options.model);
      if ((load(results).usage[today(options)]?.[first] ?? 0) >= limit[first]) continue;
      if (asked++) await delay(pauseMs);
      log(`${question.id}: asking`);
      const startedAt = Date.now();
      const answer = await ask(deps, db, question, options.model);
      if (refused) {
        log(`${question.id}: not saved, the day's limit was reached while it was being answered. Run this again tomorrow.`);
        return;
      }
      if (!answer) {
        change(results, ({ failures }) => (failures[question.id] = (failures[question.id] ?? 0) + 1));
        log(`${question.id}: failed, nothing saved`);
        if (++inARow === 3) return log("3 failures in a row, so the pass stops. Check the keys and the providers' limits, then run it again.");
        continue;
      }
      inARow = 0;
      change(results, ({ answers, failures }) => {
        answers[question.id] = { ...question, ...answer, askedAt: new Date(startedAt).toISOString(), ms: Date.now() - startedAt, commit: options.commit };
        delete failures[question.id];
      });
      log(`${question.id}: saved (${answer.model})`);
    }
    if (!asked) log("Nothing fits under today's limit for the providers these questions go to.");
  } finally {
    axios.post = send;
    await db.close();
    const left = plan(options).pending.length;
    log(left ? `${left} still to ask. Run the same command again, today or another day.` : "All that can be asked are answered. Mark them with: npm run quality -- mark");
  }
}

async function ask(deps: EngineDeps, db: Awaited<ReturnType<typeof createTestDb>>, question: Question, model?: string) {
  await db.reset();
  await db.query(`INSERT INTO "User" (id, email) VALUES ('quality', 'quality@localhost')`);
  const created = await createRun(db, {
    runId: randomUUID(),
    clientKey: randomUUID(),
    userId: "quality",
    title: question.id,
    isPrivate: false,
    content: question.prompt,
    model,
    mode: "normal",
    files: attachmentsOf(question).map((file) => ({ id: randomUUID(), ...file })),
    limits: { replies: 1, research: 0, researchForEveryone: 0, storageBytes: 10_000_000 },
  });
  if (created.kind !== "created") throw new Error(`Could not create the run: ${created.kind}`);
  const { id } = created.run;

  const status = async () => (await db.query<{ status: string }>(`SELECT status FROM "Run" WHERE id = $1::text`, [id]))[0].status;
  // A reply that takes longer than one function may run is handed over, and taken up again here.
  for (let turn = 0; turn < 3 && ["queued", "running"].includes(await status()); turn++) await execute(id, deps, { startedAt: Date.now() });
  if ((await status()) !== "done") return null;

  const [message] = await db.query<{ content: string; sources: Source[] | null }>(`SELECT content, sources FROM "Message" WHERE "runId" = $1::text`, [id]);
  const steps = await db.query<{ kind: string; name: string; output: any }>(`SELECT kind, name, output FROM "RunStep" WHERE "runId" = $1::text ORDER BY index`, [id]);
  return {
    answer: message.content,
    sources: message.sources ?? [],
    model: String(steps.findLast((step) => step.kind === "model")?.output?.model),
    tools: steps.filter((step) => step.kind === "tool").map((step) => ({ name: step.name, failed: !!step.output?.failed })),
  };
}

/** An answer is untrusted text: nothing in it may steer the terminal. */
const printable = (text: string) => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "");

/** Shows each unmarked answer and asks about each point. `s` leaves an answer for later, `q` stops. */
export async function mark(file: string, prompt: (question: string) => Promise<string>, log: (line: string) => void): Promise<void> {
  const waiting = Object.values(load(file).answers).filter((a) => !a.marks);
  log(`${waiting.length} answers to mark. y = yes, n = no, s = leave this answer for later, q = stop.`);
  for (const [i, a] of waiting.entries()) {
    log(printable(`\n${"=".repeat(60)}\n${i + 1} of ${waiting.length}: ${a.id} (${a.model}, ${(a.ms / 1000).toFixed(0)} s, ${a.askedAt.slice(0, 10)}, commit ${a.commit})\n\n${a.prompt}`));
    if (a.files?.length) log(`Files: ${a.files.map((name) => join("quality", "files", name)).join(", ")}`);
    log(printable(`\n--- answer ---\n${a.answer}\n--- end ---`));
    for (const source of a.sources) log(printable(`source: ${source.title} ${source.url}`));
    for (const tool of a.tools) if (tool.failed) log(`note: the tool ${printable(tool.name)} failed`);
    const marks: boolean[] = [];
    for (const point of a.checklist) {
      let typed = "";
      while (!["y", "n", "s", "q"].includes(typed)) typed = (await prompt(`${point} [y/n/s/q] `)).trim().toLowerCase();
      if (typed === "q") return;
      if (typed === "s") break;
      marks.push(typed === "y");
    }
    if (marks.length < a.checklist.length) continue;
    change(file, ({ answers }) => {
      // Not if it was asked again in the meantime.
      if (answers[a.id]?.askedAt === a.askedAt) answers[a.id].marks = marks;
    });
  }
}

const WEAK = 70;

/** Scores by area, from what a person marked and nothing else. */
export function summary({ answers }: Results, total: number): string {
  const all = Object.values(answers);
  const marked = all.filter((a) => a.marks);
  const lines = [`${marked.length} of ${total} questions marked by a person, ${all.length - marked.length} answered and not yet marked.`];
  if (!marked.length) return [...lines, "No scores until something is marked."].join("\n");

  const scores = [...new Set(all.map((a) => a.area))].sort().map((area) => {
    const here = all.filter((a) => a.area === area);
    const points = here.flatMap((a) => a.marks ?? []);
    const passed = points.filter(Boolean).length;
    const percent = points.length ? Math.round((100 * passed) / points.length) : null;
    const done = here.filter((a) => a.marks).length;
    const score = percent === null ? "no score" : `${passed} of ${points.length} points (${percent}%)`;
    lines.push(`${area.padEnd(14)}${done} marked, ${here.length - done} not yet  ${score}`);
    return { area, percent };
  });
  const weak = scores.filter((s) => s.percent !== null && s.percent < WEAK).sort((a, b) => a.percent! - b.percent!);
  lines.push(`Weak areas (under ${WEAK}% of points): ${weak.map((s) => `${s.area} (${s.percent}%)`).join(", ") || "none among those marked"}`);
  lines.push(`Models: ${[...new Set(marked.map((a) => a.model))].join(", ")}. Commits: ${[...new Set(marked.map((a) => a.commit))].join(", ")}.`);
  return lines.join("\n");
}
