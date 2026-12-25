---
type: API Endpoint
title: /api/runs
description: Send a message and get a run back at once, read the run's events as they are written, and stop it.
resource: ../../src/app/api/runs/route.ts
tags: [api, runs, sse, limits]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:04:36Z }
---

A reply is a [run](/data/run.md) that the [engine](/engine/index.md) works on. The page does not use these routes yet: it still sends through [/api/message](/api/message.md) and [/api/chat](/api/chat.md).

All three routes need a Clerk session ([auth](/auth.md)), otherwise `401`, and set `maxDuration = 300`, because a run may be worked on in the same function after the answer was sent. A run that does not exist, belongs to someone else, or is in a private chat past its time is a `404`. Errors are JSON `{ error }` with a sentence for the person.

# POST /api/runs

`{ clientKey, chatId?, content, attachments?, model?, mode?, isPrivate? }`. `clientKey` is a UUID the browser makes for each send. Without `chatId` a new chat is made; `isPrivate` makes it a private one. With the `chatId` of a chat that is not private, `isPrivate: true` is a `400`, because the message would go to the normal providers. `model` is an id from the picker, anything else means Auto. `mode` is `normal` (default) or `research`. `attachments` are as in [/api/message](/api/message.md); the files are stored ([File](/data/file.md)).

| Status | Body | When |
|--------|------|------|
| `201` | `{ runId, chatId, questionId, title, remaining }` | The question and its run are saved; `remaining` is how many replies the person has left today |
| `200` | the same | `clientKey` was already accepted: nothing new is saved or counted |
| `400` | `{ error }` | The body is refused; nothing is saved |
| `404` | `{ error }` | No such chat for this person, or a repeated `clientKey` whose private chat is past its time |
| `409` | `{ error, runId }` | The chat has a reply in progress: `runId` |
| `413` | `{ error }` | The message is longer than 100,000 characters, or the person's file storage would be over its limit |
| `429` | `{ error }` | A daily allowance is used up ([usage](/data/usage.md), UTC days) |
| `401`, `503` | `{ error }` | From `ensureUser`, for a person without a row ([auth](/auth.md)) |

The answer is sent before any model is asked. After it (Next.js `after()`), in `src/lib/runs/cleanup.ts`:

* The new run is worked on. After a `200` or `409` the existing run is continued if nobody works on it.
* A new chat that is not private gets a [written title](/ai/chat-title.md), only if its title is still the provisional one. No title is asked for in a private chat, because that would send the message to Gemini.
* Private chats 24 hours past their last message are deleted, at most 100 a send. A chat that is being sent to or whose reply is being written is left alone.
* `text` events of runs that ended over 7 days ago are deleted, at most 1,000 a send. The answer is in its [message](/data/message.md); steps and the `end` event stay.
* One run that lost its worker is continued, whoever it belongs to, except in a private chat past its time.

A failure in one of these is logged and does not affect the others.

# GET /api/runs/:id/events

Server-Sent Events. Each has the event's number as `id` and `{ type, data }` as JSON in `data`; the types are in [run](/data/run.md). The stream starts after the number in the `Last-Event-ID` header, or else in `?after=`, or else from the beginning. A value that is not a whole number, or that the run has not reached, is a `400`. When an ended run has nothing more to send the answer is `204`, which keeps `EventSource` from connecting again.

A comment every 15 seconds keeps the connection open. The stream ends after the `end` event, when the log can't be read, or 260 seconds after the request came in, also if the database does not answer; that is before the function's limit, and before a worker in the same function hands over at 270 seconds. The browser then reconnects, after a second.

If nobody works on the run, this function does, and goes on when the browser leaves.

# POST /api/runs/:id/stop

`{ success: true }`, however often it is sent and also for a run that has ended. A worker sees the request with its next write. If the run has no worker this function takes it and ends it. The outcome is the run's `end` event.
