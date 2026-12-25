---
type: Prisma Model
title: Run, RunStep and RunEvent
description: "One reply being made, the model and tool calls it consists of, and the numbered log of what happened."
resource: ../../prisma/schema.prisma
tags: [data, prisma, runs]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T12:30:00Z }
---

Written by the [run store](/engine/store.md); no route uses it yet.

# Run

| Field | Type | Notes |
|-------|------|-------|
| `id` | String, primary key | UUID made by the server, no database default |
| `chatId`, `userId`, `questionId` | | Where the run belongs; `questionId` is the user's [message](/data/message.md). Several runs may answer one question |
| `clientKey` | String | UUID the browser makes for each send. Unique with `userId` |
| `status` | String | `queued` (default), `running`, `waiting`, `done`, `failed` or `stopped`; the database refuses anything else |
| `epoch` | Int, 0 | Goes up by one each time a worker takes the run |
| `leaseUntil` | Timestamptz? | The worker's claim ends here unless renewed. While `queued`, the time from which the run counts as abandoned |
| `takeovers` | Int, 0 | How many times a worker was replaced because its lease ran out |
| `seq` | Int, 0 | Number of the last event |
| `stopRequested` | Boolean, false | |
| `input` | Json | Model choice, mode, file ids and a copy of the preferences |
| `forkOf`, `forkStep` | String?, Int? | The run and step this one was restarted from. Plain values, not a foreign key: both runs are in the same chat and are deleted with it |
| `createdAt`, `endedAt` | Timestamptz | |

A chat has at most one run that is `queued`, `running` or `waiting` (unique index `Run_active_chatId_key`), and a run has at most one answer (`Message.runId` is unique).

# RunStep

Primary key `(runId, index)`. `kind` (`model` or `tool`), `name`, `input` (Json?), `output` (Json?), `epoch`, `startedAt`, `finishedAt`. A step with an `output` is finished.

# RunEvent

Primary key `(runId, seq)`. `epoch`, `type` (`step`, `text`, `reset`, `takeover` or `end`), `data` (Json), `createdAt`.

# Writing SQL against these tables

* `engine_now()` is the clock: it returns `clock_timestamp()`, so it moves within a transaction, and a test can replace it. It is the default of `Run.createdAt`, `RunStep.startedAt` and `RunEvent.createdAt`.
* To find rows older than some time, read the clock in a subselect: `"createdAt" < (SELECT engine_now() - interval '7 days')`. Compared directly, a moving clock makes Postgres check every row instead of using the index.
* `Chat.createdAt`, `Chat.updatedAt` and `Message.createdAt` are timestamps without a time zone that hold UTC. Write and compare them with `engine_now() AT TIME ZONE 'UTC'`; without it the result depends on the connection's time zone. `Chat.updatedAt` has no database default, Prisma fills it in.
* A statement that changes a run and also its chat or messages must lock the [chat](/data/chat.md) row first (`SELECT ... FOR UPDATE`), because deleting a chat locks the chat and then its runs. In the other order the two can deadlock and Postgres cancels one of them.

# What schema.prisma does not show

Prisma 6 cannot describe the function, the check on `status` or partial indexes, and does not report them as differences. They are in the migration `20261225120000_add_runs`: `Run_status_check`, `Run_active_chatId_key`, `Run_active_leaseUntil_idx` (active runs by lease), `RunEvent_text_createdAt_idx` (text events by age) and `Chat_private_updatedAt_idx` (private chats by age).
