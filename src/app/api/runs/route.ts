import { randomUUID } from "node:crypto";
import { getAuth } from "@clerk/nextjs/server";
import { after, NextResponse } from "next/server";
import { pickModel } from "@/lib/ai/models";
import { fallbackTitle } from "@/lib/ai/title";
import { parseAttachments } from "@/lib/attachments";
import { ensureUser } from "@/lib/db/ensureUser";
import { db } from "@/lib/db/sql";
import { createRun, type Limits } from "@/lib/engine/store";
import { readBody, readId, route } from "@/lib/http/route";
import { findRun, isNormalChat, isUuid } from "@/lib/runs/chats";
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

export const POST = route(async (req) => {
  const startedAt = Date.now();
  const { userId } = getAuth(req);
  if (!userId) return refuse(401, "Unauthorized");
  const body = await readBody(req);
  if (!body) return refuse(400, "Invalid request");
  const { clientKey, content = "", model, mode = "normal", isPrivate = false } = body;
  if (!isUuid(clientKey)) return refuse(400, "clientKey must be a UUID");
  if (typeof content !== "string") return refuse(400, "The message must be text");
  if (content.length > MAX_MESSAGE_CHARS) return refuse(413, `A message can have at most ${MAX_MESSAGE_CHARS.toLocaleString("en")} characters. Shorten it or attach the text as a file.`);
  if (mode !== "normal" && mode !== "research") return refuse(400, "Unknown mode");
  if (typeof isPrivate !== "boolean") return refuse(400, "isPrivate must be true or false");
  const chatId = body.chatId == null ? undefined : readId(body.chatId);
  if (chatId === null) return refuse(400, "Invalid chat id");
  const parsed = parseAttachments(body.attachments);
  if ("error" in parsed) return refuse(400, parsed.error);
  const topic = content.trim() || parsed.attachments.map((file) => file.name).join(", ");
  if (!topic) return refuse(400, "Write a message or add a file");

  // The chat decides, so the message would go to the normal providers although it was meant to be private.
  if (isPrivate && chatId && (await isNormalChat(chatId, userId))) return refuse(400, "This is not a private chat. Start a private chat to send a private message.");

  const limits = readLimits();
  const send = {
    runId: randomUUID(), clientKey, userId, chatId, title: fallbackTitle(topic), isPrivate, content, model: pickModel(model)?.id, mode, limits,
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
