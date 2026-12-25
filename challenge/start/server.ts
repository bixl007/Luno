import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type pg from "pg";
import { chatExists, createChat, listMessages, openDatabase, saveMessage } from "./db.ts";
import { callModel, type CallModel } from "./model.ts";

const MAX_BODY_BYTES = 100_000;
const REPLY_TIMEOUT_MS = 60_000;
const FILES: Record<string, [file: string, type: string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/chat.js": ["chat.js", "text/javascript; charset=utf-8"],
};

type App = { db: pg.Pool; callModel: CallModel };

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

  const chatId = Number(path.match(/^\/api\/chats\/(\d{1,9})\/messages$/)?.[1]);
  if (!chatId || !(await chatExists(app.db, chatId))) throw new HttpError(404, "Not found");
  if (req.method === "GET") return sendJson(res, 200, await listMessages(app.db, chatId));
  if (req.method === "POST") return reply(app, chatId, await readContent(req), res);
  throw new HttpError(405, "Method not allowed");
}

/** Saves the question, streams the reply as one JSON object per line, and saves the reply. */
async function reply({ db, callModel }: App, chatId: number, content: string, res: ServerResponse) {
  await saveMessage(db, chatId, "user", content);
  const history = await listMessages(db, chatId);

  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache" });
  // Writing to a reader who left does nothing, so the reply is still finished and saved.
  const send = (event: object) => res.write(`${JSON.stringify(event)}\n`);
  try {
    const text = await callModel(
      history.map(({ role, content }) => ({ role, content })),
      (token) => send({ type: "token", text: token }),
      AbortSignal.timeout(REPLY_TIMEOUT_MS),
    );
    send({ type: "done", message: await saveMessage(db, chatId, "assistant", text) });
  } catch (error) {
    console.error("Reply failed:", error);
    send({ type: "error", message: "Something went wrong. Please try again." });
  }
  res.end();
}

async function readContent(req: IncomingMessage): Promise<string> {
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
  return body.content;
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
}

if (import.meta.main) {
  const server = createApp({ db: await openDatabase(), callModel });
  server.listen(Number(process.env.PORT ?? 3000), "127.0.0.1", () => {
    const address = server.address();
    console.log(`Listening on http://127.0.0.1:${typeof address === "object" ? address?.port : address}`);
  });
}
