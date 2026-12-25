// The Lab's runs in the database. Each function finds only what belongs to the visitor it is given, except `recording`.
import { randomUUID } from "node:crypto";
import { createRun } from "@/lib/engine/store";
import type { RunStatus } from "@/lib/engine/types";
import { isUuid } from "@/lib/runs/chats";
import { labSettings } from "./config";
import { db } from "./db";
import type { LabEvent, LabRun, Recording } from "./log";
import { promptFor, QUESTIONS } from "./questions";

const userOf = (visitor: string) => `lab-${visitor}`;
const RUN = `jsonb_build_object('id', l."runId", 'question', l.question, 'standIn', l."standIn", 'crashMode', l."crashMode", 'crashedAt', l."crashedAt")`;

/** The visitor's answer that is being written, if there is one. */
export async function activeRun(visitor: string): Promise<LabRun | null> {
  const [active] = await db.query<{ run: LabRun }>(
    `SELECT ${RUN} AS run FROM "LabRun" l JOIN "Run" r ON r.id = l."runId" WHERE r."userId" = $1::text AND r.status IN ('queued', 'running', 'waiting') ORDER BY r."createdAt" DESC LIMIT 1`,
    [userOf(visitor)],
  );
  return active?.run ?? null;
}

/** Starts an answer to one of the fixed questions. Null when all visitors together have used up today's runs. */
export async function startRun(visitor: string, question: number): Promise<LabRun | null> {
  const { crash, dailyRuns } = labSettings();
  const counted = await db.query(
    `INSERT INTO "Usage" (day, key, count) SELECT (engine_now() AT TIME ZONE 'UTC')::date, 'lab', 1 WHERE $1::int > 0
     ON CONFLICT (day, key) DO UPDATE SET count = "Usage".count + 1 WHERE "Usage".count < $1::int RETURNING count`,
    [dailyRuns],
  );
  if (!counted.length) return null;

  const userId = userOf(visitor);
  await db.query(`INSERT INTO "User" (id, email) VALUES ($1::text, $1::text || '@noemail.local') ON CONFLICT DO NOTHING`, [userId]);
  const created = await createRun(db, {
    runId: randomUUID(), clientKey: randomUUID(), userId, title: QUESTIONS[question], isPrivate: false, content: promptFor(question), mode: "normal", files: [],
    limits: { replies: dailyRuns, research: 0, researchForEveryone: 0, storageBytes: 0 },
  });
  if (created.kind !== "created") return null; // this visitor alone had them all
  const standIn = !["BOT_API", "GROQ_API_KEY", "OPENROUTER_API_KEY"].some((key) => process.env[key]);
  const [saved] = await db.query<{ run: LabRun }>(
    `INSERT INTO "LabRun" AS l ("runId", question, "standIn", "crashMode") VALUES ($1::text, $2::int, $3::boolean, $4::text) RETURNING ${RUN} AS run`,
    [created.run.id, question, standIn, crash],
  );
  return saved.run;
}

export async function findRun(runId: string, visitor: string): Promise<{ status: RunStatus; seq: number } | null> {
  if (!isUuid(runId)) return null;
  const [run] = await db.query<{ status: RunStatus; seq: number }>(
    `SELECT r.status, r.seq FROM "LabRun" l JOIN "Run" r ON r.id = l."runId" WHERE l."runId" = $1::text AND r."userId" = $2::text`,
    [runId, userOf(visitor)],
  );
  return run ?? null;
}

/**
 * Tells the worker that has the run now to crash at its next write, unless a worker of this run already did. Asked
 * again, it tells whoever has the run by then: the first one may have been gone before it could crash.
 */
export async function askForCrash(runId: string, visitor: string): Promise<{ status: RunStatus; crashedAt: Date | null } | null> {
  if (!isUuid(runId)) return null;
  const mine = [runId, userOf(visitor)];
  await db.query(
    `UPDATE "LabRun" l SET "crashEpoch" = r.epoch FROM "Run" r
     WHERE l."runId" = $1::text AND r.id = l."runId" AND r."userId" = $2::text AND r.status = 'running' AND l."crashedAt" IS NULL AND l."crashEpoch" IS DISTINCT FROM r.epoch`,
    mine,
  );
  const [run] = await db.query<{ status: RunStatus; crashedAt: Date | null }>(
    `SELECT r.status, l."crashedAt" FROM "LabRun" l JOIN "Run" r ON r.id = l."runId" WHERE l."runId" = $1::text AND r."userId" = $2::text`,
    mine,
  );
  return run ?? null;
}

/** Who wrote an event, and when. */
export async function writerOf(runId: string, seq: number): Promise<Pick<LabEvent, "epoch" | "at" | "worker">> {
  const [writer] = await db.query<{ epoch: number; at: Date; worker: string | null }>(
    `SELECT e.epoch, e."createdAt" AS at, l.workers->>e.epoch::text AS worker FROM "RunEvent" e JOIN "LabRun" l USING ("runId") WHERE e."runId" = $1::text AND e.seq = $2::int`,
    [runId, seq],
  );
  return { ...writer, at: writer.at.toISOString() };
}

/** The log of a real run that crashed in the middle of its text and was continued by another worker: the newest one of this question, or else of any. */
export async function recording(question = -1): Promise<Recording | null> {
  const [found] = await db.query<Recording>(
    `SELECT ${RUN} AS run, (
       SELECT jsonb_agg(jsonb_build_object('seq', e.seq, 'type', e.type, 'data', e.data, 'epoch', e.epoch, 'at', e."createdAt", 'worker', l.workers->>e.epoch::text) ORDER BY e.seq)
       FROM "RunEvent" e WHERE e."runId" = r.id
     ) AS events
     FROM "LabRun" l JOIN "Run" r ON r.id = l."runId"
     WHERE r.status = 'done' AND r.takeovers > 0 AND EXISTS (SELECT 1 FROM "RunEvent" e WHERE e."runId" = r.id AND e.type = 'text' AND e.epoch = l."crashEpoch")
       AND EXISTS (SELECT 1 FROM "RunEvent" e WHERE e."runId" = r.id AND e.type = 'text' AND e.epoch > l."crashEpoch")
     ORDER BY (l.question = $1::int) DESC, r."endedAt" DESC LIMIT 1`,
    [question],
  );
  return found ?? null;
}
