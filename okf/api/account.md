---
type: API Endpoint
title: /api/account
description: Deletes the signed-in user's data and their Clerk account.
resource: ../../src/app/api/account/route.ts
tags: [api, account, clerk]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T12:38:19Z }
---

`DELETE` only, with no body. It always acts on the signed-in user.

1. `deleteUserData(userId)` (`src/lib/db/deleteUser.ts`) deletes the [User](/data/user.md) row, and the database deletes everything the person owns with it, in the same statement. A person with no data is not an error, and the shared `luno-ai` user is refused.
2. The Clerk account is deleted with `clerkClient().users.deleteUser`. An account Clerk no longer has (`404`) counts as deleted.
3. `deleteUserData` runs once more, because a request that was already under way can have made the row again. A failure here is logged and the answer is still `success`: the person can no longer sign in to repeat it, and the webhook below does the same.

| Condition | Response |
|-----------|----------|
| No session | `401` |
| Database failure | `500`, nothing was deleted and the account still works |
| Clerk failure | `502`, the data is gone but the account is not; the same request can be sent again |
| Otherwise | `{ success: true }` |

Clerk then sends `user.deleted` to the [webhook](/api/clerk-webhook.md), which runs the same deletion again. The button is in the settings dialog, see [chat interface](/ui/chat-ui.md).
