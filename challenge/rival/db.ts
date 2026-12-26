import { readFile } from "node:fs/promises";
import pg from "pg";

export type Message = { id: number; role: "user" | "assistant"; content: string };

/** Connects to the Postgres in DATABASE_URL and creates the tables if they are missing. */
export async function openDatabase(): Promise<pg.Pool> {
  if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL to a Postgres database");
  const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  db.on("error", (error) => console.error("A database connection was lost:", error.message));
  await db.query(await readFile(new URL("schema.sql", import.meta.url), "utf8"));
  return db;
}

export async function createChat(db: pg.Pool): Promise<number> {
  return (await db.query("INSERT INTO chats DEFAULT VALUES RETURNING id")).rows[0].id;
}

export async function chatExists(db: pg.Pool, chatId: number): Promise<boolean> {
  return (await db.query("SELECT 1 FROM chats WHERE id = $1", [chatId])).rowCount === 1;
}

/** Oldest first, with each reply below its question, also if another question was asked before it was finished. */
export async function listMessages(db: pg.Pool, chatId: number): Promise<Message[]> {
  const sql = `
    SELECT id, role, content FROM messages LEFT JOIN replies ON reply_id = id
    WHERE chat_id = $1 ORDER BY coalesce(question_id, id), id`;
  return (await db.query(sql, [chatId])).rows;
}

/** Leaves out what Postgres cannot store: NUL characters, and half an emoji at the end, whose other half is still to come. */
const storable = (text: string) => text.replaceAll("\0", "").replace(/[\ud800-\udbff]$/, "");

/**
 * Saves a question together with the note that its reply is being written (attempt 1). `isNew` is false if the chat
 * already has a question with this key, which is then left as it is.
 */
export async function saveQuestion(db: pg.Pool, chatId: number, content: string, key: string | null) {
  const sql = `
    WITH question AS (
      INSERT INTO messages (chat_id, role, content, key) VALUES ($1, 'user', $2, $3)
      ON CONFLICT (chat_id, key) DO NOTHING RETURNING id
    )
    INSERT INTO replies (question_id, attempts) SELECT id, 1 FROM question RETURNING question_id`;
  const added = (await db.query(sql, [chatId, storable(content), key])).rows[0];
  if (added) return { questionId: added.question_id as number, isNew: true };
  const { id } = (await db.query("SELECT id FROM messages WHERE chat_id = $1 AND key = $2", [chatId, key])).rows[0];
  return { questionId: id as number, isNew: false };
}

/** Says that this attempt is still being written, and how far it is. False if another attempt has taken over. */
export async function keepReply(db: pg.Pool, questionId: number, attempt: number, text: string): Promise<boolean> {
  const sql = "UPDATE replies SET alive_at = now(), text = $3 WHERE question_id = $1 AND attempts = $2";
  return (await db.query(sql, [questionId, attempt, storable(text)])).rowCount === 1;
}

/** Takes over the replies nobody has been writing for a while. Of several servers that try, one gets each reply. */
export async function takeCutOff(db: pg.Pool, staleMs: number, except: number[]) {
  const sql = `
    UPDATE replies SET attempts = attempts + 1, alive_at = now(), text = '' FROM messages
    WHERE messages.id = question_id AND reply_id IS NULL
      AND alive_at < now() - $1 * interval '1 millisecond' AND question_id <> ALL ($2::integer[])
    RETURNING question_id AS "questionId", chat_id AS "chatId", attempts AS attempt`;
  return (await db.query(sql, [staleMs, except])).rows as { questionId: number; chatId: number; attempt: number }[];
}

/** Saves a finished reply and returns it. Saves nothing if another attempt has taken over. */
export async function saveReply(db: pg.Pool, questionId: number, attempt: number, content: string): Promise<Message | undefined> {
  const sql = `
    WITH reply AS (
      INSERT INTO messages (chat_id, role, content)
      SELECT chat_id, 'assistant', $3 FROM messages JOIN replies ON question_id = messages.id
      WHERE question_id = $1 AND attempts = $2 AND reply_id IS NULL FOR UPDATE OF replies
      RETURNING id, role, content
    ), noted AS (UPDATE replies SET reply_id = reply.id, text = '' FROM reply WHERE question_id = $1)
    SELECT * FROM reply`;
  return (await db.query(sql, [questionId, attempt, storable(content)])).rows[0];
}

/** The state of a reply: the finished `message`, or the `text` so far. Undefined if it failed or never was. */
export async function findReply(db: pg.Pool, questionId: number) {
  const sql = `
    SELECT attempts AS attempt, text, CASE WHEN id IS NOT NULL THEN
      json_build_object('id', id, 'role', role, 'content', content) END AS message
    FROM replies LEFT JOIN messages ON id = reply_id WHERE question_id = $1`;
  return (await db.query(sql, [questionId])).rows[0] as { attempt: number; text: string; message: Message | null } | undefined;
}

/** Forgets a reply that failed, so that nobody tries it again. */
export async function dropReply(db: pg.Pool, questionId: number, attempt: number): Promise<void> {
  await db.query("DELETE FROM replies WHERE question_id = $1 AND attempts = $2 AND reply_id IS NULL", [questionId, attempt]);
}
