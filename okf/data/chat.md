---
type: Prisma Model
title: Chat
description: One conversation owned by a user, holding its messages and a running text history used as model context.
resource: ../../prisma/schema.prisma
tags: [data, prisma, chat]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T12:53:51Z }
---

# Schema

| Field | Type | Notes |
|-------|------|-------|
| `id` | Int, primary key | Auto-increment |
| `title` | String? | Provisional (start of the first message), then replaced by a generated title, see [chat titles](/ai/chat-title.md) |
| `context` | String? | Running history, see [chat context](/data/chat-context.md) |
| `createdAt` | DateTime | Default now |
| `updatedAt` | DateTime | Auto-updated; chats are listed by it, newest first |
| `userId` | String | Owner, see [User](/data/user.md) |
| `leafId` | Int? | The last [message](/data/message.md) of the branch on screen; emptied if that message is deleted. Written for [runs](/api/runs.md) only |
| `pinned` | Boolean, false | Not used yet |
| `isPrivate` | Boolean, false | Set when the chat is made through [/api/runs](/api/runs.md). Its replies use Groq only ([models in a run](/ai/run-model.md)). 24 hours after its last message it is no longer listed or opened, and a later send deletes it |
| `messages` | [Message](/data/message.md)[] | |

Created and deleted through [/api/chat](/api/chat.md). The database deletes its messages, [runs](/data/run.md) and [files](/data/file.md) with it.
