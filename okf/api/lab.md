---
type: API Endpoint
title: Crash Lab
description: The public page /lab and its routes, where a visitor crashes the server in the middle of an answer and another worker finishes it.
resource: ../../src/lib/lab/worker.ts
tags: [api, lab, runs, crash, ui]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:18:49Z }
---

The Lab runs the [engine](/engine/index.md) and its reader unchanged, with four fixed questions. It exists only on a server with `LAB_ENABLED=1`, which is a deployment of its own ([running it](/operations/crash-lab.md)); everywhere else the page and its routes answer `404`. `src/lib/lab/` holds the logic, `src/components/lab/` the page.

# Routes

| Route | Does |
|-------|------|
| `POST /api/lab/runs` with `{ question }` (0 to 3) | Starts an answer: `201 { run }`. A visitor whose answer is still being written gets that one (`200`). When the day's runs are used up: `429 { error, recording }`, where `recording` may be null |
| `GET /api/lab/runs/:id/events` | The log as Server-Sent Events, resumed with `Last-Event-ID` or `?after=`, as in [/api/runs](/api/runs.md). Each event also has `epoch`, `at` and `worker`. If the run has no worker, this request starts one |
| `POST /api/lab/runs/:id/crash` | Tells the worker that has the run to crash and waits, 4 seconds at most, until it has: `200 { crashedAt }`. `409` when nobody is writing. The server that is asked may be the one that ends, so the page asks again; asking again is safe |
| `GET /api/lab/recording` | `200 { recording }`: the newest recording, or null. Not counted. A recording may be kept for 10 seconds by the browser and a minute by the host, its absence is not |

# Visitors

A visitor is a random id in the cookie `lab_visitor`, signed with `LAB_SECRET` (HMAC-SHA256) and given with the first run. It is `HttpOnly`, `SameSite=Strict` and lasts a day. A server without a secret of at least 32 characters, or without a valid `LAB_CRASH`, ends itself as it starts (`src/instrumentation.ts`). A visitor finds and crashes only runs of their own. In the database they are a [User](/data/user.md) `lab-<id>`.

All visitors together have `LAB_DAILY_RUNS` runs a UTC day, counted in [Usage](/data/usage.md) under the key `lab`. After that the page replays a real earlier run from its log, at its own speed and labelled "Recorded": the newest one that crashed in the middle of its text and was continued, of the same question if there is one. The page says why it shows a recording. "Watch a recording" shows the newest one at any time, for example when the AI does not answer.

# The crash

`LabRun` ([data](/data/run.md)) holds the flag. The button writes the current epoch into `crashEpoch`. A worker of the Lab gets the database through a small wrapper (`crashable` in `worker.ts`) that looks at the flag before each write. The worker whose epoch is named writes `crashedAt` instead, and then:

* `LAB_CRASH=exit`: calls `process.exit(1)`. Every other answer that process was writing stops too, and so do the streams it was serving.
* `LAB_CRASH=halt`: never writes or renews again. The process goes on, and may be the one that takes over.

Nothing is handed over. The claim runs out 8 seconds after the last write, and the next request that reads the run takes it over. That is the visitor's own page, which connects again when its stream breaks. No second server has to be running: a host that starts one for the next request is enough. A run is crashed once. The engine itself knows nothing of the Lab, and a run without a `LabRun` row cannot be crashed.

# What the page says

* **Seconds:** from `crashedAt` to the first `text` event of a later epoch. Both are times of the database. The friendly line of an answer that failed does not count. Until then a stopwatch runs in the browser. After a crash in the last moment there may be no text left to write, and the page says that.
* **Identical:** the browser puts the text together from the log (`textOf`) and compares it with the saved message in the `end` event.
* **Stand-in text:** without an AI key the answers are texts written in advance (`questions.ts`), and the page says so at each one. The crash, the log and the recovery are the same.
* **Reading speed:** text is passed on at 60 characters a second (`paced`), so that there is time to press the button. The first 200 characters of a continuation are not slowed down, because the engine holds them back to join them, and the measured recovery would include the delay.
* **Halt mode:** the page speaks of a stop, never of a crash of the server.
* **Processes** have a random name, made when they start.

* **Simulator results:** shown only when the file `src/data/sim-results.json` is there, is complete (`src/lib/lab/results.ts` lists the fields it needs) and has an empty `problems` list: a run with problems proves nothing, even without a broken rule. Planted `bugs` are shown when the file has them. Every number comes from it, with its date and commit.

# Limits

* Rows of old visitors are not deleted. A run is roughly a hundred small rows.
* The crash waits for the worker's next write: about 0.2 seconds while text is coming, 2 at most.
