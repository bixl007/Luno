import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { createSimulator, Engine, Options } from "./run";

type Patch = [file: "store.ts" | "execute.ts" | "continuation.ts" | "reader.ts", find: string, replace: string];
export type Bug = {
  name: string;
  /** The number of the rule that has to be broken. */
  rule: number;
  /** Changes to a temporary copy of the engine. The engine itself knows nothing of them. */
  patches?: Patch[];
  options?: Options;
};

export const BUGS: Bug[] = [
  {
    name: "a run whose worker died is not taken over",
    rule: 1,
    patches: [["store.ts", `(status = 'queued' OR (status IN ('running', 'waiting') AND "leaseUntil" < engine_now()) OR`, "(status = 'queued' OR"]],
  },
  {
    name: "steps are kept by their position, and code for the page leaves a gap",
    rule: 1,
    patches: [["execute.ts", "    const others = steps.filter(({ index }) => index !== step.index);\n    steps.splice(0, steps.length, ...others, step);\n    steps.sort((a, b) => a.index - b.index);\n", "    steps[step.index] = step;\n"]],
  },
  {
    name: "the end is not written to the log",
    rule: 2,
    patches: [["store.ts", "jsonb_array_elements($4::jsonb || jsonb_build_object('type', 'end', 'data', jsonb_build_object('status', $5::text, 'message', saved.message)))", "jsonb_array_elements($4::jsonb)"]],
  },
  {
    name: "a write does not check the epoch",
    rule: 3,
    patches: [
      ["store.ts", `WHERE id = $1::text AND epoch = $2::int AND status = 'running' AND seq = $3::int \${step`, `WHERE id = $1::text AND $2::int > 0 AND status = 'running' AND seq = $3::int \${step`],
      ["store.ts", "AND r.epoch = $2::int AND", "AND $2::int > 0 AND"],
    ],
  },
  { name: "a claim does not raise the epoch", rule: 3, patches: [["store.ts", "SET epoch = epoch + 1", "SET epoch = epoch"]] },
  { name: "a claim does not look at the lease", rule: 3, patches: [["store.ts", "WHERE id = $1::text AND ${CLAIMABLE} RETURNING ${RUN}", "WHERE id = $1::text AND status IN ('queued', 'running', 'waiting') RETURNING ${RUN}"]] },
  {
    name: "the last text and the finished step are saved one after the other",
    rule: 4,
    patches: [["execute.ts", "    await writer.write([mark(step, label, state)]", "    await writer.write();\n    await writer.write([mark(step, label, state)]"]],
  },
  {
    name: "a write does not check the event number",
    rule: 5,
    patches: [
      ["store.ts", "AND status = 'running' AND seq = $3::int ${step", "AND status = 'running' AND $3::int >= 0 ${step"],
      ["store.ts", "SELECT mine.id, $3::int + e.ord::int, mine.epoch, e.item->>'type', e.item->'data' FROM mine, jsonb", "SELECT mine.id, mine.seq - jsonb_array_length($4::jsonb) + e.ord::int, mine.epoch, e.item->>'type', e.item->'data' FROM mine, jsonb"],
    ],
  },
  {
    name: "a repetition is cut from a continuation however short it is",
    rule: 5,
    patches: [["continuation.ts", "text.length); length >= ", "text.length); length >= 1 || length >= "], ["continuation.ts", "saved.endsWith(start) && isRecognisable(start)", "saved.endsWith(start)"]],
  },
  { name: "a send that lands after its chat was deleted is not recognised", rule: 1, patches: [["store.ts", "    WHEN EXISTS (SELECT 1 FROM handled) THEN 'notFound'\n", ""], ["store.ts", "$3::text, clock.now FROM created, clock\n), copied", "$3::text, clock.now FROM created, clock ON CONFLICT DO NOTHING\n), copied"]] },
  { name: "a reader that comes back skips one event", rule: 5, patches: [["reader.ts", "  while (!signal.aborted) {", "  if (after) after++;\n  while (!signal.aborted) {"]] },
  { name: "the worker waits for ever for a model or tool that does not stop", rule: 1, patches: [["execute.ts", "await clock.sleep(GRACE_MS, settled.signal);", "await new Promise<void>((resolve) => settled.signal.addEventListener(\"abort\", () => resolve()));"]] },
  { name: "a memory is saved before its step, not with it", rule: 6, options: { memoryApart: true } },
];

/** The engine with some of its text replaced, from a copy that is deleted once it is loaded. */
export async function engineWith(patches: Patch[]): Promise<Engine> {
  const folder = mkdtempSync(join(tmpdir(), "luno-sim-"));
  try {
    cpSync("src/lib/engine", folder, { recursive: true });
    for (const [file, find, replace] of patches) {
      const parts = readFileSync(join(folder, file), "utf8").split(find);
      if (parts.length !== 2) throw new Error(`The deliberate bug no longer fits ${file}: ${find}`);
      writeFileSync(join(folder, file), parts.join(replace));
    }
    const [execute, reader, store] = await Promise.all(["execute.ts", "reader.ts", "store.ts"].map((file) => import(join(folder, file))));
    return { ...execute, ...reader, ...store };
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** Tries seeds from 1 on until the bug breaks its rule. Without `what`, it was not found within `limit` seeds. */
export async function seedsToCatch(sim: Awaited<ReturnType<typeof createSimulator>>, { rule, patches = [], options }: Bug, limit = 1000): Promise<{ seeds: number; what?: string }> {
  const engine = await engineWith(patches);
  for (let seed = 1; seed <= limit; seed++) {
    const found = (await sim.runSeed(seed, { engine, ...options })).violations.find((v) => v.rule === rule);
    if (found) return { seeds: seed, what: found.what };
  }
  return { seeds: limit };
}
