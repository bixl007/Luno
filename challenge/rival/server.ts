import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import type pg from "pg";
import {
  chatExists,
  createChat,
  dropReply,
  findReply,
  keepReply,
  listMessages,
  openDatabase,
  saveQuestion,
  saveReply,
  takeCutOff,
} from "./db.ts";
import { callModel, type CallModel } from "./model.ts";

const MAX_BODY_BYTES = 100_000;
const REPLY_TIMEOUT_MS = 60_000;
/** A reply that was cut off is given up after this many attempts, in case writing it is what crashes the server. */
const MAX_ATTEMPTS = 5;
/** How often a server notes in the database how far a reply is, and looks there for one that another server writes. */
const BEAT_MS = 500;
/** A reply without such a note for this long was cut off, so any server may write it again. */
const STALE_MS = 5_000;
const FAILED = { type: "error", message: "Something went wrong. Please try again." };
const FILES: Record<string, [file: string, type: string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/chat.js": ["chat.js", "text/javascript; charset=utf-8"],
};

type App = { db: pg.Pool; callModel: CallModel };

type Question = { questionId: number; chatId: number; attempt: number };

/** The replies that this server is writing now, by the id of their question. */
const running = new Map<number, { text: string; readers: Set<ServerResponse> }>();

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createApp(app: App) {
  return createServer((req, res) => {
    handle(app, req, res).catch((error) => {
      if (!(error instanceof HttpError)) console.error("Request failed:", error);
      if (res.headersSent) res.end();
      else if (error instanceof HttpError) sendJson(res, error.status, { error: error.message });
      else sendJson(res, 500, { error: "Something went wrong. Please try again." });
    });
  });
}

async function handle(app: App, req: IncomingMessage, res: ServerResponse) {
  const path = new URL(req.url!, "http://localhost").pathname;

  if (req.method === "GET" && Object.hasOwn(FILES, path)) {
    const [file, type] = FILES[path];
    res.writeHead(200, { "Content-Type": type }).end(await readFile(new URL(`public/${file}`, import.meta.url)));
    return;
  }
  if (req.method === "POST" && path === "/api/chats") return sendJson(res, 201, { id: await createChat(app.db) });

  const questionId = Number(path.match(/^\/api\/replies\/(\d{1,9})$/)?.[1]);
  if (req.method === "GET" && questionId) return follow(app, questionId, res);

  const chatId = Number(path.match(/^\/api\/chats\/(\d{1,9})\/messages$/)?.[1]);
  if (!chatId || !(await chatExists(app.db, chatId))) throw new HttpError(404, "Not found");
  if (req.method === "GET") return sendJson(res, 200, await listMessages(app.db, chatId));
  if (req.method === "POST") {
    const { content, key } = await readQuestion(req);
    const { questionId, isNew } = await saveQuestion(app.db, chatId, content, key);
    if (isNew) writeReply(app, { questionId, chatId, attempt: 1 });
    return follow(app, questionId, res);
  }
  throw new HttpError(405, "Method not allowed");
}

/** Writes and saves the reply to a saved question, whether or not somebody reads along. */
async function writeReply({ db, callModel }: App, { questionId, chatId, attempt }: Question) {
  const reply = { text: "", readers: new Set<ServerResponse>() };
  running.set(questionId, reply);
  // Writing to a reader who left does nothing, so the reply is still finished and saved.
  const send = (event: object) => reply.readers.forEach((res) => res.write(toLine(event)));

  const takenOver = new AbortController();
  const beat = setInterval(() => {
    send({ type: "token", text: "" }); // tells the reader that the connection still works
    keepReply(db, questionId, attempt, reply.text).then(
      (mine) => mine || takenOver.abort(new Error("Another server took over this reply")),
      (error) => console.error("Could not note how far a reply is:", error),
    );
  }, BEAT_MS);

  // Readers who get neither "done" nor "error" come back and find out what became of the reply.
  try {
    const messages = await listMessages(db, chatId);
    const history = messages.slice(0, messages.findIndex(({ id }) => id === questionId) + 1);
    let text: string;
    try {
      text = await callModel(
        history.map(({ role, content }) => ({ role, content })),
        (token) => {
          reply.text += token;
          send({ type: "token", text: token });
        },
        AbortSignal.any([AbortSignal.timeout(REPLY_TIMEOUT_MS), takenOver.signal]),
      );
    } catch (error) {
      console.error("Reply failed:", error);
      if (takenOver.signal.aborted) return;
      // After a crash the model may not be back yet either, so this reply goes stale and is written again.
      if (attempt > 1 && attempt < MAX_ATTEMPTS) return;
      await dropReply(db, questionId, attempt);
      send(FAILED);
      return;
    }
    const message = await saveReply(db, questionId, attempt, text);
    if (message) send({ type: "done", message });
  } catch (error) {
    console.error("The database failed during a reply, which will be written again:", error);
  } finally {
    clearInterval(beat);
    running.delete(questionId);
    reply.readers.forEach((res) => res.end());
  }
}

/** Streams the reply to a question as one JSON object per line: what is written so far, then the rest as it arrives. */
async function follow({ db }: App, questionId: number, res: ServerResponse) {
  const headers = { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache", "Question-Id": questionId };
  const reply = running.get(questionId);
  if (reply) {
    // Sent before the first word, so that the reader knows that the question has arrived.
    res.writeHead(200, headers).flushHeaders();
    if (reply.text) res.write(toLine({ type: "token", text: reply.text }));
    reply.readers.add(res);
    return;
  }

  // It is finished, another server is writing it, or it was cut off and will be written again.
  let state = await findReply(db, questionId);
  if (!state) throw new HttpError(404, "There is no reply to this question. Please try again.");
  res.writeHead(200, headers);
  const { attempt } = state;
  let sent = 0;
  while (state && !state.message) {
    // Another attempt starts from the beginning, and so does a reader who comes back.
    if (state.attempt !== attempt || res.destroyed) return void res.end();
    const text = state.text.slice(sent);
    sent += text.length;
    res.write(toLine({ type: "token", text }));
    await sleep(BEAT_MS);
    state = await findReply(db, questionId);
  }
  res.end(toLine(state ? { type: "done", message: state.message } : FAILED));
}

/** Writes the replies again that were cut off, here or on another server. */
async function rescueReplies(app: App) {
  for (;;) {
    try {
      for (const question of await takeCutOff(app.db, STALE_MS, [...running.keys()])) {
        if (question.attempt <= MAX_ATTEMPTS) writeReply(app, question);
        else await dropReply(app.db, question.questionId, question.attempt);
      }
    } catch (error) {
      console.error("Could not look for replies that were cut off:", error);
    }
    await sleep(BEAT_MS);
  }
}

const toLine = (event: object) => `${JSON.stringify(event)}\n`;

async function readQuestion(req: IncomingMessage): Promise<{ content: string; key: string | null }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new HttpError(413, "This message is too long");
  let body: any;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new HttpError(400, "The request is not JSON");
  }
  if (typeof body?.content !== "string" || !body.content.trim()) throw new HttpError(400, "Write a message first");
  const key = body.key ?? null;
  if (key !== null && (typeof key !== "string" || key.length > 100 || key.includes("\0"))) throw new HttpError(400, "The key is not a short text");
  return { content: body.content, key };
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
}

if (import.meta.main) {
  const app = { db: await openDatabase(), callModel };
  const server = createApp(app);
  server.listen(Number(process.env.PORT ?? 3000), "127.0.0.1", () => {
    rescueReplies(app);
    const address = server.address();
    console.log(`Listening on http://127.0.0.1:${typeof address === "object" ? address?.port : address}`);
  });
}
