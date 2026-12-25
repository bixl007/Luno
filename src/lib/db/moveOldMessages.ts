import type { Db, Source } from "@/lib/engine/types";

// Gives messages saved by the version before runs what the engine saves with its own: the message before them, and
// their sources apart from the text. See okf/operations/go-live.md for when it is run.

export type Database = Db & { transaction<T>(run: (tx: Db) => Promise<T>): Promise<T> };
export type Moved = {
  /** Chats that were changed. */
  chats: number;
  /** Messages that got the message before them. */
  linked: number;
  /** Those of them that are not on the branch on screen, because putting them there would have changed other branches. */
  beside: number;
  /** Source lists moved out of the text. */
  sources: number;
  /** Answers with something like the app's source list that is not exactly that. They are left as they are. */
  unread: number;
  /** Chats left for the next time, because a reply was being made. */
  busy: number;
};

const MARKER = "\n\n---\n**Sources**\n";
const HAS_LIST = `m.role = 'assistant' AND m.sources IS NULL AND strpos(m.content, E'${MARKER.replaceAll("\n", "\\n")}') > 0`;
/** Whether message `m` was saved by the version before runs. */
const OLD = `(m."runId" IS NULL AND NOT EXISTS (SELECT 1 FROM "Run" WHERE "questionId" = m.id))`;

const CHATS = `
  SELECT DISTINCT m."chatId" AS id FROM "Message" m
  WHERE ((m."parentId" IS NULL AND EXISTS (SELECT 1 FROM "Message" e WHERE e."chatId" = m."chatId" AND e.id < m.id)) OR (${HAS_LIST})) AND ${OLD}
  ORDER BY 1`;

const MESSAGES = `
  SELECT m.id, m."parentId", c."leafId", ${OLD} AS old, m."runId" IS NOT NULL AS answer, CASE WHEN ${HAS_LIST} AND ${OLD} THEN m.content END AS listed,
    EXISTS (SELECT 1 FROM "Run" WHERE "chatId" = c.id AND status IN ('queued', 'running', 'waiting')) AS busy
  FROM "Chat" c JOIN "Message" m ON m."chatId" = c.id WHERE c.id = $1::int ORDER BY m.id`;
type Row = { id: number; parentId: number | null; leafId: number | null; old: boolean; answer: boolean; listed: string | null; busy: boolean };

const SAVE = `
  UPDATE "Message" m SET "parentId" = COALESCE(n."parentId", m."parentId"), content = COALESCE(n.content, m.content), sources = COALESCE(n.sources, m.sources)
  FROM jsonb_to_recordset($1::jsonb) AS n(id int, "parentId" int, content text, sources jsonb) WHERE m.id = n.id`;

/** Takes the list the app added off the end of an answer. Null unless every character of it is as the app writes it. */
function splitSources(content: string): { content: string; sources: Source[] } | null {
  const at = content.lastIndexOf(MARKER);
  const lines = content.slice(at + MARKER.length).split("\n");
  const sources = lines.flatMap((line) => {
    const [, title, url] = /^- \[([^[\]]+)\]\((https?:\/\/\S+)\)$/i.exec(line) ?? [];
    return url ? [{ title, url }] : [];
  });
  return at > 0 && lines.length <= 6 && sources.length === lines.length ? { content: content.slice(0, at), sources } : null;
}

async function moveChat(db: Db, chatId: number, write: boolean): Promise<Moved> {
  const moved: Moved = { chats: 0, linked: 0, beside: 0, sources: 0, unread: 0, busy: 0 };
  // Saving a message, sending, finishing a reply and deleting all need this row, and take it before any message. The
  // messages are read by the next statement, which also sees what was saved while this one waited.
  if (write) await db.query(`SELECT id FROM "Chat" WHERE id = $1::int FOR UPDATE`, [chatId]);
  const rows = await db.query<Row>(MESSAGES, [chatId]);
  if (!rows.length) return moved;
  if (rows[0].busy) return { ...moved, busy: 1 };

  const changes = new Map<number, { id: number; parentId?: number; content?: string; sources?: Source[] }>();
  const change = (id: number, more: object) => changes.set(id, { ...changes.get(id), id, ...more });
  const link = (row: Row, parentId: number) => {
    row.parentId = parentId;
    change(row.id, { parentId });
  };

  const { leafId } = rows[0];
  let leaf = leafId;
  const linked: number[] = [];
  rows.forEach((row, i) => {
    if (row.listed !== null) {
      const split = splitSources(row.listed);
      if (split) change(row.id, split);
      moved[split ? "sources" : "unread"]++;
    }
    if (!row.old || row.parentId !== null || i === 0) return;
    linked.push(row.id);
    if (leaf !== null && leaf < row.id) {
      link(row, leaf);
      leaf = row.id;
      return;
    }
    const previous = rows[i - 1].id;
    const next = rows.filter((other) => other.parentId === previous);
    link(row, previous);
    // A question that was sent while this message was being saved follows the one before it, and moves behind this one.
    // A run's answer stays with its question, and where there are branches the question may be there on purpose.
    if (next.length === 1 && !next[0].answer) link(next[0], row.id);
  });

  if (leaf !== null) {
    const parents = new Map(rows.map((row) => [row.id, row.parentId]));
    const shown = new Set<number>();
    for (let id: number | null | undefined = leaf; id && !shown.has(id); id = parents.get(id)) shown.add(id);
    moved.beside = linked.filter((id) => !shown.has(id)).length;
  }
  moved.linked = linked.length;
  moved.chats = changes.size ? 1 : 0;
  if (write && changes.size) await db.query(SAVE, [JSON.stringify([...changes.values()])]);
  // An empty leafId stays empty: it stands for the newest message, also one that the earlier version still saves.
  // Plain SQL, because Prisma would also move updatedAt.
  if (write && leaf !== leafId) await db.query(`UPDATE "Chat" SET "leafId" = $2::int WHERE id = $1::int`, [chatId, leaf]);
  return moved;
}

/**
 * Moves every message that was not moved yet, or only counts them. Each chat is one transaction that locks no other
 * chat, so it can run while people write, stop anywhere and be run again.
 */
export async function moveOldMessages(db: Database, write: boolean, report: (done: number, of: number) => void = () => {}): Promise<Moved> {
  const total: Moved = { chats: 0, linked: 0, beside: 0, sources: 0, unread: 0, busy: 0 };
  const chats = await db.query<{ id: number }>(CHATS);
  // shortcut: one chat after another, five round trips each; move several side by side if there are many thousands.
  for (const [i, { id }] of chats.entries()) {
    const moved = write ? await db.transaction((tx) => moveChat(tx, id, true)) : await moveChat(db, id, false);
    for (const key of Object.keys(total) as (keyof Moved)[]) total[key] += moved[key];
    report(i + 1, chats.length);
  }
  return total;
}
