---
type: Prisma Model
title: SendKey
description: "The keys of recent sends, kept after their chat is deleted."
resource: ../../prisma/schema.prisma
tags: [data, prisma, runs]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:48:04Z }
---

| Field | Type | Notes |
|-------|------|-------|
| `userId`, `clientKey` | String, primary key together | The person, and the UUID the browser made for the send. Deleted with the person |
| `createdAt` | Timestamptz | |

[createRun](/engine/store.md) saves it in the same statement as the [run](/data/run.md). A send can land in the database long after its connection dropped, when its retry was already saved. The run holds the key too, but it is deleted with its chat; this row is what still shows that the send was handled, so nothing is saved a second time.

Each send deletes a limited number of keys older than a day (`src/lib/runs/cleanup.ts`). It holds no text.
