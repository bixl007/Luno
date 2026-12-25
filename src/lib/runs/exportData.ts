import type { Db } from "@/lib/engine/types";
import { errorSummary } from "@/lib/errorSummary";
import { readPreferences } from "@/lib/preferences";
import { EXPIRED } from "./chats";

const VISIBLE = `c."userId" = $1::text AND NOT ${EXPIRED}`;

const PERSON = `SELECT email, username, preferences, "createdAt" AT TIME ZONE 'UTC' AS "createdAt" FROM "User" WHERE id = $1::text`;
const MEMORIES = `SELECT id, text, "createdAt" FROM "Memory" WHERE "userId" = $1::text ORDER BY id`;
const CHATS = `
  SELECT c.id, c.title, c.pinned, c."isPrivate", c."createdAt" AT TIME ZONE 'UTC' AS "createdAt", c."updatedAt" AT TIME ZONE 'UTC' AS "updatedAt"
  FROM "Chat" c WHERE ${VISIBLE} ORDER BY c.id`;
// Messages and files are read in parts, each starting after the last id of the one before, to keep little in memory.
// A part of messages ends after 500, or once those before are 4 MB: a pasted text can be that long by itself.
const MESSAGES = `
  WITH part AS (
    SELECT m.*, sum(octet_length(m.content)) OVER (ORDER BY m.id) - octet_length(m.content) AS before
    FROM "Message" m JOIN "Chat" c ON c.id = m."chatId" WHERE ${VISIBLE} AND m.id > $2::int ORDER BY m.id LIMIT 500
  )
  SELECT id, "chatId", "parentId", role, content, sources, attachments, "createdAt" AT TIME ZONE 'UTC' AS "createdAt"
  FROM part WHERE before < 4000000 ORDER BY id`;
// encode() breaks base64 into lines, which is undone here.
const FILES = `
  SELECT f.id, f."chatId", f.name, f."mimeType", f.size, translate(encode(f.data, 'base64'), E'\\n', '') AS data
  FROM "File" f JOIN "Chat" c ON c.id = f."chatId" WHERE ${VISIBLE} AND f.id > $2::text ORDER BY f.id LIMIT 5`;

async function* pieces(db: Db, userId: string): AsyncGenerator<string> {
  const [person] = await db.query(PERSON, [userId]);
  const { preferences, ...account } = person ?? {};
  const start = {
    exportedAt: new Date(),
    account: person ? account : null,
    settings: readPreferences(preferences),
    memories: await db.query(MEMORIES, [userId]),
    chats: await db.query(CHATS, [userId]),
  };
  yield JSON.stringify(start).slice(0, -1); // left open for the two lists below

  for (const [name, sql, first] of [["messages", MESSAGES, 0], ["files", FILES, ""]] as const) {
    yield `,\n"${name}":[`;
    let after: unknown = first;
    for (let rows; (rows = await db.query(sql, [userId, after])).length; after = rows.at(-1)!.id) {
      yield (after === first ? "" : ",\n") + rows.map((row) => JSON.stringify(row)).join(",\n");
    }
    yield "]";
  }
  yield "}\n";
}

/** Everything a person has saved in Luno, as the pieces of one JSON document. Throws if it cannot be completed. */
export async function* exportData(db: Db, userId: string): AsyncGenerator<string> {
  try {
    yield* pieces(db, userId);
  } catch (error) {
    console.error("Exporting account data failed:", errorSummary(error));
    throw new Error("The export was not completed"); // Next logs what a stream throws, so the cause stays out of it
  }
}
