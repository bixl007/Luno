---
type: API Endpoint
title: /api/chat
description: List the signed-in user's chats, create a chat (optionally answering a first message), or delete a chat.
resource: ../../src/app/api/chat/route.ts
tags: [api, chat, prisma]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:24:58Z }
---

All methods need a Clerk session ([auth](/auth.md)); without one they return `401`.

| Method | Input | Result |
|--------|-------|--------|
| `GET` | query `q`, optional: only chats that have it in their title or a message, whatever the case | `[{ id, title, isPrivate, pinned, updatedAt }]` for the user's [chats](/data/chat.md), newest `updatedAt` first, without private chats 24 hours past their last message |
| `POST` | JSON `{ firstMessage? , title? }` (`title` is only used when there is no `firstMessage`; a `title` that is not text is a `400`) | With `firstMessage`: a [stream](/ai/streaming.md) whose `done` event carries the chat with its messages. Without: the empty chat as plain JSON |
| `PATCH` on `/api/chat/:id` | JSON with any of `title` (1 to 100 characters), `pinned`, `leafId` | `{ success: true }`. `leafId` shows the branch through that message, down to its newest one. None of it changes `updatedAt`. `404` if the chat is missing, not the user's or an expired private one, or has no such message |
| `DELETE` | query `chatId` | `{ success: true }`; `400` if `chatId` is not a positive whole number, `404` if the chat is missing or not the user's |

# POST details

1. Ensures a [User](/data/user.md) row exists, creating one with a placeholder email through `ensureUser` ([auth](/auth.md)) if the [webhook](/api/clerk-webhook.md) has not run yet: `401` if Clerk has no such account, `503` if Clerk cannot be reached or does not answer within 5 seconds.
2. Without `firstMessage`: creates an empty chat with the given `title`.
3. With `firstMessage` and/or `attachments` (and optionally `model`, see [models and files](/ai/models-and-files.md); a refused attachment is a `400`): creates the chat with a provisional title and the user [message](/data/message.md), then starts the stream. A better title is generated in parallel ([chat titles](/ai/chat-title.md)). Inside it the model runs ([reply loop](/ai/reply-loop.md)), `status` and `delta` events are sent as they happen, the route stores the reply as an assistant message of the synthetic user `luno-ai` (created on demand), and sets the chat's [context](/data/chat-context.md) to `User: <msg>\nAI: <reply>` with any source list removed, saves the generated title, and finally sends the `done` event with the full chat.

# DELETE details

Deletes the chat, and the database deletes everything in it with it. Only the owner may delete.

Part of the [request flow](/request-flow.md).
