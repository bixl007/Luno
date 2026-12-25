import type { Db, ModelOutput, RunEvent, RunEventBody, RunInput, RunRow, RunStatus, SavedMessage, StepRow, ToolOutput } from "./types";

// Every change to a run. Each function here is one SQL statement, so it happens completely or not at all, and each
// decides by the database's clock, engine_now(). Statements lock rows in the order person, chat, run, as deletes do.

/** The run a worker holds and the number of the last event it knows of. A write with an old epoch or number is refused. */
export type Position = { runId: string; epoch: number; seq: number };
/** What a worker can add to the log. Only `finishRun` writes the `end`, so nothing can follow it. */
export type Progress = Exclude<RunEventBody, { type: "end" }>;
/** A write that changes more than the log needs an event of its own: its number shows whether the write was saved. */
type WithEvent = [...Progress[], Progress];
export type Written = { seq: number; stopRequested: boolean };

const LEASE = `engine_now() + interval '8 seconds'`;
const RUN = `id, "chatId", "userId", "questionId", status, epoch, takeovers, seq, "stopRequested", input`;
const CLAIMABLE = `(status = 'queued' OR (status IN ('running', 'waiting') AND "leaseUntil" < engine_now()) OR (status = 'waiting' AND "stopRequested"))`;

/** Without what Postgres refuses to store: null characters and halves of surrogate pairs. */
const clean = (text: string) => text.toWellFormed().replaceAll("\0", "");
const json = (value: unknown) =>
  JSON.stringify(value, (_, part) => {
    if (typeof part === "string") return clean(part);
    if (!part || typeof part !== "object" || Array.isArray(part)) return part;
    return Object.fromEntries(Object.entries(part).map(([key, item]) => [clean(key), item]));
  });

export type Limits = {
  replies: number;
  research: number;
  /** Research answers a day for all people together. */
  researchForEveryone: number;
  /** Bytes of files one person can keep. */
  storageBytes: number;
};
export type Send = {
  /** UUID for the new run, made by the server. */
  runId: string;
  /** UUID the browser made for this send: the same key always finds the same run. */
  clientKey: string;
  userId: string;
  /** Missing for a new chat; `title` and `isPrivate` are only used for a new one. */
  chatId?: number;
  title: string;
  isPrivate: boolean;
  content: string;
  model?: string;
  mode: RunInput["mode"];
  /** `id` is a UUID made by the server, `data` is base64. */
  files: { id: string; name: string; mimeType: string; data: string }[];
  /** Another answer to this question of the chat; `content` is not used. */
  questionId?: number;
  /** The new question comes after this message of the chat, instead of after the last one. Null: it is another first question. */
  parentId?: number | null;
  /** Files stored with an earlier question of the same chat, to use again. They are not stored or counted twice. */
  fileIds?: string[];
  /** Finished steps of the run `forkOf` in the same chat, from the first to `forkStep`. The new run goes on after them. */
  steps?: StepRow[];
  forkOf?: string;
  forkStep?: number;
  limits: Limits;
};
export type CreateResult =
  /** `remaining` is how many replies the person has left today. */
  | { kind: "created" | "existing"; run: RunRow; chat: { id: number; title: string | null }; remaining: number }
  | { kind: "busy"; runId: string }
  | { kind: "limit"; which: "replies" | "research" | "researchForEveryone" }
  | { kind: "storage" | "notFound" | "noUser" };

