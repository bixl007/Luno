---
type: Prisma Model
title: User
description: "A person (Clerk user id as primary key) or the synthetic assistant user with id luno-ai."
resource: ../../prisma/schema.prisma
tags: [data, prisma, auth]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T12:36:25Z }
---

# Schema

| Field | Type | Notes |
|-------|------|-------|
| `id` | String, primary key | The Clerk user id, no generated default |
| `username` | String?, unique | |
| `email` | String, unique | Placeholder `<id>@noemail.local` if created before the webhook |
| `preferences` | Json? | Profile and personalisation settings (nickname, occupation, bio, style, instructions, accent colour, Chopper on or off). Validated by `src/lib/preferences.ts`; invalid stored values fall back to the defaults. See [/api/preferences](/api/preferences.md) |
| `chats` | [Chat](/data/chat.md)[] | |
| `messages` | [Message](/data/message.md)[] | |
| `runs`, `files`, `memories`, `usage` | | See [Run](/data/run.md), [File](/data/file.md), [Memory](/data/memory.md) and [Usage](/data/usage.md) |
| `createdAt` | DateTime | Default now |

# Notes

* Rows are created by the [Clerk webhook](/api/clerk-webhook.md) or on demand by [/api/chat](/api/chat.md) and [/api/preferences](/api/preferences.md), always through `ensureUser`, and deleted with everything the person owns by the webhook or [/api/account](/api/account.md).
* Deleting a row makes the database delete everything that person owns. For `luno-ai` that would be every answer in every chat, so the trigger `User_keep_assistant` refuses it with a foreign key error (`23503`).
* The assistant is stored as a user with id `luno-ai`, email `luno-ai@local` and username `Luno`, upserted before each assistant message so that every [message](/data/message.md) has an author.
