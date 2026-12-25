---
type: API Endpoint
title: /api/message
description: List a chat's messages, or post a user message and receive the stored AI reply.
resource: ../../src/app/api/message/route.ts
tags: [api, messages, gemini]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:24:58Z }
---

Both methods need a Clerk session ([auth](/auth.md)); without one they return `401`.

| Method | Input | Result |
|--------|-------|--------|
| `GET` | query `chatId` | `{ messages, activeRun, isPrivate }`, see [below](#get-details); `404` unless the chat belongs to the signed-in user, and for a private chat 24 hours past its last message |
| `POST` | JSON `{ chatId, content, model?, attachments? }` | A [stream](/ai/streaming.md) whose `done` event carries `{ user, assistant }`, the two stored messages (`assistant` is `null` if the model gave nothing) |

`model` is a model id from the picker (missing, `auto` or unknown means Auto) and `attachments` is up to four `{ name, mimeType, data }` files with base64 `data` ([models and files](/ai/models-and-files.md)). Both return `400` for a `chatId` that is not a positive whole number. `POST` also returns `400` when `chatId` is missing, when there is neither text nor a file, or when an attachment is refused (the body says why), and `404` when the [chat](/data/chat.md) does not exist, belongs to someone else, or is private: private chats are answered through [/api/runs](/api/runs.md) only. These, and `401`, are plain JSON responses sent before any streaming starts.

# GET details

* `messages`: the branch of the chat that is on screen, oldest first: the message in `Chat.leafId` and everything it follows. Each has `id`, `role`, `content`, `createdAt`, `parentId`, `runId`, `sources`, `attachments` and `siblings`: the ids of the messages that take its place on the other branches, in order, with its own among them. Messages saved without a run and without a parent, as `POST` does, are all shown in the order they were saved, if the branch begins with a message without a run. A chat without a leaf is read from its newest message.
* `activeRun`: `{ id, questionId }` of the reply being made, or `null`. Its events are at [/api/runs](/api/runs.md). Both are read in one statement, so a reply that has just ended is among the messages.
* `isPrivate`: whether the chat is private.

# POST flow

Check the chat belongs to the user, start the stream, and call `generateGeminiResponse(content, chat.context, send, { model, attachments, preferences })` ([reply loop](/ai/reply-loop.md)) while the user message, the `updatedAt` bump and the `luno-ai` upsert are saved alongside it (the model does not need the database, so saving adds no waiting). The file names, not the files, are stored on the message so `status` and `delta` events flow to the browser, store the reply as role `assistant` under the synthetic `luno-ai` user, append to the chat's [context](/data/chat-context.md) with the source list stripped, and send `done`. The full sequence is in [request flow](/request-flow.md).

The route sets `maxDuration = 60` because a reply with web search makes several sequential calls, see [limits and quotas](/operations/limits-and-quotas.md).