// $1 run id, $2 person, $3 client key, $4 chat id or null, $5 the send, $6 allowances, $7 bytes a person can keep,
// $8 question to answer again or null, $9 whether $10 is the message to come after, $11 and $12 run and step forked from.
//
// `verdict` decides from what the statement saw when it began. That can be out of date once the person's row is locked,
// so `person` only locks the version of the row that was seen, and every accepted send makes a new version: two sends of
// one person never both act on the same view. The loser saves nothing and is tried again. Allowances shared by everyone
// are not covered by that lock: when one is used up in between, `counted` sets a null, which fails the whole statement.
const CREATE_RUN = `
WITH clock AS (
  -- One time for the whole statement, and the UTC day it falls on.
  SELECT now, (now AT TIME ZONE 'UTC')::timestamp(3) AS utc, (now AT TIME ZONE 'UTC')::date AS day FROM (SELECT engine_now() AS now) c
), seen AS (
  -- The person's row as this statement sees it. xmin changes with every update of it.
  SELECT xmin::text AS version, preferences FROM "User" WHERE id = $2::text
), existing AS (
  -- The run this send already made, if it is a repeat.
  SELECT ${RUN} FROM "Run" WHERE "userId" = $2::text AND "clientKey" = $3::text
), handled AS (
  -- The key of a send that was saved already, also when its run was deleted with its chat.
  SELECT 1 FROM "SendKey" WHERE "userId" = $2::text AND "clientKey" = $3::text
), target AS (
  -- The chat to add to, if it is this person's and, when private, not past its day.
  SELECT c.id FROM "Chat" c, clock WHERE c.id = $4::int AND c."userId" = $2::text AND NOT (c."isPrivate" AND c."updatedAt" <= clock.utc - interval '24 hours')
), astray AS (
  -- A question, a message or a run that was named and is not in that chat.
  SELECT 1 WHERE ($8::int IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Message" m, target WHERE m.id = $8::int AND m."chatId" = target.id AND m.role = 'user'))
    OR ($10::int IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Message" m, target WHERE m.id = $10::int AND m."chatId" = target.id))
    OR ($11::text IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Run" r, target WHERE r.id = $11::text AND r."chatId" = target.id AND r."userId" = $2::text))
), reused AS (
  -- Stored files to use again. Those of another chat or person are left out.
  SELECT f.id, f.name, f."mimeType", w.ord FROM jsonb_array_elements_text($5::jsonb->'fileIds') WITH ORDINALITY AS w(id, ord)
  JOIN "File" f ON f.id = w.id JOIN target ON f."chatId" = target.id WHERE f."userId" = $2::text
), active AS (
  -- A reply that is still being made in that chat.
  SELECT r.id FROM "Run" r, target WHERE r."chatId" = target.id AND r.status IN ('queued', 'running', 'waiting')
), files AS (
  -- The files, as bytes.
  SELECT f->>'id' AS id, f->>'name' AS name, f->>'mimeType' AS "mimeType", decode(f->>'data', 'base64') AS data
  FROM jsonb_array_elements($5::jsonb->'files') f
), allowance AS (
  -- What the send uses up, in a fixed order, with what was used today.
  SELECT a.ord, a.item->>'which' AS which, a.item->>'key' AS key, a.item->>'userId' AS "userId", (a.item->>'limit')::int AS "limit", COALESCE(u.count, 0) AS used
  FROM jsonb_array_elements($6::jsonb) WITH ORDINALITY AS a(item, ord) LEFT JOIN "Usage" u ON u.key = a.item->>'key' AND u.day = (SELECT day FROM clock)
), verdict AS (
  -- The first rule that refuses the send, or that it can be created.
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM seen) THEN 'noUser'
    WHEN EXISTS (SELECT 1 FROM existing) THEN 'existing'
    WHEN EXISTS (SELECT 1 FROM handled) THEN 'notFound'
    WHEN $4::int IS NOT NULL AND NOT EXISTS (SELECT 1 FROM target) THEN 'notFound'
    WHEN EXISTS (SELECT 1 FROM astray) THEN 'notFound'
    WHEN EXISTS (SELECT 1 FROM active) THEN 'busy'
    WHEN EXISTS (SELECT 1 FROM allowance WHERE used >= "limit") THEN 'limit'
    WHEN EXISTS (SELECT 1 FROM files) AND (SELECT sum(octet_length(data)) FROM files) + (SELECT COALESCE(sum(size), 0) FROM "File" WHERE "userId" = $2::text) > $7::int THEN 'storage'
    ELSE 'created'
  END AS kind
), person AS (
  -- Locks the row, and only the version that was seen. No row here means that nothing below happens.
  UPDATE "User" SET "createdAt" = "createdAt"
  WHERE id = $2::text AND xmin::text = (SELECT version FROM seen) AND (SELECT kind FROM verdict) = 'created'
  RETURNING id
), chat AS MATERIALIZED (
  -- Locks the chat, after the person, as deletes do. Chats from before branches have no leaf until their next message.
  SELECT c.id, COALESCE(c."leafId", (SELECT max(id) FROM "Message" WHERE "chatId" = c.id)) AS "leafId", c."isPrivate" FROM person, "Chat" c WHERE c.id = $4::int AND c."userId" = person.id FOR UPDATE OF c
), ids AS MATERIALIZED (
  -- Ids for the new rows, which point to each other. Everything below is inserted from here.
  SELECT COALESCE(chat.id, nextval(pg_get_serial_sequence('"Chat"', 'id'))::int) AS chat,
    COALESCE($8::int, nextval(pg_get_serial_sequence('"Message"', 'id'))::int) AS question, CASE WHEN $9::boolean THEN $10::int ELSE chat."leafId" END AS parent, COALESCE(chat."isPrivate", ($5::jsonb->>'isPrivate')::boolean) AS private
  FROM person LEFT JOIN chat ON true WHERE $4::int IS NULL OR chat.id IS NOT NULL
), created AS (
  -- The run. Until its lease ends it is left to the worker that is about to take it.
  INSERT INTO "Run" (id, "chatId", "userId", "questionId", "clientKey", "forkOf", "forkStep", seq, input, "createdAt", "leaseUntil")
  SELECT $1::text, ids.chat, $2::text, ids.question, $3::text, $11::text, $12::int, jsonb_array_length($5::jsonb->'events'),
    $5::jsonb->'input' || jsonb_build_object('preferences', seen.preferences, 'isPrivate', ids.private,
      'fileIds', ($5::jsonb->'input'->'fileIds') || COALESCE((SELECT jsonb_agg(id ORDER BY ord) FROM reused), '[]')), clock.now, clock.now + interval '8 seconds'
  FROM ids, seen, clock
  RETURNING ${RUN}
), noted AS (
  -- Its key, which outlives the chat: this statement can land once more after its connection dropped.
  INSERT INTO "SendKey" ("userId", "clientKey", "createdAt") SELECT $2::text, $3::text, clock.now FROM created, clock
), copied AS (
  -- The steps it goes on after, if it was forked from another run.
  INSERT INTO "RunStep" ("runId", index, kind, name, input, output, epoch, "startedAt", "finishedAt")
  SELECT created.id, (s->>'index')::int, s->>'kind', s->>'name', s->'input', s->'output', 0, clock.now, clock.now
  FROM created, clock, jsonb_array_elements($5::jsonb->'steps') s
), told AS (
  -- And their events, with the labels they had.
  INSERT INTO "RunEvent" ("runId", seq, epoch, type, data)
  SELECT created.id, e.ord::int, 0, e.item->>'type', e.item->'data' || CASE e.item->>'type' WHEN 'step' THEN COALESCE((
      SELECT jsonb_build_object('label', o.data->'label') FROM "RunEvent" o
      WHERE o."runId" = $11::text AND o.type = 'step' AND o.data->'step' = e.item->'data'->'step' ORDER BY o.seq LIMIT 1), '{}') ELSE '{}' END
  FROM created, jsonb_array_elements($5::jsonb->'events') WITH ORDINALITY AS e(item, ord)
), assistant AS (
  -- The author of all answers.
  -- Without a username: a person may already have the one it would get, and then no answer could be saved.
  INSERT INTO "User" (id, email) SELECT 'luno-ai', 'luno-ai@local' FROM ids ON CONFLICT DO NOTHING
), added AS (
  -- The chat, if it is new.
  INSERT INTO "Chat" (id, "userId", title, "isPrivate", "leafId", "createdAt", "updatedAt")
  SELECT ids.chat, $2::text, $5::jsonb->>'title', ids.private, ids.question, clock.utc, clock.utc FROM ids, clock WHERE $4::int IS NULL
), moved AS (
  -- Or the chat there is, whose branch now ends at the question.
  UPDATE "Chat" c SET "leafId" = ids.question, "updatedAt" = clock.utc FROM ids, clock WHERE c.id = ids.chat
), question AS (
  -- The question, if it is a new one.
  INSERT INTO "Message" (id, content, "chatId", "userId", role, "parentId", attachments, "createdAt")
  SELECT ids.question, $5::jsonb->>'content', ids.chat, $2::text, 'user', ids.parent,
    (SELECT jsonb_agg(jsonb_build_object('name', name, 'mimeType', "mimeType") ORDER BY old, ord) FROM (
      SELECT 0 AS old, ord, f->>'name' AS name, f->>'mimeType' AS "mimeType" FROM jsonb_array_elements($5::jsonb->'files') WITH ORDINALITY AS e(f, ord)
      UNION ALL SELECT 1, ord, name, "mimeType" FROM reused) all_files), clock.utc
  FROM ids, clock WHERE $8::int IS NULL
), stored AS (
  -- Its files.
  INSERT INTO "File" (id, "userId", "chatId", name, "mimeType", size, data)
  SELECT f.id, $2::text, ids.chat, f.name, f."mimeType", octet_length(f.data), f.data FROM files f, ids
), counted AS (
  -- What was used up. A null where a limit is passed fails the whole statement.
  INSERT INTO "Usage" (day, key, "userId", count) SELECT clock.day, a.key, a."userId", 1 FROM allowance a, clock, created ORDER BY a.ord
  ON CONFLICT (day, key) DO UPDATE SET count = CASE WHEN "Usage".count < (SELECT "limit" FROM allowance WHERE key = excluded.key) THEN "Usage".count + 1 END
)
SELECT kind,
  (SELECT id FROM active) AS active,
  (SELECT which FROM allowance WHERE used >= "limit" ORDER BY ord LIMIT 1) AS which,
  (SELECT GREATEST("limit" - used - CASE kind WHEN 'created' THEN 1 ELSE 0 END, 0) FROM allowance WHERE which = 'replies') AS remaining,
  to_jsonb(run) AS run,
  COALESCE((SELECT title FROM "Chat" WHERE id = COALESCE(run."chatId", $4::int)), $5::jsonb->>'title') AS title
FROM verdict LEFT JOIN (SELECT * FROM created UNION ALL SELECT * FROM existing) run ON true`;

