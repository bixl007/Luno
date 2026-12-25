---
type: Module
title: Reader
description: "How saved events reach a page that follows a run, and how that page keeps the run going."
resource: ../../src/lib/engine/reader.ts
tags: [engine, runs, events]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:04:17Z }
---

`followRun(runId, after, { db, clock }, { signal, onClaimable })` yields the [events](/data/run.md) after number `after` as they are saved, and ends after `end`. It looks every 250 ms, and once a second while the run is `waiting`.

* It also ends when the run was deleted or `signal` is aborted. It throws when the database fails or gives no answer for 5 seconds; the caller starts again after the last number it has.
* `onClaimable` is called each time the run is seen without a [worker](worker.md): `queued`, or its lease ran out. It should start `execute` and not wait for it. An open page is therefore enough to recover a run.
* It does not check who is asking; the route has to.
