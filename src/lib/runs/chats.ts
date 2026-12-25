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
  /** The ids of the messages that take this one's place on other branches, in order, with its own among them. */
  siblings: number[];
  /** Whether Python that ran for this answer left output, which is with the steps of its run. */
  ranPython: boolean;
};
export type OpenedChat = { isPrivate: boolean; messages: ChatMessage[]; activeRun: { id: string; questionId: number } | null };

export type ListedChat = { id: number; title: string | null; isPrivate: boolean; pinned: boolean; updatedAt: Date };

/** A person's chats, the last used first. With `search`, those that have it in their title or in a message, whatever the case. */
export const listChats = (userId: string, search = "") =>
  db.query<ListedChat>(
    `SELECT id, title, "isPrivate", pinned, "updatedAt" AT TIME ZONE 'UTC' AS "updatedAt" FROM "Chat" c
     WHERE "userId" = $1::text AND NOT ${EXPIRED} AND ($2::text = '' OR strpos(lower(title), lower($2::text)) > 0
       OR EXISTS (SELECT 1 FROM "Message" m WHERE m."chatId" = c.id AND strpos(lower(m.content), lower($2::text)) > 0))
     ORDER BY c."updatedAt" DESC`,
    [userId, search]
  );

/**
 * Renames or pins a chat, or shows the branch that goes through message `leafId`, down to its newest message. None of it
 * is activity, so `updatedAt` stays: it orders the chats and ends private ones. False when this person has no such chat
 * or the chat no such message.
 */
export async function changeChat(chatId: number, userId: string, { title, pinned, leafId }: { title?: string; pinned?: boolean; leafId?: number }): Promise<boolean> {
  const rows = await db.query(
    `WITH RECURSIVE below AS (
       SELECT id FROM "Message" WHERE id = $5::int AND "chatId" = $1::int
       UNION
       SELECT m.id FROM below JOIN "Message" m ON m."parentId" = below.id AND m."chatId" = $1::int
     )
     UPDATE "Chat" c SET title = COALESCE($3::text, title), pinned = COALESCE($4::boolean, pinned), "leafId" = COALESCE((SELECT max(id) FROM below), "leafId")
     WHERE c.id = $1::int AND c."userId" = $2::text AND NOT ${EXPIRED} AND ($5::int IS NULL OR EXISTS (SELECT 1 FROM below))
     RETURNING c.id`,
    [chatId, userId, title ?? null, pinned ?? null, leafId ?? null]
  );
  return rows.length > 0;
}

// Messages saved without a run belong to no branch until they are given a parent, so those are all shown when the branch
// leads back to one of them. Those before its first message are too: they can have parents and still not be linked to it.
const isOld = (message: string) => `(${message}."runId" IS NULL AND NOT EXISTS (SELECT 1 FROM "Run" WHERE "questionId" = ${message}.id))`;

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
           'parentId', m."parentId", 'runId', m."runId", 'sources', m.sources, 'attachments', m.attachments,
           'ranPython', EXISTS (SELECT 1 FROM "RunStep" s WHERE s."runId" = m."runId" AND s.name = 'run_python' AND s.output->'result'->'stdout' IS NOT NULL),
           'siblings', CASE WHEN m."parentId" IS NULL AND ${isOld("m")} AND m.id > (SELECT min(id) FROM "Message" WHERE "chatId" = chat.id) THEN jsonb_build_array(m.id) ELSE (
             SELECT jsonb_agg(s.id ORDER BY s.id) FROM "Message" s WHERE s."chatId" = chat.id AND s.role = m.role AND s."parentId" IS NOT DISTINCT FROM m."parentId"
               AND (s."parentId" IS NOT NULL OR NOT ${isOld("s")} OR s.id = (SELECT min(id) FROM "Message" WHERE "chatId" = chat.id))
           ) END) ORDER BY m.id)
         FROM shown JOIN "Message" m ON m.id = shown.id
       ), '[]') AS messages,
       (SELECT jsonb_build_object('id', id, 'questionId', "questionId") FROM "Run" WHERE "chatId" = chat.id AND status IN ('queued', 'running', 'waiting')) AS "activeRun"
     FROM chat`,
    [chatId, userId]
  );
  return opened ?? null;
}

/** Whether a chat of this person is private, which never changes. Null when they have no such chat. */
export async function isPrivateChat(chatId: number, userId: string): Promise<boolean | null> {
  const [chat] = await db.query<{ isPrivate: boolean }>(`SELECT "isPrivate" FROM "Chat" WHERE id = $1::int AND "userId" = $2::text`, [chatId, userId]);
  return chat?.isPrivate ?? null;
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
