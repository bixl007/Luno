# Engine

Makes a reply as a [run](/data/run.md): rows in the database that any server process can continue. Code in `src/lib/engine/`. [/api/runs](/api/runs.md) uses it.

* [Run store](store.md) - The SQL statements that create, claim, write and end a run.
* [Transcript](transcript.md) - How a run's events become the text of the reply.
