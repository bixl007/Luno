---
type: Module
title: Run store
description: "Each change to a run as one SQL statement: creating, claiming, writing, ending, handing over, stopping and reading."
resource: ../../src/lib/engine/store.ts
tags: [engine, runs, sql, concurrency]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:48:04Z }
---

The functions take a `Db` (`query(sql, params)`), so the same code runs on Prisma and on PGlite. Every parameter is cast in the SQL, because the two type them differently. Time is always `engine_now()`.

| Function | Does | Result |
|----------|------|--------|
| `createRun(db, send)` | Saves a question and its run | see below |
| `claim(db, runId)` | Gives the run to a new worker for 8 seconds: `epoch` + 1, and `takeovers` + 1 if a worker was replaced | the run, or null if it is held, ended or gone |
| `append(db, at, events)` | Adds events; with none it only renews the lease | `{ seq, stopRequested }` or null |
| `startStep`, `finishStep` | The same, together with starting a step or saving its result | the same |
| `finishRun(db, at, end)` | Last events, the answer, the `end` event and the [chat](/data/chat.md)'s new leaf, time and [context](/data/chat-context.md) | `{ seq, message }` or null |
| `startWaiting`, `finishWaiting(db, { runId, userId, index, output })` | Leaves a step to the page for 2 minutes; saves what it sent back | as `startStep`; true once |
| `release(db, at)` | Hands the run over (`queued`) | whether this worker still had it |
| `requestStop(db, runId, userId)` | Notes the stop for the owner | `{ claimable }`, or null if it is not theirs |
| `loadRun`, `loadSteps`, `readEvents(db, runId, after)` | Read | `readEvents` adds the status and `claimable` |
| `findAbandoned(db)` | The run that has gone longest without a worker | its id or null |

# Rules for writing

* `at` is `{ runId, epoch, seq }`: the worker's claim and the last event it knows of. A write happens only if both still match and the run is `running`. So an old worker writes nothing, and sending the same batch twice saves it once.
* **Null means nothing was written.** The worker then reads the run: another epoch, an ended or a missing run means stop; a `seq` that moved by the size of the batch means the first try was saved; an unmoved `seq` means send the same batch again. It must be the same batch, because the first try may still be running in the database. `startStep` and `finishStep` need at least one event, because the number is what shows that they were saved.
* Only `finishRun` writes an `end` event, so it is always the last one.
* A worker whose lease ran out may go on until another one claims the run.
* A step with an output is neither started nor finished again. Only the claim that started a step can finish it.
* `claimable` is the condition `claim` uses: `queued`, a lease that ran out, or `waiting` with a stop. When `requestStop` returns it as true, no worker will see the stop, so the caller has to execute the run to end it.
* Text and JSON are cleaned of null characters and lone surrogates, which Postgres refuses. `finishRun` cleans `content` the same way, so events must not split a surrogate pair.
* Statements lock rows in the order person, chat, run, the order deletes use. A run whose chat or account was deleted returns null and nothing is recreated. A delete that removes the messages first and then the chat, as earlier versions did, can still meet a write in the opposite order; Postgres then cancels one of the two. `createRun` tries again by itself. The other writes throw, like any failed query, and the worker reads the run and sends the write again.

# createRun

A send can also answer an existing question again (`questionId`), put a question after an earlier message (`parentId`, null for another first question), use stored files again (`fileIds`) and go on after copied steps of another run (`steps`, `forkOf`, `forkStep`). The statement checks that the question, the message and the run are in the person's chat (`notFound` otherwise) and leaves out files that are not. The text and marks of copied steps are written to the new run's log with epoch 0.

`{ kind: "created" | "existing", run, chat, remaining }`, or a refusal that changes nothing: `noUser`, `notFound`, `busy` (with the active `runId`), `limit` (with `which`), `storage`.

* It never makes a row for the person: `noUser` leaves that to the caller. It does make the shared `luno-ai` row, without a username, which a person might already have.
* The same `clientKey` finds the same run, before any other check. A repeat is not counted. If the run was deleted with its chat, the [key](/data/send-key.md) is still known and the result is `notFound`.
* `notFound`: the chat is missing, someone else's, or private and 24 hours past its last message.
* The question follows the chat's leaf or, in a chat that has none, its last message.
* `isPrivate` in the run's input comes from the chat; `preferences` is a copy of the person's row.
* A research answer counts as a reply too. It has a limit per person and one for everyone, see [usage](/data/usage.md).

The refusals are decided from what the statement saw when it started. To keep that true, an accepted send also updates the person's row, on the condition that it is still the version that was seen (`xmin`). Of several sends by one person at the same moment one is saved; the others save nothing and are tried again, now seeing the first. The unique indexes on runs stand behind this. The allowance shared by everyone is checked again while it is raised, and a statement that would pass it fails as a whole.

A failed statement is tried up to 3 times. If it was saved although the answer was lost, the next try returns it as `existing`.
