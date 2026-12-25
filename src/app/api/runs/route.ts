import { randomUUID } from "node:crypto";
import { getAuth } from "@clerk/nextjs/server";
import { after, NextResponse } from "next/server";
import { pickModel } from "@/lib/ai/models";
import { fallbackTitle } from "@/lib/ai/title";
import { parseAttachments } from "@/lib/attachments";
import { ensureUser } from "@/lib/db/ensureUser";
import { db } from "@/lib/db/sql";
import { createRun, type Limits, type Send } from "@/lib/engine/store";
import type { RunInput } from "@/lib/engine/types";
import { readBody, readId, route } from "@/lib/http/route";
import { edit, fork, retry, type Branch, type Refusal } from "@/lib/runs/branches";
import { findRun, isPrivateChat, isUuid } from "@/lib/runs/chats";
import { nameChat, resume, tidyUp } from "@/lib/runs/cleanup";
import { work } from "@/lib/runs/deps";
import { MAX_MESSAGE_CHARS, readLimits } from "@/lib/runs/limits";

// The reply is written after the answer, in the same function.
export const maxDuration = 300;

const refuse = (status: number, error: string, more: object = {}) => NextResponse.json({ error, ...more }, { status });
const limitText = (limits: Limits) => ({
  replies: `You have used today's ${limits.replies} replies. The count starts again at midnight UTC.`,
  research: `You have used today's research answers (${limits.research} a day). The count starts again at midnight UTC.`,
  researchForEveryone: "Today's research answers are used up for everyone. The count starts again at midnight UTC.",
});

/** An optional id or number from the body: undefined when it is missing, null when it is no such thing. */
const optionalId = (value: unknown) => (value == null ? undefined : readId(value));

/** What to begin from when the body names a message or a run of its own chat instead of sending a new message. Undefined for a new message. */
async function readBranch(body: Record<string, any>, userId: string, content: string): Promise<Branch | Refusal | undefined> {
  const wanted = [body.retryOf, body.editOf, body.fork].filter((value) => value != null);
  if (!wanted.length) return undefined;
  const bad = { status: 400, error: "Invalid request" };
  if (wanted.length > 1 || body.attachments?.length) return bad;
  const messageId = optionalId(body.retryOf ?? body.editOf);
  if (messageId === null) return bad;
  if (body.retryOf != null) return retry(messageId!, userId);
  if (body.editOf != null) return content.trim() ? edit(messageId!, userId, content) : { status: 400, error: "Write a message" };

  const { runId, step, change = {} } = Object(body.fork);
  const { removeSource, query, question } = Object(change);
  const isText = (value: unknown, max: number) => value === undefined || (typeof value === "string" && !!value.trim() && value.length <= max);
  if (!isUuid(runId) || !Number.isInteger(step) || step < 0) return bad;
  if (!isText(query, 500) || !isText(question, MAX_MESSAGE_CHARS) || (removeSource !== undefined && !Number.isInteger(removeSource))) return bad;
  if ([removeSource, query, question].filter((value) => value !== undefined).length > 1) return { status: 400, error: "Change one thing at a time." };
  return fork(runId, userId, step, { removeSource, query, question });
}

export const POST = route(async (req) => {
  const startedAt = Date.now();
  const { userId } = getAuth(req);
  if (!userId) return refuse(401, "Unauthorized");
  const body = await readBody(req);
  if (!body) return refuse(400, "Invalid request");
  const { clientKey, content = "", isPrivate = false } = body;
  if (!isUuid(clientKey)) return refuse(400, "clientKey must be a UUID");
  if (typeof content !== "string") return refuse(400, "The message must be text");
  if (content.length > MAX_MESSAGE_CHARS) return refuse(413, `A message can have at most ${MAX_MESSAGE_CHARS.toLocaleString("en")} characters. Shorten it or attach the text as a file.`);
  if (body.mode != null && body.mode !== "normal" && body.mode !== "research") return refuse(400, "Unknown mode");
  if (typeof isPrivate !== "boolean") return refuse(400, "isPrivate must be true or false");
  const branch = await readBranch(body, userId, content);
  if (branch && "status" in branch) return refuse(branch.status, branch.error, branch.runId ? { runId: branch.runId } : {});
  const chatId = branch?.chatId ?? optionalId(body.chatId);
  if (chatId === null) return refuse(400, "Invalid chat id");
  const parentId = optionalId(body.parentId);
  if (parentId === null) return refuse(400, "Invalid message id");
  const parsed = parseAttachments(body.attachments);
  if ("error" in parsed) return refuse(400, parsed.error);
  const topic = content.trim() || parsed.attachments.map((file) => file.name).join(", ");
  if (!topic && !branch) return refuse(400, "Write a message or add a file");

  const mode: RunInput["mode"] = body.mode ?? branch?.mode ?? "normal";
  if (isPrivate || mode === "research") {
    // The chat decides who answers, whatever was sent. Null is a chat the store will not find either.
    const chatIsPrivate = chatId ? (branch?.isPrivate ?? (await isPrivateChat(chatId, userId))) : isPrivate;
    if (isPrivate && chatIsPrivate === false) return refuse(400, "This is not a private chat. Start a private chat to send a private message.");
    if (mode === "research" && chatIsPrivate) return refuse(400, "Research searches the web, so it is not available in a private chat.");
  }

  const limits = readLimits();
  const send: Send = {
    parentId, // a branch decides this itself
    ...branch,
    runId: randomUUID(), clientKey, userId, chatId, title: fallbackTitle(topic), isPrivate, content: branch?.content ?? content, model: pickModel(body.model ?? branch?.model)?.id, mode, limits,
    files: parsed.attachments.map((file) => ({ ...file, id: randomUUID() })),
  };
  let result = await createRun(db, send);
  if (result.kind === "noUser") {
    const found = await ensureUser(userId);
    if ("error" in found) return refuse(found.status, found.error);
    result = await createRun(db, send);
  }

  switch (result.kind) {
    case "noUser": // deleted a moment ago
      return refuse(401, "Unauthorized");
    case "notFound":
      return refuse(404, "Chat not found");
    case "limit":
      return refuse(429, limitText(limits)[result.which]);
    case "storage":
      return refuse(413, "Your file storage is full. Deleting old chats that have files frees space.");
    case "busy": {
      const { runId } = result;
      after(() => resume(runId, startedAt));
      return refuse(409, "Luno is still answering in this chat.", { runId });
    }
  }

  const { kind, run, chat, remaining } = result;
  // The store finds a repeated send in any chat, also in a private one that must no longer be shown.
  if (kind === "existing" && !(await findRun(run.id, userId))) return refuse(404, "Chat not found");
  if (kind === "existing") after(() => resume(run.id, startedAt));
  else {
    after(() => Promise.all([work(run.id, startedAt), tidyUp(startedAt), chatId === undefined && !run.input.isPrivate && nameChat(chat.id, topic)]));
  }
  return NextResponse.json({ runId: run.id, chatId: chat.id, questionId: run.questionId, title: chat.title, remaining }, { status: kind === "created" ? 201 : 200 });
});
