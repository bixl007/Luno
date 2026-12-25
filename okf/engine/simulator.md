---
type: Tool
title: Crash simulator
description: "Runs the real engine through random failures that a seed decides, and checks six rules on what the database holds and what each page received."
resource: ../../sim
tags: [engine, runs, testing, recovery]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T15:35:39Z }
---

The code in `sim/` runs the [worker](/engine/worker.md), the [reader](/engine/reader.md) and the [run store](/engine/store.md) from `src/lib/engine/` as they are. Everything they are handed is simulated: the clock, the network, the model, the tools, the browser and the time of the database (PGlite).

# Running

| Command | Does |
|---------|------|
| `npm test` | 50 seeds, the rules on made-up evidence, and that the deliberate bugs still fit the code |
| `npm run sim -- --seeds 10000 --from 1 --jobs 3` | A large run over several processes; then the deliberate bugs; writes `src/data/sim-results.json` (`--out` for another file). CI does this for every pull request and keeps the file |
| `npm run sim:bugs` | Only the deliberate bugs |
| `npm run sim:real -- 4 60` | 4 rounds with real processes, with 60 seconds of failures in each; writes `src/data/sim-real-results.json`; needs `TEST_DATABASE_URL` |
| `npm run sim:replay -- 42` | One seed, with everything that happened in it |

# How a seed runs

`scheduler.ts` owns every wait. A sleep, a statement on its way to the database, its answer and a message to the browser are all items with a time; one item runs, everything that follows from it comes to rest, and the next one is picked. All chance comes from the seed, so **the same seed on the same commit gives the same run**, down to a hash of all that happened and of all rows at the end. The large run does one seed in 100 twice and compares.

In a seed one person asks a question or a few, perhaps from two tabs, perhaps presses Stop or deletes the chat, while things break (`faults.ts` lists every kind). After 8 to 60 simulated seconds the failures stop, every chat is opened again, and all runs have 15 simulated minutes to end. A send that is saved after that makes a run nobody watches, so its chat is opened once, as when a person opens it: the page then follows the chat's active run.

A process that dies hears nothing more. A frozen one stands still, often just past its lease, and then sends the write it was about to send. A lost connection can leave its statement running in the database, where it lands up to 20 seconds later. Queries, models, tools and `opening()` can also never answer, even when they are told to stop.

The rarest moment is aimed at: a frozen worker is often woken right after another one took its run and before that one wrote anything.

# The rules (`rules.ts`)

1. Every accepted run ends, exactly once.
2. Event numbers have no gaps or repeats, and the end is last.
3. One worker at a time: nothing is written by a worker after another one took over.
4. A finished step never runs again.
5. Every reader ends with the text of the saved message, and that is the text the model wrote.
6. A saved memory is saved once.

They do not trust the engine. They read the tables, what each page received, and what the model and the tools were asked. Who wrote what comes from triggers in the simulated database (`journal.ts`), which note the connection of every change. The text of a reply is put together by separate code and compared with `textOf`.

A run counts only if every kind of failure happened and every rule looked at something. Otherwise it fails, also without a violation.

# Deliberate bugs (`bugs.ts`)

Each is a small change to a temporary copy of the engine, for example a write that does not check the epoch. The simulator has to report the rule that the bug breaks within 1,000 seeds. When the engine's code changes so that a bug no longer fits, the test says so.

# Real processes (`sim/real/`)

PGlite cannot run two statements at the same moment, so a smaller test does it for real. Three server processes with the real Prisma client take the runs of eight chats at once on a real Postgres. The test kills them with `SIGKILL` and freezes them with `SIGSTOP` for longer than the lease, with the real lease of 8 seconds, while people send twice, press Stop, open second tabs and delete chats. The same rules look at the same evidence: every claim has a database connection of its own name, and every call to the model is written to a file at once, so that a killed process leaves its notes.

The seed picks what breaks, but real processes do not run the same way twice, so a round cannot be replayed. The model and the tools do not fail here, and the reader runs in the test's own process. `tests/db/crash.test.ts` runs one round in CI. `src/data/sim-real-results.json` is the file of a run of 4 rounds, committed unchanged.

# The result file

Written by the run itself, never by hand. `src/data/sim-results.json` is the file of a CI run, committed unchanged; the [Crash Lab](/api/lab.md) shows it. `Results` in `results.ts` is the format:

| Field | Meaning |
|-------|---------|
| `kind` | `simulated` or `real processes` |
| `date`, `commit`, `dirty` | When, on which commit, and whether files were changed |
| `seeds`, `from` | How many seeds, and the first one |
| `runs`, `endings` | Replies that were started, and how those that were not deleted ended (`done`, `failed`, `stopped`) |
| `statements`, `seconds` | Statements sent to the database (with real processes: changes to rows of runs), and real time |
| `takeovers`, `resets` | How often a dead worker was replaced, and how often a half-written step was written anew |
| `faults` | How often each kind of failure happened, by its name |
| `violations` | How often a rule was broken |
| `rules` | For each rule: `rule`, `checked` (comparisons made), `violations` |
| `replayed`, `different` | Seeds that were run twice, and those that went differently |
| `bugs` | For each deliberate bug: `bug`, `rule`, `found`, `seeds` (how many it took) |
| `examples` | The first 20 violations: `seed`, `rule`, `what` |
| `problems` | Why the run proves nothing; empty when it counts |
| `notes` | What the run cannot show |

# What it found

* **A deleted chat came back** (seeds 2093 and 3279 of the first 10,000). The connection was lost while the first message of a chat was saved, the statement went on in the database, the repeated send succeeded, and the person deleted the chat. Then the first statement landed. The key that marks a repeated send had been deleted with the chat, so it made the chat, the question and the run a second time. Keys are now [kept on their own](/data/send-key.md) for a day. This is a kind of failure of its own since then, and the engine without that fix is one of the deliberate bugs.

* **A worker stopped by itself** (seed 1016). When a model asked for code for the page and then for another tool, the later step was stored first and the gap before it threw an error. The run was taken over again and again and could end as failed. The rules had accepted that as "taken over too often"; they are stricter now, see below. The [worker](/engine/worker.md) looks steps up by their index since then, and the old way is a deliberate bug.

# What the rules ask for besides

* A worker may throw an error only when the statement of its claim was disturbed by a failure that was made, and only if it did nothing after it.
* Every takeover needs a reason that was made: the worker before was killed, frozen, disturbed in its claim, or cut off from the database. One refused call or one lost answer is no reason, because the worker has to try again.

# What it cannot show

* PGlite has one connection. Statements are interleaved in many orders but never run at the same moment.
* The API routes and the page are not part of it. The browser here is a model of them.
* A worker that was replaced can still finish the tool call it is in the middle of. Its result is thrown away; tools that only read allow that.
