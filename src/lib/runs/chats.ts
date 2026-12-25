// Reading chats and their runs. Everything here is asked for by a person and finds only what is theirs.
import type { AttachmentMeta } from "@/lib/attachments";
import { db } from "@/lib/db/sql";
import type { RunStatus, Source } from "@/lib/engine/types";

/** Whether chat `c` is private and 24 hours past its last message. It is then never shown again, deleted or not. */
export const EXPIRED = `(c."isPrivate" AND c."updatedAt" <= (SELECT engine_now() AT TIME ZONE 'UTC' - interval '24 hours'))`;

export type ChatMessage = {
  id: number;
  role: string;
  content: string;
  createdAt: string;
  parentId: number | null;
  runId: string | null;
  sources: Source[] | null;
  attachments: AttachmentMeta[] | null;
};
export type OpenedChat = { isPrivate: boolean; messages: ChatMessage[]; activeRun: { id: string; questionId: number } | null };

export const listChats = (userId: string) =>
  db.query<{ id: number; title: string | null; isPrivate: boolean }>(
    `SELECT id, title, "isPrivate" FROM "Chat" c WHERE "userId" = $1::text AND NOT ${EXPIRED} ORDER BY "updatedAt" DESC`,
    [userId]
  );

// Messages saved without a run belong to no branch until they are given a parent, so those are all shown when the branch
// leads back to one of them. Those before its first message are too: they can have parents and still not be linked to it.
const isOld = (message: string) => `${message}."runId" IS NULL AND NOT EXISTS (SELECT 1 FROM "Run" WHERE "questionId" = ${message}.id)`;

/** The branch of the chat that is on screen, oldest first, and the reply being made. Null when this person has no such chat. */
export async function openChat(chatId: number, userId: string): Promise<OpenedChat | null> {
  const [opened] = await db.query<OpenedChat>(
    `WITH RECURSIVE chat AS (
       SELECT c.id, c."isPrivate", COALESCE(c."leafId", (SELECT max(id) FROM "Message" WHERE "chatId" = c.id)) AS leaf
       FROM "Chat" c WHERE c.id = $1::int AND c."userId" = $2::text AND NOT ${EXPIRED}
     ), branch AS (
       SELECT m.id, m."parentId", m."runId" FROM chat JOIN "Message" m ON m.id = chat.leaf
       UNION
       SELECT m.id, m."parentId", m."runId" FROM branch JOIN "Message" m ON m.id = branch."parentId"
     ), shown AS (
       SELECT id FROM branch
       UNION
       SELECT m.id FROM chat JOIN "Message" m ON m."chatId" = chat.id JOIN branch first ON first."parentId" IS NULL AND (m."parentId" IS NULL OR m.id < first.id)
       WHERE ${isOld("first")} AND ${isOld("m")}
     )
     SELECT "isPrivate",
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object('id', m.id, 'role', m.role, 'content', m.content, 'createdAt', m."createdAt" AT TIME ZONE 'UTC',
           'parentId', m."parentId", 'runId', m."runId", 'sources', m.sources, 'attachments', m.attachments) ORDER BY m.id)
         FROM shown JOIN "Message" m ON m.id = shown.id
       ), '[]') AS messages,
       (SELECT jsonb_build_object('id', id, 'questionId', "questionId") FROM "Run" WHERE "chatId" = chat.id AND status IN ('queued', 'running', 'waiting')) AS "activeRun"
     FROM chat`,
    [chatId, userId]
  );
  return opened ?? null;
}

/** Whether this person has the chat and it is not private. A chat never changes from one to the other. */
export async function isNormalChat(chatId: number, userId: string): Promise<boolean> {
  const rows = await db.query(`SELECT 1 FROM "Chat" WHERE id = $1::int AND "userId" = $2::text AND NOT "isPrivate"`, [chatId, userId]);
  return rows.length > 0;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

/** The state of this person's run. Null when they have no such run, or its private chat has expired. */
export async function findRun(runId: string, userId: string): Promise<{ status: RunStatus; seq: number } | null> {
  if (!isUuid(runId)) return null;
  const [run] = await db.query<{ status: RunStatus; seq: number }>(
    `SELECT r.status, r.seq FROM "Run" r JOIN "Chat" c ON c.id = r."chatId" WHERE r.id = $1::text AND r."userId" = $2::text AND NOT ${EXPIRED}`,
    [runId, userId]
  );
  return run ?? null;
}
