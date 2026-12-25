import { readFile } from "node:fs/promises";
import pg from "pg";
import type { ChatMessage } from "./model.ts";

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

export async function listMessages(db: pg.Pool, chatId: number): Promise<Message[]> {
  return (await db.query("SELECT id, role, content FROM messages WHERE chat_id = $1 ORDER BY id", [chatId])).rows;
}

export async function saveMessage(db: pg.Pool, chatId: number, role: ChatMessage["role"], content: string): Promise<Message> {
  const sql = "INSERT INTO messages (chat_id, role, content) VALUES ($1, $2, $3) RETURNING id, role, content";
  return (await db.query(sql, [chatId, role, content])).rows[0];
}
