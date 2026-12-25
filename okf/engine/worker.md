---
type: Module
title: Worker
description: "How a server process takes a run, writes the reply step by step, and leaves it so that another one can go on."
resource: ../../src/lib/engine/execute.ts
tags: [engine, runs, streaming, recovery]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T15:14:36Z }
---

`execute(runId, deps, { startedAt })` takes the run, if it needs a worker, and works until the run has ended, is handed over or is lost. The database, the clock, the model and the tools come in through `deps` (`EngineDeps` in `types.ts`).

# What to do next

It is read only from the saved steps, so it does not matter which worker did the earlier ones:

1. The last finished model step asked for no tools: the reply is complete, save it as `done`.
2. Stop was pressed: end as `stopped` with the text that was saved.
3. 270 seconds have passed since the function started (`startedAt`): save the text and hand the run over. A function with no time left does not take a run.
4. More than 5 takeovers or 20 claims: end as `failed`.
5. Calls of the last model step, or of `opening()`, that have no result: run them together, saving each as it finishes. `opening()` is only asked while no step was begun; after that its calls are the ones in the saved steps, because asking again could give another answer. An unknown tool or one that fails gives the model a failed result.
6. Otherwise the next model step. Tools are allowed while fewer than `maxToolRounds()` finished model steps asked for some; `opening()` does not count.

A tool step's place follows from the model step that asked for it: the first call is the step after it, and so on. Code for the page is started after the other tools of its turn, so the saved steps can have a gap for a while: a step is always looked up by its `index`, never by its position.

# A model step

* Text is passed on as it comes, without null characters and with emoji that were cut in two joined again. Blanks alone are not an answer.
* A try fails when the model rejects, writes nothing, or gives no sign of life for 60 seconds. After 2 more tries, the first after 1 second and the second after 2, the run ends as `failed`: the text stays, and the line from `describeFailure` follows as a paragraph of its own. An error with the code `ERR_BLOCKED` ends it at once.
* The next try, in this worker or another, gets the text written so far and continues it (`continuation.ts`). Its first 200 characters are held back. A repetition of the end of the saved text is cut, if it has at least 20 characters and three different words. If the model began again from the start, or wrote nothing, a `reset` event drops the step's text and it is written again. Text that is too short to be recognised that way is always written again.
* The last text and the finished mark are saved in one statement, so a complete answer never looks half-written.

The answer's sources come from `finish(run, steps, text)` in `deps`. Without it they are those of all tool steps, once for each address, six at most.

# Saving (`writer.ts`)

One write at a time. Text is collected for about 200 ms, and the lease is renewed every 2 seconds. Each database call has 5 seconds to answer.

When a call fails, gives no answer or writes nothing, the worker reads the run:

| The run | The worker |
|---------|------------|
| has another `epoch`, has ended, or is gone | stops at once and writes nothing more |
| has a `seq` that moved by the size of the write | goes on: the write was saved |
| has not moved | sends the same write again |

It never sends another write in its place, because the first one may still be running in the database. After 20 seconds without the database it gives up; the run is taken over when its lease ends.

# Rules for callers

* It rejects when the run could not be claimed because the database failed, and when `describeFailure` throws. Log it with `errorSummary`.
* Nothing the worker waits for can hold a run. `opening()` has 5 seconds. The model and the tools have to show life within 60 seconds. When their signal is aborted they have 1 second to settle; then the worker goes on without them and ignores what they still write.
* `clock.sleep` has to resolve early when its signal is aborted.
* After `requestStop` returned `claimable`, call `execute` to end the run.
* A tool with the effect `own-data` returns the fact to keep as `memory`. It is saved in the same statement as the step, so exactly once. From other tools, and in private chats, it is ignored.
* A tool with the effect `browser` is run by the page. The step is saved with the state `waiting` and `input.code`, the run becomes `waiting` for 2 minutes and the worker leaves. `finishWaiting` saves the result once, for the owner only, and queues the run. Without a result the next worker saves that the code could not be run. Several such calls run one after the other.
* `log`, if it is given, gets the errors the reply goes on after: a failed opening, tool, model call or write (once for each write). They can hold private text, so log only what `errorSummary` says. The engine logs nothing by itself.

# Tests

`tests/unit/engine/crash.test.ts` runs one reply with two tool rounds and breaks its worker at every database call: refused, answered but lost, slow, landing late, the worker dying before or after it, and the worker freezing. Every time there must be one whole answer that matches the log. `tests/db/engine.test.ts` runs workers against each other on a real Postgres. Killed processes are not covered here.
