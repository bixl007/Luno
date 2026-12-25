import type { RunInput, RunRow } from "@/lib/engine/types";
import type { createTestDb } from "./pglite";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;
export type Said = { role?: "user" | "assistant"; text: string; files?: { id: string; name: string; mimeType: string; data: Buffer }[]; parentId?: number | null; chatId?: number };

/** Adds a person and an empty chat; returns the chat's id. */
export async function addChat(db: TestDb, userId: string): Promise<number> {
  await db.query(`INSERT INTO "User" (id, email) VALUES ($1::text, $1::text || '@example.com') ON CONFLICT DO NOTHING`, [userId]);
  const [chat] = await db.query<{ id: number }>(`INSERT INTO "Chat" ("userId", "updatedAt") VALUES ($1::text, engine_now() AT TIME ZONE 'UTC') RETURNING id`, [userId]);
  return chat.id;
}

/** Adds messages, each the child of the one before it unless it names a parent. Files are stored, and named by a run, as a send does. */
export async function addMessages(db: TestDb, userId: string, chatId: number, said: Said[], after: number | null = null): Promise<number[]> {
  const ids: number[] = [];
  for (const { role = "user", text, files = [], parentId = ids.at(-1) ?? after, chatId: chat = chatId } of said) {
    const meta = files.length ? JSON.stringify(files.map(({ name, mimeType }) => ({ name, mimeType }))) : null;
    const [row] = await db.query<{ id: number }>(
      `INSERT INTO "Message" (content, "chatId", "userId", role, "parentId", attachments) VALUES ($1::text, $2::int, $3::text, $4::text, $5::int, $6::jsonb) RETURNING id`,
      [text, chat, userId, role, parentId, meta]
    );
    ids.push(row.id);
    for (const { id, name, mimeType, data } of files) {
      await db.query(
        `INSERT INTO "File" (id, "userId", "chatId", name, "mimeType", size, data) VALUES ($1::text, $2::text, $3::int, $4::text, $5::text, $6::int, decode($7::text, 'base64'))`,
        [id, userId, chat, name, mimeType, data.length, data.toString("base64")]
      );
    }
    if (files.length) {
      await db.query(`INSERT INTO "Run" (id, "chatId", "userId", "questionId", "clientKey", status, input) VALUES ($1::text, $2::int, $3::text, $4::int, $1::text, 'done', $5::jsonb)`, [
        `run-${row.id}`, chat, userId, row.id, JSON.stringify({ fileIds: files.map((f) => f.id) }),
      ]);
    }
  }
  return ids;
}

export const runFor = (userId: string, chatId: number, questionId: number, input: Partial<RunInput> = {}): RunRow => ({
  id: "run", chatId, userId, questionId, status: "running", epoch: 1, takeovers: 0, seq: 0, stopRequested: false,
  input: { mode: "normal", fileIds: [], isPrivate: false, ...input },
});
