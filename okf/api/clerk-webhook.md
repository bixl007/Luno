---
type: API Endpoint
title: /api/webhooks/clerk
description: Verifies a Clerk (Svix) webhook and mirrors created and deleted users in the database.
resource: ../../src/app/api/webhooks/clerk/route.ts
tags: [api, webhook, clerk, svix]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T12:14:20Z }
---

`POST` only. Configure it in the Clerk dashboard for the `user.created` and `user.deleted` events and copy the signing secret into `CLERK_WEBHOOK_SECRET` ([environment](/operations/environment.md)).

| Condition | Response |
|-----------|----------|
| Missing `svix-id`, `svix-timestamp` or `svix-signature` header | `400` |
| `CLERK_WEBHOOK_SECRET` not set | `500` |
| Signature does not verify | `400` |
| Any other event type | `{ status: "ignored" }` |
| `user.deleted` | Deletes everything the person owns, as [/api/account](/api/account.md) does, and answers `{ status: "deleted" }`, also for an unknown or already deleted user. `400` without a user id, `500` if the database fails, so Clerk sends the event again |
| `user.created` without a user id or email | `400` |
| `user.created`, user already exists | The existing [User](/data/user.md) |
| `user.created` for an account Clerk no longer has | `{ status: "ignored" }` |
| `user.created` while Clerk cannot be reached | `500`, so Clerk sends the event again |
| `user.created` otherwise | Creates the user with id, username and primary email |

See [authentication](/auth.md).