type CreateRow = { kind: CreateResult["kind"]; active: string; which: "replies" | "research" | "researchForEveryone"; remaining: number; run: RunRow | null; title: string | null };

/** What the log says about a finished step. */
function eventsOf({ index, kind, name, output }: StepRow): Progress[] {
  const step = { step: index, kind, name, label: kind === "model" ? "Thinking" : name };
  const text = kind === "model" ? (output as ModelOutput).text : "";
  return [
    { type: "step", data: { ...step, state: "started" } },
    ...(text ? [{ type: "text" as const, data: { step: index, text } }] : []),
    { type: "step", data: { ...step, state: (output as ToolOutput).failed ? "failed" : "finished" } },
  ];
}

/**
 * Saves a send: the question and its run, with the chat if it is new, the files and the raised counts. It never makes a
 * row for the person, so that a session that outlives a deleted account cannot bring the account back.
 */
export async function createRun(db: Db, send: Send): Promise<CreateResult> {
  const { runId, clientKey, userId, chatId, content, title, isPrivate, model, mode, limits, questionId, parentId, fileIds = [], steps = [], forkOf, forkStep } = send;
  const files = questionId === undefined ? send.files : [];
  if (steps.some((step, i) => step.index !== i || !step.output)) throw new Error("Only finished steps from the first on can be copied");
  const allowances: { which: string; key: string; userId?: string; limit: number }[] = [{ which: "replies", key: `replies:${userId}`, userId, limit: limits.replies }];
  if (mode === "research") {
    allowances.push({ which: "research", key: `research:${userId}`, userId, limit: limits.research });
    allowances.push({ which: "researchForEveryone", key: "research", limit: limits.researchForEveryone });
  }
  const body = json({ content, title, isPrivate, files, fileIds, steps, events: steps.flatMap(eventsOf), input: { model, mode, fileIds: files.map((file) => file.id) } });
  const params = [runId, userId, clientKey, chatId ?? null, body, json(allowances), limits.storageBytes, questionId ?? null, parentId !== undefined, parentId ?? null, forkOf ?? null, forkStep ?? null];

  let failures = 0;
  // A round without a result means that the person's row or the chat was changed in the meantime: by another send, new
  // settings or a deletion. The bound is a safety net against rounds without end. A failed statement may still have been saved: the next round finds it by its key.
  for (let round = 0; round < 50; round++) {
    let row: CreateRow;
    try {
      [row] = await db.query<CreateRow>(CREATE_RUN, params);
    } catch (error) {
      if (++failures === 3) throw error;
      continue;
    }
    const { kind, run } = row;
    if (kind === "busy") return { kind, runId: row.active };
    if (kind === "limit") return { kind, which: row.which };
    if (kind !== "created" && kind !== "existing") return { kind };
    if (run) return { kind, run, chat: { id: run.chatId, title: row.title }, remaining: row.remaining };
  }
  throw new Error("Too many sends at once");
}

