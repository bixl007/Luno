// What the model is told about the conversation before the new question.
import { MAX_TOTAL_BYTES, type Attachment, type AttachmentMeta } from "@/lib/attachments";
import type { Db, RunRow } from "@/lib/engine/types";
import { withoutCitations } from "./citations";
import { attachmentNote, MAX_CONTEXT_CHARS, promptWithFiles } from "./prompt";

/** How far back to look. The character budget nearly always ends the history sooner. */
const MAX_MESSAGES = 100;
/** Files of this many turns that had any are sent again, so that follow-up questions about them work. */
const FILE_TURNS = 3;
export const SOURCES_MARKER = "\n\n---\n**Sources**\n";
const LEFT_OUT = "(Earlier messages were left out.)";

/** Drops the source list that used to be appended to answers, so the model does not read it back. */
export function withoutSources(text: string): string {
  const at = text.lastIndexOf(SOURCES_MARKER);
  return at === -1 ? text : text.slice(0, at);
}

export type Turn = { role: "user" | "assistant"; text: string; files: Attachment[] };
type Row = { role: string; content: string; attachments: AttachmentMeta[] | null; sources: unknown; fileIds: string[] | null };

const LINE = `
  WITH RECURSIVE line AS (
    SELECT m.id, m."parentId", 0 AS depth FROM "Message" m JOIN "Chat" c ON c.id = m."chatId"
    WHERE m.id = $1::int AND c.id = $2::int AND c."userId" = $3::text
    UNION ALL
    SELECT m.id, m."parentId", line.depth + 1 FROM line JOIN "Message" m ON m.id = line."parentId"
    WHERE m."chatId" = $2::int AND line.depth < $4::int
  )
  SELECT m.role, m.content, m.attachments, m.sources,
    (SELECT r.input->'fileIds' FROM "Run" r WHERE r."questionId" = m.id ORDER BY r."createdAt" DESC LIMIT 1) AS "fileIds"
  FROM line JOIN "Message" m ON m.id = line.id ORDER BY line.depth`;

// Files are taken in the order given until they no longer fit. encode() breaks base64 into lines, which providers refuse.
const FILES = `
  SELECT id, name, "mimeType", translate(encode(data, 'base64'), E'\\n', '') AS data
  FROM (
    SELECT f.*, sum(f.size) OVER (ORDER BY wanted.position) AS total
    FROM jsonb_array_elements_text($1::jsonb) WITH ORDINALITY AS wanted(id, position) JOIN "File" f ON f.id = wanted.id
    WHERE f."userId" = $2::text AND f."chatId" = $3::int
  ) f WHERE total <= $4::int`;

/**
 * The turns of the conversation, oldest first, ending with the run's question. Only messages of the same chat on the
 * question's own branch are read, whole messages up to the character budget, and no two turns in a row have the same role.
 */
export async function loadHistory(db: Db, run: Pick<RunRow, "chatId" | "userId" | "questionId" | "input">): Promise<Turn[]> {
  const rows = await db.query<Row>(LINE, [run.questionId, run.chatId, run.userId, MAX_MESSAGES]);
  if (!rows.length) throw new Error("The question was not found");
  const [question, ...earlier] = rows; // newest first
  question.fileIds = run.input.fileIds;

  const ids = rows.flatMap((row) => (row.fileIds?.length ? [row.fileIds] : [])).slice(0, FILE_TURNS).flat();
  const stored = ids.length ? await db.query<Attachment & { id: string }>(FILES, [JSON.stringify(ids), run.userId, run.chatId, MAX_TOTAL_BYTES]) : [];
  const filesOf = (row: Row): Attachment[] =>
    (row.fileIds ?? []).flatMap((id) => stored.filter((file) => file.id === id).map(({ name, mimeType, data }) => ({ name, mimeType, data })));

  const turns: Turn[] = [{ role: "user", text: promptWithFiles(question.content, run.input.fileIds), files: filesOf(question) }];
  /** Puts a turn before the others, joined with the next one if both have the same role. Its files go last: the newest come first. */
  const prepend = (turn: Turn) => {
    if (!turn.text && !turn.files.length) return;
    if (turn.role !== turns[0].role) return turns.unshift(turn);
    turns[0] = { role: turn.role, text: `${turn.text}\n\n${turns[0].text}`, files: [...turns[0].files, ...turn.files] };
  };

  let room = MAX_CONTEXT_CHARS;
  let kept = 0;
  for (const row of earlier) {
    const role = row.role === "user" ? "user" : "assistant";
    let text = (role === "user" ? row.content + attachmentNote(row.attachments ?? []) : withoutCitations(withoutSources(row.content), row.sources)).trim();
    if (text.length > room) {
      if (kept) break;
      // The message just before the question is never left out: a follow-up such as "make it shorter" is about it.
      text = `…${text.slice(1 - room).toWellFormed()}`; // the cut may fall inside an emoji
    }
    room -= text.length;
    kept++;
    prepend({ role, text, files: filesOf(row) });
  }
  const dropped = earlier.slice(kept);
  // Some providers want the first turn to be the user's.
  if (dropped.length || turns[0].role === "assistant") prepend({ role: "user", text: LEFT_OUT, files: dropped.flatMap(filesOf) });
  return turns;
}
