---
type: Process
title: Chat message request flow
description: Step by step path of one user message, from the browser to the saved reply.
resource: ../src/app/api/runs/route.ts
tags: [flow, chat, runs]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T13:14:13Z }
---

# From question to answer

1. `Chat.tsx` calls `POST /api/runs` with `{ clientKey, chatId?, content, model?, attachments?, isPrivate? }` and shows the question at once. Without `chatId` a new chat is made. See [/api/runs](/api/runs.md).
2. The route checks the Clerk session ([auth](/auth.md)) and the input, then `createRun` saves the [message](/data/message.md), its files and a [run](/data/run.md) in one statement, or refuses: someone else's chat, a reply already in progress, a daily limit, full storage ([run store](/engine/store.md)).
3. The answer `{ runId, chatId, questionId, title, remaining }` goes back before any model is asked. The same function then works on the run ([engine](/engine/index.md)); another one can take over if it stops.
4. Each step asks a [model](/ai/run-model.md) or runs a tool ([web search](/ai/web-search.md), [place conditions](/ai/place-conditions.md)). A question about fresh facts is searched first ([auto search](/ai/auto-search.md)). What happens is saved as numbered events before anyone sees it.
5. The browser reads those events from `GET /api/runs/:id/events` and shows the text as it is written ([chat interface](/ui/chat-ui.md)). After a refresh or a lost connection it reads on from the log.
6. The last event is `end`. It carries the saved answer, a message of the synthetic user `luno-ai` with its `sources`, and the page puts it in place of the text it was showing.

A new chat first has a provisional title; a written one replaces it beside the reply ([chat titles](/ai/chat-title.md)), except in a private chat.

# When something fails

A run always ends with an `end` event. A reply that fails is saved as well, with a friendly sentence ([models in a run](/ai/run-model.md)) after whatever was written, so the conversation can go on. Sending the same message again with the same `clientKey` finds the first run instead of asking twice. Time limits: [limits and quotas](/operations/limits-and-quotas.md).
