import { claim, createRun, type Position, type Progress, type Send } from "@/lib/engine/store";
import type { Db, RunRow } from "@/lib/engine/types";

export const LIMITS = { replies: 20, research: 1, researchForEveryone: 6, storageBytes: 1000 };

export const addPerson = (db: Db, id: string, preferences: unknown = null) =>
  db.query(`INSERT INTO "User" (id, email, preferences) VALUES ($1::text, $1::text || '@example.com', $2::jsonb)`, [id, JSON.stringify(preferences)]);

let made = 0;
/** One send by ann in a new chat, unless told otherwise. */
export const send = (more: Partial<Send> = {}): Send => {
  const n = ++made;
  return { runId: `run-${n}`, clientKey: `key-${n}`, userId: "ann", content: "Hi", title: "Hi", isPrivate: false, mode: "normal", files: [], limits: LIMITS, ...more };
};

/** Creates a run that is expected to be accepted. */
export async function accepted(db: Db, more: Partial<Send> = {}): Promise<RunRow> {
  const result = await createRun(db, send(more));
  if (result.kind !== "created") throw new Error(`expected a new run, got ${JSON.stringify(result)}`);
  return result.run;
}

/** A run that a worker has just claimed. */
export async function working(db: Db, more: Partial<Send> = {}) {
  const run = (await claim(db, (await accepted(db, more)).id))!;
  return { run, at: { runId: run.id, epoch: run.epoch, seq: run.seq } satisfies Position };
}

export const text = (step: number, text: string): Progress => ({ type: "text", data: { step, text } });
export const mark = (step: number, state: "started" | "finished"): Progress => ({ type: "step", data: { step, kind: "model", name: "answer", label: "", state } });

const TABLES = ["User", "Chat", "Message", "Run", "RunStep", "RunEvent", "File", "Usage"] as const;
/** Every row of every table the engine writes, to show that something changed nothing. */
export async function everything(db: Db) {
  const all: Record<string, unknown[]> = {};
  for (const table of TABLES) all[table] = (await db.query<{ row: unknown }>(`SELECT to_jsonb(t) AS row FROM "${table}" t ORDER BY t::text`)).map((r) => r.row);
  return all;
}
