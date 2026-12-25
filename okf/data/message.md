---
type: Prisma Model
title: Message
description: A single user or assistant message belonging to a chat.
resource: ../../prisma/schema.prisma
tags: [data, prisma, messages]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T12:05:35Z }
---

# Schema

| Field | Type | Notes |
|-------|------|-------|
| `id` | Int, primary key | Auto-increment |
| `content` | String | Markdown. For assistant messages it may end with the source list ([reply loop](/ai/reply-loop.md)) |
| `createdAt` | DateTime | Default now; messages are read oldest first |
| `chatId` | Int | See [Chat](/data/chat.md) |
| `userId` | String | The author, a real user or `luno-ai` ([User](/data/user.md)) |
| `role` | String | `user` or `assistant` |
| `parentId` | Int? | The message before this one; messages with the same parent are branches. Emptied if the parent is deleted. Messages from before runs get it from [the move](/operations/go-live.md). Not written yet |
| `runId` | String?, unique | The [run](/data/run.md) that wrote this answer, empty on a question. Not written yet |
| `sources` | Json? | `[{ title, url }]` of the pages an answer used. Not written yet |
| `attachments` | Json? | `[{ name, mimeType }]` for the files sent with a user message. The files themselves are not stored, so after a reload the names show but the model cannot look at them again ([models and files](/ai/models-and-files.md)) |

Written by [/api/message](/api/message.md) and [/api/chat](/api/chat.md).
