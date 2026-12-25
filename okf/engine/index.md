# Engine

Makes a reply as a [run](/data/run.md): rows in the database that any server process can continue. Code in `src/lib/engine/`. [/api/runs](/api/runs.md) uses it.

* [Worker](worker.md) - Takes a run, writes the reply, and goes on where another worker stopped.
* [Reader](reader.md) - Follows a run for a page.
* [Run store](store.md) - The SQL statements that create, claim, write and end a run.
* [Crash simulator](simulator.md) - Runs all of this through thousands of random failures and checks six rules.
* [Transcript](transcript.md) - How a run's events become the text of the reply.
