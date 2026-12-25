---
type: API Endpoint
title: /api/account/export
description: Downloads everything the signed-in person has saved, as one JSON file.
resource: ../../src/app/api/account/export/route.ts
tags: [api, account, privacy]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:17:40Z }
---

`GET` only, `401` without a session. The answer is a file named `luno-data-<date>.json` with `exportedAt`, `account` (`null` for a person without a [row](/data/user.md)), `settings`, [`memories`](/data/memory.md), [`chats`](/data/chat.md) (without `context`), [`messages`](/data/message.md) of all chats and [`files`](/data/file.md) with their `data` in base64. Runs, with their copies of the settings, and daily counts are not in it, nor is an answer that is still being written. A private chat is left out from 24 hours after its last message, also when it has not been deleted yet.

`exportData` (`src/lib/runs/exportData.ts`) reads messages 500 at a time (fewer when they are long, about 4 MB) and files 5 at a time, and sends each part as soon as it is read. If the database fails half way the connection is broken off, so an incomplete file does not look complete.

The link is in the settings dialog, see [chat interface](/ui/chat-ui.md).
