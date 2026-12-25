---
type: Convention
title: Chat context string
description: "The copy of the conversation in Chat.context, kept for the previous version of the app."
resource: ../../src/lib/engine/store.ts
tags: [data, context, gemini]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T13:14:13Z }
---

`Chat.context` ([Chat](/data/chat.md)) is one growing text field. When a run ends, `finishRun` ([run store](/engine/store.md)) appends:

```
User: <user message>
AI: <assistant reply>
```

This version never reads it: the model gets its history from the [message](/data/message.md) rows ([models in a run](/ai/run-model.md)). It is still written so that going back to the version before runs loses nothing. Sources are stored apart from the text ([Message.sources](/data/message.md)), so there is nothing to take out.
