---
type: Prisma Model
title: File
description: "A file sent with a message, stored in the database."
resource: ../../prisma/schema.prisma
tags: [data, prisma, attachments]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T12:53:51Z }
---

Written by [/api/runs](/api/runs.md), up to `FILE_STORAGE_MB` a person. Files sent through the older routes are not stored, see [models and files](/ai/models-and-files.md).

| Field | Type | Notes |
|-------|------|-------|
| `id` | String, primary key | UUID made by the server |
| `userId`, `chatId` | | Owner and [chat](/data/chat.md); the file is deleted with either |
| `name`, `mimeType` | String | |
| `size` | Int | Bytes in `data`, so that a person's total is a sum that does not read the files |
| `data` | Bytes | In raw SQL, `decode(value, 'base64')` turns base64 text into it |
