---
type: Convention
title: Transcript
description: "The one definition of a reply's text, from the events of its run."
resource: ../../src/lib/engine/transcript.ts
tags: [engine, runs, events]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T12:30:00Z }
---

`textOf(events)` turns the [events of a run](/data/run.md), in order, into text:

1. `text` pieces are joined as they are, separately for each step.
2. A `reset` drops what its step has written so far.
3. Steps that have text are joined with a blank line, by step number. Other events add nothing.

It is a pure function without server imports, for the server, the browser and the tests alike. The saved [message](/data/message.md) must be exactly `textOf` of all events of its run.
