---
type: API Endpoint
title: /api/message
description: Read a chat's messages and the reply in progress.
resource: ../../src/app/api/message/route.ts
tags: [api, messages, gemini]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T13:14:13Z }
---

Needs a Clerk session ([auth](/auth.md)); without one it returns `401`.

| Method | Input | Result |
|--------|-------|--------|
| `GET` | query `chatId` | `{ messages, activeRun }`, see [below](#get-details); `404` unless the chat belongs to the signed-in user, and for a private chat 24 hours past its last message |

A `chatId` that is not a positive whole number is a `400`.

# GET details

* `messages`: the branch of the chat that is on screen, oldest first: the message in `Chat.leafId` and everything it follows. Each has `id`, `role`, `content`, `createdAt`, `parentId`, `runId`, `sources` and `attachments`. Messages from before runs have no parent and are all shown, also before a branch that follows them. A chat without a leaf is read from its newest message.
* `activeRun`: `{ id, questionId }` of the reply being made, or `null`. Its events are at [/api/runs](/api/runs.md). Both are read in one statement, so a reply that has just ended is among the messages.

Messages are sent through [/api/runs](/api/runs.md).
