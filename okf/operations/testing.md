---
type: Reference
title: Testing
description: The test layers, what each one proves, how to run them, the shared helpers, the CI checks and the opt-in live tests.
resource: ../../tests
tags: [testing, quality, ci]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:31:11Z }
---

Tests use Node's built-in runner (`node:test`) through `tsx`, so TypeScript and the `@/` alias work without a build step. There is no Jest or Vitest.

# Layers

| Folder | Proves | Uses |
|--------|--------|------|
| `tests/unit/ai/` | One module at a time: [models in a run](/ai/run-model.md), [failover](/ai/failover.md), prompt building, [titles](/ai/chat-title.md), [auto search](/ai/auto-search.md), [web search](/ai/web-search.md), the Gemini transport | stubbed `axios.post` |
| `tests/unit/db/` | The migrations: constraints, what each delete removes, indexes, and an upgrade of a database that has rows | PGlite, a Postgres that runs inside the test process |
| `tests/unit/engine/` | The [run store](/engine/store.md), the [worker](/engine/worker.md), the [reader](/engine/reader.md) and the [transcript](/engine/transcript.md), and a reply broken at every database call | PGlite, a clock the test sets, a scripted model |
| `tests/unit/sim/` | The [crash simulator](/engine/simulator.md): its rules on made-up evidence, and 50 seeds of the real engine | PGlite, a simulated clock, network, model and browser |
| `tests/unit/lab/` | The [Crash Lab](/api/lab.md): both kinds of crash through the real engine with a clock the test sets, visitor cookies, what the page says | PGlite |
| `tests/unit/lib/`, `tests/unit/chat/` | Shared helpers, and pieces of the chat UI | jsdom where a component is rendered |
| `tests/unit/http/` | `RunFollower`: reading a reply across lost connections, resets and expired sign-ins | a fake `EventSource` and mocked timers |
| `tests/api/` | Each route handler: auth, validation, status codes, streaming, what gets stored | fake DB, fake Clerk, stubbed Gemini |
| `tests/integration/` | A whole user journey across routes: sign up by webhook, create a chat, follow up, delete; user isolation; search and citations; outage recovery. `runs.test.ts` does it for [runs](/api/runs.md) with the real engine: leaving and resuming, Stop, takeover, private replies | the same fakes, state carried between steps |
| `tests/db/` | The migrations apply to an empty database and `prisma migrate diff` finds no difference from `prisma/schema.prisma`. It does not see partial indexes, functions or CHECK constraints, so those are tested in `tests/unit/db/`. Also what needs several connections or the real Prisma client: simultaneous sends, a process killed with `SIGKILL` in the middle of an answer that another process finishes, saving during a deletion, run store statements that wait for each other, dates, file bytes, account deletion, the `db` adapter compared with PGlite, what the `luno_app` role may do, a Lab crash that really ends one process and is finished by another, and an upgrade of a database that has rows. `crash.test.ts` [kills and freezes](/engine/simulator.md) server processes | a real Postgres on this machine |
| `tests/browser/` | The [Python sandbox](/ui/python-sandbox.md) keeps hostile code in: cookies, storage, network, page, faked results, endless loops, large output | a production build, Chrome on this machine, Pyodide from jsDelivr |
| `tests/live/` | The real Gemini API: chat streaming, title generation, grounded search | your `BOT_API` key and free-tier quota |

# Running

| Command | Runs |
|---------|------|
| `npm test` | unit, api and integration (offline, under a minute; the simulator takes most of it) |
| `npm run test:db` | the database tests, one file at a time; needs `TEST_DATABASE_URL` on `localhost` or `127.0.0.1` and a user that may create databases |
| `npm run sim` | the [crash simulator](/engine/simulator.md) over many seeds, for example `-- --seeds 10000 --jobs 3` |
| `npm run test:browser` | the browser tests, after `npm run build:check`; about a minute. `CHROME_PATH` names another Chrome. Chrome can reach only this machine and jsDelivr. Not run by CI |
| `npm run test:live` | the live tests; they skip themselves without `BOT_API` and read `.env` if present |
| `npm run check` | lint, typecheck, `npm test` and `npm run okf:check` |