/** Takes the run for a new worker. Null when it is held by another worker, has ended or does not exist. */
export async function claim(db: Db, runId: string): Promise<RunRow | null> {
  const [run] = await db.query<RunRow>(
    `UPDATE "Run" SET epoch = epoch + 1, status = 'running', "leaseUntil" = ${LEASE}, takeovers = takeovers + CASE status WHEN 'running' THEN 1 ELSE 0 END
     WHERE id = $1::text AND ${CLAIMABLE} RETURNING ${RUN}`,
    [runId],
  );
  return run ?? null;
}

/**
 * Adds events to the log together with whatever else `also` changes, renews the lease and reads the stop flag.
 * Null when nothing was written: another worker has the run, it ended, or this batch was already saved. A worker that
 * does not know which reads the run with `loadRun`.
 */
async function write(db: Db, at: Position, events: Progress[], step?: { when: string; also: string; params: unknown[]; first?: string; more?: string; set?: string }): Promise<Written | null> {
  const [written] = await db.query<Written>(
    `WITH ${step?.first ?? ""} mine AS (
       UPDATE "Run" SET seq = seq + jsonb_array_length($4::jsonb), ${step?.set ?? `"leaseUntil" = ${LEASE}`}
       WHERE id = $1::text AND epoch = $2::int AND status = 'running' AND seq = $3::int ${step ? `AND ${step.when}` : ""}
       RETURNING id, epoch, seq, "stopRequested"
     ), ${step ? `step AS (${step.also}), ${step.more ?? ""}` : ""} added AS (
       INSERT INTO "RunEvent" ("runId", seq, epoch, type, data)
       SELECT mine.id, $3::int + e.ord::int, mine.epoch, e.item->>'type', e.item->'data' FROM mine, jsonb_array_elements($4::jsonb) WITH ORDINALITY AS e(item, ord)
     )
     SELECT seq, "stopRequested" FROM mine`,
    [at.runId, at.epoch, at.seq, json(events), ...(step?.params ?? [])],
  );
  return written ?? null;
}

