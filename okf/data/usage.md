---
type: Prisma Model
title: Usage
description: "How much of an allowance was used on one UTC day."
resource: ../../prisma/schema.prisma
tags: [data, prisma, limits]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T12:53:51Z }
---

Raised by [createRun](/engine/store.md) for [/api/runs](/api/runs.md). The limits are [environment variables](/operations/environment.md).

| Field | Type | Notes |
|-------|------|-------|
| `day` | Date | The UTC day. In SQL `(engine_now() AT TIME ZONE 'UTC')::date`; through Prisma a `Date` at midnight UTC |
| `key` | String | Names the allowance and, for a person's own allowance, the person: `replies:<user id>`, `research:<user id>`, and `research` for everyone together. Primary key together with `day` |
| `userId` | String? | The person whose allowance it is, so that the row is deleted with their account. Empty for an allowance everyone shares |
| `count` | Int, 0 | |

It does not point to chats, so deleting a chat does not give any of the allowance back.