`npm test` needs Node's module mocking (`--experimental-test-module-mocks`), which is why the repo targets a recent Node ([development](/operations/development.md)).

# Continuous integration

`.github/workflows/check.yml` runs on every pull request and on pushes to `main` and `luno-next`, as four parallel jobs: `simulator` (10,000 seeds of the [crash simulator](/engine/simulator.md); its result file is kept as an artifact), `check` (`npm run check`), `build` (`npm run build:check`, with made-up Clerk values) and `database` (`npm run test:db` against Postgres 17, then the tests of `challenge/start`, which has its own dependencies). It uses no secrets and can only read the repository. A new push to a pull request cancels its older run.

# Helpers (`tests/helpers/`)

* `gemini.ts`: `stubGemini({ replies, title })` replaces `axios.post`, tells chat, search and title calls apart by URL, and records them. Also `stream(...)`, `failure(status)` and `searchCall(query)` for building replies, and `openEndedServer(...)`, a real local server for showing that cancelling closes a connection.
* `db.ts`: `createFakeDb()`, an in-memory Prisma stand-in covering only the calls the routes make (deletes cascade as in the database), with a clock that always moves forward so ordering is testable. SQL that only reads runs on PGlite, on a copy of its rows.
* `pglite.ts`: `createTestDb()`, PGlite with every migration applied, giving `query()`, `exec()`, `reset()` and `close()`. It has a single connection, so it cannot show two connections waiting for each other.
* `world.ts`: `createWorld()` gives the engine and PGlite one clock that jumps to the next sleeper when nothing else goes on; `faulty()` breaks one worker's database at a chosen call; `scripted()` and `slowTool()` are a model and a tool.
* `engine.ts`: `send()` and `accepted()` make sends and runs, `everything()` reads all rows, to show that a refused write changed nothing.
* `testDatabase.ts`: `localDatabaseUrl()` refuses any `TEST_DATABASE_URL` that is not on this machine; `withMigratedDatabase(run)` creates a uniquely named database, applies the migrations, passes its URL to `run` and drops it.
* `runs.ts`: adds chats, messages and files to a `createTestDb()` database, and builds a run to ask a model with.
* `runWorker.ts`: a server process of its own for the test that kills one; its model is a server of the test.
* `labServer.mts`: a server process of its own for the Lab's crash test.
* `runsApi.ts`: `mockRunServer()` puts a PGlite database behind the routes, holds back what they leave for `after()` until `background()` runs it, and `parseSse()` reads an event stream.
* `routes.ts`: `mockServerDeps()` fakes Clerk and Prisma (call it before importing a route) and sets the webhook secret, plus `request()` and `signedWebhook()`.

# Writing tests here

* Tests in `npm test` never touch the network, a real database or real Clerk. A test that needs a real Postgres belongs in `tests/db/`; one that calls Gemini belongs in `tests/live/`.
* Route tests load the route with a dynamic `import()` inside `before()`, after `mockServerDeps()`, because module mocks only affect modules loaded afterwards. Each test file runs in its own process, so mocks do not leak between files.
* `tests/setup.ts` runs before every file: it silences the app's log lines (`TEST_VERBOSE=1` shows them) and sets `GEMINI_HEDGE_MS` to 40 ms so hedging tests are fast. Health memory is reset by `stubGemini()`, so tests do not affect each other.
* New logic with a branch, a parser, a security check or a data write needs a test that fails when it breaks. Prove it by breaking the code once and watching the test fail.
* Live tests spend the free tier's ~20 requests a day per model. Run them rarely and never in a loop.
* Live tests may only assert things true of any correct answer (a title is short, search returns sources), never exact wording.

# What the tests do not cover

`tests/unit/chat/chat.test.ts` runs the chat screen in jsdom, which has no layout: how it looks, scrolling and phone sizes are checked by hand. The live tests are not run automatically.