/** Adds events to the log. Without events it only renews the lease. */
export const append = (db: Db, at: Position, events: Progress[]) => write(db, at, events);

/** Starts a step, or starts one again that an earlier worker did not finish. A finished step is refused. */
export const startStep = (db: Db, at: Position, step: Omit<StepRow, "output">, events: WithEvent, set?: string) =>
  write(db, at, events, {
    set,
    when: `NOT EXISTS (SELECT 1 FROM "RunStep" WHERE "runId" = $1::text AND index = $5::int AND output IS NOT NULL)`,
    also: `INSERT INTO "RunStep" ("runId", index, kind, name, input, epoch) SELECT id, $5::int, $6::text, $7::text, $8::jsonb, epoch FROM mine
       ON CONFLICT ("runId", index) DO UPDATE SET kind = excluded.kind, name = excluded.name, input = excluded.input, epoch = excluded.epoch, "startedAt" = excluded."startedAt"`,
    params: [step.index, step.kind, step.name, json(step.input ?? null)],
  });

/** Starts a step that the page has to run. The run waits 2 minutes for `finishWaiting` and has no worker until then. */
export const startWaiting = (db: Db, at: Position, step: Omit<StepRow, "output">, events: WithEvent) =>
  startStep(db, at, step, events, `status = 'waiting', "leaseUntil" = engine_now() + interval '2 minutes'`);

