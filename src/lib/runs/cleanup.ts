// What a server does beside the reply, after its answer was sent. Nothing here rejects.
import { fallbackTitle, generateChatTitle } from "@/lib/ai/title";
import { db } from "@/lib/db/sql";
import { findAbandoned } from "@/lib/engine/store";
import { errorSummary } from "@/lib/errorSummary";
import { EXPIRED } from "./chats";
import { work } from "./deps";

async function attempt(what: string, task: () => Promise<unknown>) {
  try {
    await task();
  } catch (error) {
    console.error(`${what} failed:`, errorSummary(error));
  }
}

// SKIP LOCKED leaves a chat alone that is being sent to, and the lock checks again that the chat is still past its time.
const DELETE_PRIVATE_CHATS = `
  DELETE FROM "Chat" WHERE id IN (
    SELECT c.id FROM "Chat" c WHERE ${EXPIRED}
      AND NOT EXISTS (SELECT 1 FROM "Run" r WHERE r."chatId" = c.id AND r.status IN ('queued', 'running', 'waiting') AND r."leaseUntil" > engine_now())
    ORDER BY c."updatedAt" LIMIT 100 FOR UPDATE SKIP LOCKED
  )`;

// The whole answer is in its message by then. Text of a run that has not ended is still needed to continue it.
const DELETE_OLD_TEXT = `
  DELETE FROM "RunEvent" WHERE ("runId", seq) IN (
    SELECT e."runId", e.seq FROM "RunEvent" e JOIN "Run" r ON r.id = e."runId"
    WHERE e.type = 'text' AND e."createdAt" < (SELECT engine_now() - interval '7 days') AND r."endedAt" < (SELECT engine_now() - interval '7 days')
    ORDER BY e."createdAt" LIMIT 1000 FOR UPDATE OF e SKIP LOCKED
  )`;

// A send that is a day old cannot land any more.
const DELETE_OLD_KEYS = `
  DELETE FROM "SendKey" WHERE ("userId", "clientKey") IN (
    SELECT "userId", "clientKey" FROM "SendKey" WHERE "createdAt" < (SELECT engine_now() - interval '1 day') ORDER BY "createdAt" LIMIT 1000 FOR UPDATE SKIP LOCKED
  )`;

/** Continues a run that may have lost its worker. A private chat past its time is left alone: a new answer would give it another day. */
export const resume = (runId: string, startedAt: number) =>
  attempt("Continuing a run", async () => {
    const [open] = await db.query(`SELECT 1 FROM "Run" r JOIN "Chat" c ON c.id = r."chatId" WHERE r.id = $1::text AND NOT ${EXPIRED}`, [runId]);
    if (open) await work(runId, startedAt);
  });

/** Deletes a limited number of things whose time is over, then continues one run that nobody works on. */
export async function tidyUp(startedAt: number) {
  await attempt("Deleting old private chats", () => db.query(DELETE_PRIVATE_CHATS));
  await attempt("Deleting old text events", () => db.query(DELETE_OLD_TEXT));
  await attempt("Deleting old send keys", () => db.query(DELETE_OLD_KEYS));
  await attempt("Looking for an abandoned run", async () => {
    const runId = await findAbandoned(db);
    if (runId) await resume(runId, startedAt);
  });
}

/** Replaces a new chat's provisional title with a written one. This sends the message to Gemini, so never call it for a private chat. */
export const nameChat = (chatId: number, topic: string) =>
  attempt("Naming a chat", async () => {
    const title = await generateChatTitle(topic);
    // Plain SQL, because Prisma would also move updatedAt.
    await db.query(`UPDATE "Chat" SET title = $2::text WHERE id = $1::int AND title = $3::text AND NOT "isPrivate"`, [chatId, title, fallbackTitle(topic)]);
  });
