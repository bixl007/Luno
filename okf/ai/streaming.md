---
type: Capability
title: Response streaming
description: "How text gets from a model to the screen while it is being written: model stream, saved events, Server-Sent Events."
resource: ../../src/lib/http/runFollower.ts
tags: [streaming, sse, runs, ui]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T13:14:13Z }
---

1. **Model to server.** `streamCall` in `src/lib/ai/gemini.ts` calls `streamGenerateContent?alt=sse`; `streamCompat` in `compat.ts` does the same for the OpenAI-compatible providers. Both read server-sent events that may be split across network chunks with `readEvents`, pass each piece of text on as it arrives, and keep the model's parts untouched for echoing ([models in a run](/ai/run-model.md)).
2. **Server to log.** The worker saves the text in small groups as events of the [run](/data/run.md) ([run store](/engine/store.md)). Nothing is shown that is not saved.
3. **Log to browser.** [`GET /api/runs/:id/events`](/api/runs.md) sends the events as Server-Sent Events, and `RunFollower` puts them together with [`textOf`](/engine/transcript.md), reconnecting when needed ([chat interface](/ui/chat-ui.md#following-a-reply)).

The reply does not depend on the connection: if the browser leaves, the worker goes on and the answer is saved.