/** Saves a step's result together with its last events, and the memory it asks to keep. Only the worker that started the step can finish it, once. */
export const finishStep = (db: Db, at: Position, step: { index: number; output: ModelOutput | ToolOutput }, events: WithEvent) =>
  write(db, at, events, {
    when: `EXISTS (SELECT 1 FROM "RunStep" WHERE "runId" = $1::text AND index = $5::int AND epoch = $2::int AND output IS NULL) AND ($7::text IS NULL OR EXISTS (SELECT 1 FROM owner))`,
    // The person's row is locked before the run, as deletes do.
    first: `owner AS MATERIALIZED (SELECT id FROM "User" WHERE $7::text IS NOT NULL AND id = (SELECT "userId" FROM "Run" WHERE id = $1::text) FOR KEY SHARE),`,
    more: `memory AS (INSERT INTO "Memory" ("userId", text, "createdAt") SELECT owner.id, $7::text, engine_now() FROM mine, owner),`,
    also: `UPDATE "RunStep" s SET output = $6::jsonb, "finishedAt" = engine_now() FROM mine WHERE s."runId" = mine.id AND s.index = $5::int`,
    params: [step.index, json(step.output), ("memory" in step.output && clean(step.output.memory ?? "").trim()) || null],
  });

/**
 * Ends the run: saves the last events, the answer and the `end` event that carries it, and moves the chat on to it.
 * `content` is `textOf` of all events of the run, these last ones included. Null when nothing was written, as in `write`.
 */
export async function finishRun(
  db: Db,
  at: Position,
  end: { status: "done" | "failed" | "stopped"; content: string; sources: NonNullable<SavedMessage["sources"]>; events: Progress[] },
): Promise<{ seq: number; message: SavedMessage } | null> {
  const [finished] = await db.query<{ seq: number; message: SavedMessage }>(
    `WITH chat AS MATERIALIZED (
       SELECT id FROM "Chat" WHERE id = (SELECT "chatId" FROM "Run" WHERE id = $1::text) FOR UPDATE
     ), mine AS (
       UPDATE "Run" r SET seq = r.seq + jsonb_array_length($4::jsonb) + 1, status = $5::text, "endedAt" = engine_now(), "leaseUntil" = NULL, input = r.input - 'preferences'
       FROM chat WHERE r.id = $1::text AND r."chatId" = chat.id AND r.epoch = $2::int AND r.status = 'running' AND r.seq = $3::int
       RETURNING r.id, r.epoch, r.seq, r."chatId", r."questionId", r."endedAt"
     ), answer AS (
       INSERT INTO "Message" (content, "chatId", "userId", role, "parentId", "runId", sources, "createdAt")
       SELECT $6::jsonb->>'content', "chatId", 'luno-ai', 'assistant', "questionId", id, NULLIF($6::jsonb->'sources', '[]'), "endedAt" AT TIME ZONE 'UTC' FROM mine
       RETURNING id, content, "chatId", role, "parentId", "runId", sources
     ), saved AS MATERIALIZED (
       SELECT to_jsonb(answer) || jsonb_build_object('createdAt', mine."endedAt") AS message FROM answer, mine
     ), added AS (
       INSERT INTO "RunEvent" ("runId", seq, epoch, type, data)
       SELECT mine.id, $3::int + e.ord::int, mine.epoch, e.item->>'type', e.item->'data'
       FROM mine, saved, jsonb_array_elements($4::jsonb || jsonb_build_object('type', 'end', 'data', jsonb_build_object('status', $5::text, 'message', saved.message))) WITH ORDINALITY AS e(item, ord)
     ), moved AS (
       UPDATE "Chat" c SET "updatedAt" = mine."endedAt" AT TIME ZONE 'UTC',
         "leafId" = CASE WHEN c."leafId" = mine."questionId" THEN answer.id ELSE c."leafId" END,
         -- The previous version of the app reads its history from here.
         context = COALESCE(c.context || E'\\n', '') || 'User: ' || q.content
           || COALESCE(E'\\n(Attached: ' || (SELECT string_agg(a.item->>'name', ', ' ORDER BY a.ord) FROM jsonb_array_elements(q.attachments) WITH ORDINALITY AS a(item, ord)) || ')', '')
           || E'\\nAI: ' || answer.content
       FROM mine, answer, "Message" q WHERE c.id = mine."chatId" AND q.id = mine."questionId"
     )
     SELECT mine.seq, saved.message FROM mine, saved`,
    [at.runId, at.epoch, at.seq, json(end.events), end.status, json({ content: end.content, sources: end.sources })],
  );
  return finished ?? null;
}

/** Hands the run over to whoever claims it next. False when this worker no longer has it. */
export async function release(db: Db, at: Position): Promise<boolean> {
  const rows = await db.query(
    `UPDATE "Run" SET status = 'queued', "leaseUntil" = engine_now() WHERE id = $1::text AND epoch = $2::int AND status = 'running' RETURNING id`,
    [at.runId, at.epoch],
  );
  return rows.length > 0;
}

