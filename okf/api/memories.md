---
type: API Endpoint
title: /api/memories
description: Lists what a person asked Luno to remember, and deletes one of them.
resource: ../../src/app/api/memories/route.ts
tags: [api, memory]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:21:40Z }
---

Both need a session (`401`) and find only the signed-in person's own [memories](/data/memory.md).

| Request | Result |
|---------|--------|
| `GET /api/memories` | `[{ id, text, createdAt }]`, newest first |
| `DELETE /api/memories/:id` | `{ success: true }`; `400` for an id no row can have, `404` if this person has no such memory |

Memories are listed and deleted in the settings dialog (`src/components/chat/MemorySettings.tsx`). The switch above them is `memory` in the [preferences](/api/preferences.md), on by default: while it is off, nothing is saved and nothing saved is used.
