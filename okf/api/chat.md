---
type: API Endpoint
title: /api/chat
description: List the signed-in user's chats or delete one.
resource: ../../src/app/api/chat/route.ts
tags: [api, chat, prisma]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T13:14:13Z }
---

Both methods need a Clerk session ([auth](/auth.md)); without one they return `401`.

| Method | Input | Result |
|--------|-------|--------|
| `GET` | none | `[{ id, title, isPrivate }]` for the user's [chats](/data/chat.md), newest `updatedAt` first, without private chats 24 hours past their last message |
| `DELETE` | query `chatId` | `{ success: true }`; `400` if `chatId` is not a positive whole number, `404` if the chat is missing or not the user's |

# DELETE details

Deletes the chat, and the database deletes everything in it with it. Only the owner may delete.

A chat is created by its first message, through [/api/runs](/api/runs.md).
