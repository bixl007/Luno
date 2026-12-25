---
type: API Endpoint
title: /api/chat
description: List the signed-in user's chats or delete one.
resource: ../../src/app/api/chat/route.ts
tags: [api, chat, prisma]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:24:58Z }
---

Both methods need a Clerk session ([auth](/auth.md)); without one they return `401`.

| Method | Input | Result |
|--------|-------|--------|
| `GET` | query `q`, optional: only chats that have it in their title or a message, whatever the case | `[{ id, title, isPrivate, pinned, updatedAt }]` for the user's [chats](/data/chat.md), newest `updatedAt` first, without private chats 24 hours past their last message |
| `POST` | JSON `{ firstMessage? , title? }` (`title` is only used when there is no `firstMessage`; a `title` that is not text is a `400`) | With `firstMessage`: a [stream](/ai/streaming.md) whose `done` event carries the chat with its messages. Without: the empty chat as plain JSON |
| `PATCH` on `/api/chat/:id` | JSON with any of `title` (1 to 100 characters), `pinned`, `leafId` | `{ success: true }`. `leafId` shows the branch through that message, down to its newest one. None of it changes `updatedAt`. `404` if the chat is missing, not the user's or an expired private one, or has no such message |
| `DELETE` | query `chatId` | `{ success: true }`; `400` if `chatId` is not a positive whole number, `404` if the chat is missing or not the user's |

# DELETE details

Deletes the chat, and the database deletes everything in it with it. Only the owner may delete.

A chat is created by its first message, through [/api/runs](/api/runs.md).
