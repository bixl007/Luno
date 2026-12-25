---
type: API Endpoint
title: /api/account
description: Deletes the signed-in user's data and their Clerk account.
resource: ../../src/app/api/account/route.ts
tags: [api, account, clerk]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T11:49:37Z }
---

`DELETE` only, with no body. It always acts on the signed-in user.

1. `deleteUserData(userId)` (`src/lib/db/deleteUser.ts`) deletes the person's messages, every message in their [chats](/data/chat.md), the chats and the [User](/data/user.md) row, in one transaction. A person with no data is not an error, and the shared `luno-ai` user is refused.
2. The Clerk account is deleted with `clerkClient().users.deleteUser`. An account Clerk no longer has (`404`) counts as deleted.

| Condition | Response |
|-----------|----------|
| No session | `401` |
| Database failure | `500`, nothing was deleted and the account still works |
| Clerk failure | `502`, the data is gone but the account is not; the same request can be sent again |
| Otherwise | `{ success: true }` |

Clerk then sends `user.deleted` to the [webhook](/api/clerk-webhook.md), which runs the same deletion again. The button is in the settings dialog, see [chat interface](/ui/chat-ui.md).