/**
 * Notes that the owner pressed Stop; a worker sees it with its next write. When `claimable`, no worker has the run and
 * the caller has to end it by executing it. Null when this person has no such run.
 */
export async function requestStop(db: Db, runId: string, userId: string): Promise<{ claimable: boolean } | null> {
  const [found] = await db.query<{ claimable: boolean }>(
    `WITH asked AS (
       UPDATE "Run" SET "stopRequested" = true WHERE id = $1::text AND "userId" = $2::text AND status IN ('queued', 'running', 'waiting') RETURNING ${CLAIMABLE} AS claimable
     )
     SELECT COALESCE((SELECT claimable FROM asked), false) AS claimable FROM "Run" WHERE id = $1::text AND "userId" = $2::text`,
    [runId, userId],
  );
  return found ?? null;
}

/**
 * Saves what the page sent back for a step it had to run, and gives the run to the next worker. Once: false when the run
 * is not this person's, does not wait for this step, or already has its result.
 */
export async function finishWaiting(db: Db, given: { runId: string; userId: string; index: number; output: ToolOutput }): Promise<boolean> {
  const { runId, userId, index, output } = given;
  const rows = await db.query(
    `WITH mine AS (
       UPDATE "Run" r SET seq = r.seq + 1, status = 'queued', "leaseUntil" = engine_now()
       WHERE r.id = $1::text AND r."userId" = $2::text AND r.status = 'waiting'
         AND EXISTS (SELECT 1 FROM "RunStep" s WHERE s."runId" = r.id AND s.index = $3::int AND s.epoch = r.epoch AND s.output IS NULL)
       RETURNING r.id, r.epoch, r.seq
     ), step AS (
       UPDATE "RunStep" s SET output = $4::jsonb, "finishedAt" = engine_now() FROM mine WHERE s."runId" = mine.id AND s.index = $3::int
     ), added AS (
       INSERT INTO "RunEvent" ("runId", seq, epoch, type, data)
       SELECT mine.id, mine.seq, mine.epoch, 'step', (
         SELECT e.data - 'input' FROM "RunEvent" e WHERE e."runId" = $1::text AND e.type = 'step' AND (e.data->>'step')::int = $3::int ORDER BY e.seq DESC LIMIT 1
       ) || jsonb_build_object('state', $5::text) FROM mine
     )
     SELECT id FROM mine`,
    [runId, userId, index, json(output), output.failed ? "failed" : "finished"],
  );
  return rows.length > 0;
}

export async function loadRun(db: Db, runId: string): Promise<RunRow | null> {
  const [run] = await db.query<RunRow>(`SELECT ${RUN} FROM "Run" WHERE id = $1::text`, [runId]);
  return run ?? null;
}

export const loadSteps = (db: Db, runId: string) =>
  db.query<StepRow>(`SELECT index, kind, name, input, output FROM "RunStep" WHERE "runId" = $1::text ORDER BY index`, [runId]);

/** The events after number `after`, and whether the run needs a worker. Null when the run does not exist. */
export async function readEvents(db: Db, runId: string, after: number): Promise<{ status: RunStatus; claimable: boolean; events: RunEvent[] } | null> {
  const [log] = await db.query<{ status: RunStatus; claimable: boolean; events: RunEvent[] }>(
    `SELECT status, ${CLAIMABLE} AS claimable,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('seq', e.seq, 'type', e.type, 'data', e.data) ORDER BY e.seq) FROM "RunEvent" e WHERE e."runId" = r.id AND e.seq > $2::int), '[]') AS events
     FROM "Run" r WHERE id = $1::text`,
    [runId, after],
  );
  return log ?? null;
}

/** The run that has gone longest without a worker, if there is one. */
export async function findAbandoned(db: Db): Promise<string | null> {
  const [run] = await db.query<{ id: string }>(
    // The clock is read in a subselect, or Postgres would not use the index on "leaseUntil".
    `SELECT id FROM "Run" WHERE status IN ('queued', 'running', 'waiting') AND "leaseUntil" < (SELECT engine_now()) ORDER BY "leaseUntil" LIMIT 1`,
  );
  return run?.id ?? null;
}
