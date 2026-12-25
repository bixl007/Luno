---
type: Prisma Model
title: Message
description: A single user or assistant message belonging to a chat.
resource: ../../prisma/schema.prisma
tags: [data, prisma, messages]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T13:14:13Z }
---

# Schema

| Field | Type | Notes |
|-------|------|-------|
| `id` | Int, primary key | Auto-increment |
| `content` | String | Markdown. Answers from before runs may end with their source list (`---`, `**Sources**` and links) |
| `createdAt` | DateTime | Default now; messages are read oldest first |
| `chatId` | Int | See [Chat](/data/chat.md) |
| `userId` | String | The author, a real user or `luno-ai` ([User](/data/user.md)) |
| `role` | String | `user` or `assistant` |
| `parentId` | Int? | The message before this one; messages with the same parent are branches. Emptied if the parent is deleted. Empty on messages from before [runs](/api/runs.md) |
| `runId` | String?, unique | The [run](/data/run.md) that wrote this answer, empty on a question |
| `sources` | Json? | `[{ title, url }]` of the pages an answer used |
| `attachments` | Json? | `[{ name, mimeType }]` for the files sent with a user message. The files are stored in [File](/data/file.md); those sent before runs were not, so the model cannot look at them again |

Written by [/api/runs](/api/runs.md) and the [engine](/engine/index.md).
