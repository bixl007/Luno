---
type: Prisma Model
title: Memory
description: "A short fact a person asked Luno to remember."
resource: ../../prisma/schema.prisma
tags: [data, prisma, memory]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:21:40Z }
---

A person sees and deletes their memories in the settings dialog, through [/api/memories](/api/memories.md). They are in the [download](/api/account-export.md).

`id` (Int, auto-increment), `userId`, `text`, `createdAt`. Deleted with the [person](/data/user.md).
