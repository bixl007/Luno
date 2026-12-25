---
type: Prisma Model
title: Run, RunStep and RunEvent
description: "One reply being made, the model and tool calls it consists of, and the numbered log of what happened."
resource: ../../prisma/schema.prisma
tags: [data, prisma, runs]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:30:42Z }
---

Written by the [run store](/engine/store.md) for [/api/runs](/api/runs.md).

# Run

| Field | Type | Notes |
|-------|------|-------|
| `id` | String, primary key | UUID made by the server, no database default |
| `chatId`, `userId`, `questionId` | | Where the run belongs; `questionId` is the user's [message](/data/message.md). Several runs may answer one question |
| `clientKey` | String | UUID the browser makes for each send. Unique with `userId` |
| `status` | String | `queued` (default), `running`, `waiting`, `done`, `failed` or `stopped`; the database refuses anything else |
| `epoch` | Int, 0 | Goes up by one each time a worker takes the run |
| `leaseUntil` | Timestamptz? | The worker's claim ends here unless renewed. While `queued`, the time from which the run counts as abandoned. For a `waiting` run, the time by which the browser must answer. A `running` or `waiting` run always has one, or no worker could take it over |
| `takeovers` | Int, 0 | How many times a worker was replaced because its lease ran out |
| `seq` | Int, 0 | Number of the last event |
| `stopRequested` | Boolean, false | |
| `input` | Json | Model choice, mode, file ids and a copy of the preferences, which is removed when the run ends |
| `forkOf`, `forkStep` | String?, Int? | The run and step this one was restarted from. Plain values, not a foreign key: both runs are in the same chat and are deleted with it |
| `createdAt`, `endedAt` | Timestamptz | |

A chat has at most one run that is `queued`, `running` or `waiting` (unique index `Run_active_chatId_key`), and a run has at most one answer (`Message.runId` is unique).

# RunStep

Primary key `(runId, index)`. `kind` (`model` or `tool`), `name`, `input` (Json?), `output` (Json?), `epoch`, `startedAt`, `finishedAt`. A step with an `output` is finished.

# RunEvent

Primary key `(runId, seq)`. `epoch`, `type` (`step`, `text`, `reset`, `takeover` or `end`), `data` (Json), `createdAt`.

# LabRun

One row for each run of the [Crash Lab](/api/lab.md), none on the site. `runId` (primary key, deleted with the run), `question` (Int), `standIn` (Boolean: written without an AI), `crashMode` (`exit` or `halt`), `crashEpoch` (Int?, the worker that was told to crash), `crashedAt` (Timestamptz?, written by that worker as its last act) and `workers` (Json, from epoch to the name of the process).

# Writing SQL against these tables

* `engine_now()` is the clock: it returns `clock_timestamp()`, so it moves within a transaction, and a test can replace it. It is the default of `Run.createdAt`, `RunStep.startedAt` and `RunEvent.createdAt`.
* To find rows older than some time, read the clock in a subselect: `"createdAt" < (SELECT engine_now() - interval '7 days')`. Compared directly, a moving clock makes Postgres check every row instead of using the index.
* `Chat.createdAt`, `Chat.updatedAt` and `Message.createdAt` are timestamps without a time zone that hold UTC. Write and compare them with `engine_now() AT TIME ZONE 'UTC'`; without it the result depends on the connection's time zone. `Chat.updatedAt` has no database default, Prisma fills it in.
* Lock rows in one order: the user (`FOR KEY SHARE`), then the [chat](/data/chat.md) (`FOR UPDATE`), then the run. Deleting an account or a chat locks them in that order, and a statement that uses another can deadlock with it, in which case Postgres cancels one of the two. A statement that saves a question and its run needs all three; one that only finishes a run names nobody but the assistant and can start at the chat.
* Foreign keys are checked in the order they were created, and each check locks the row it finds. That is why the migration creates the `userId` keys of `Message` and `Run` before their `chatId` keys. A new table with both needs the same order.

# What schema.prisma does not show

Prisma 6 cannot describe functions, triggers, checks or partial indexes, and does not report them as differences. They are in the migration `20261225120000_add_runs`: `engine_now()`, `User_keep_assistant` (see [User](/data/user.md)), `Run_status_check`, `Run_lease_check`, `Run_active_chatId_key`, `Run_active_leaseUntil_idx` (active runs by lease), `RunEvent_text_createdAt_idx` (text events by age) and `Chat_private_updatedAt_idx` (private chats by age).
