# Luno

Luno is an AI chat app that finishes its answers even when the server writing them crashes.

**The problem.** An AI answer takes a while to write. If the server process dies in the middle, the half-written answer normally dies with it, and asking again starts from zero. In Luno another server process picks the answer up at the last saved piece and writes the rest, without a workflow library or a queue service: only Next.js and Postgres.

**The proof.** The Crash Lab is a page (`/lab`) with a button that ends the server process in the middle of an answer. You watch another process finish it, beside the log in the database. It has no public address yet, so run it on your laptop. With Node 26 and a local Postgres:

```bash
git clone https://github.com/bixl007/Luno.git && cd Luno && npm install
createdb luno_lab
LAB_DATABASE_URL="postgresql://USER:PASSWORD@localhost:5432/luno_lab" npm run lab
```

Then open http://localhost:4000/lab. No account and no AI key are needed: without a key the page shows prepared text and says so. The crash and the recovery are real.

| Measured on a laptop, with stand-in text instead of an AI | Result |
|---|---|
| Crash Lab: 43 crashes (33 real process exits, 10 workers that just stop) | 43 recoveries, 8.0 to 8.3 seconds from the crash to the next text |
| Two servers, one killed in the middle of an answer | next text after 8.6 seconds |
| The same with eight people at once | all eight answers whole |
| 172 runs with real worker processes killed, frozen or cut off | nothing lost or repeated |
| Crash simulator, run on GitHub's servers: 10,000 random scenarios with 5,684 takeovers | no rule broken, after two bugs it found were fixed |
| The simulator's rules on 340 runs with real processes, 19 killed and 19 frozen | no rule broken |

What these numbers do not show is under [Honest limits](#honest-limits).

## How a crash is survived

```
 Browser                Server processes                Postgres

 question ----------->  A  saves the question  ------>  run: who has the claim
                        A  writes the answer   ------>  log: 1, 2, 3 ...
 text 1, 2, 3 <-------  sends what is saved    <------  log
                        A  crashes                      claim runs out (8 s)
 page reconnects ---->  B  takes the claim     ------>  run: epoch + 1
                        B  writes the rest     ------>  log: 4, 5, 6 ... end
 text 4, 5, 6 <-------  sends what is saved    <------  log
```

1. Every piece of an answer is saved in a numbered log in Postgres before the browser gets it.
2. The process that writes the answer holds a claim on it for 8 seconds and keeps renewing it.
3. A crashed process cannot renew, so its claim runs out by itself.
4. The page reconnects, and the process that serves it takes the claim, reads the log and asks the model to go on from the last saved character.
5. Each takeover raises a number called the epoch, and the database refuses writes with an old one, so a process that was only frozen cannot write into the answer when it wakes up.

The code is in `src/lib/engine/`: `store.ts` holds the SQL, one statement for each change, `execute.ts` the worker and `reader.ts` what the page follows. The explanation starts at [okf/engine/index.md](okf/engine/index.md).

### Check it yourself

* **One command:** the Crash Lab above. Its code is in `src/lib/lab/`.
* **Tests that kill real processes:** [killed-process.test.ts](tests/db/killed-process.test.ts) and [lab-crash.test.ts](tests/db/lab-crash.test.ts). Run them with `TEST_DATABASE_URL="postgresql://USER:PASSWORD@localhost:5432/postgres" npm run test:db`. The user must be allowed to create databases; each test makes its own and drops it.
* **Every single step:** [crash.test.ts](tests/unit/engine/crash.test.ts) breaks the worker at each of its database calls. It is part of `npm test` and needs no database.
* **A crash simulator** runs the real engine through random failures: processes that die or freeze, answers that get lost, writes that land late. A seed decides everything, so a failure can be replayed. It found two real bugs: a deleted chat could come back when a late write landed, and a reply could fail when the AI asked for Python and another tool in the same turn. Both are fixed. After that a complete run broke none of its six rules, and the simulator noticed all 13 bugs that we planted to test it. The results are the files that the runs wrote: [sim-results.json](src/data/sim-results.json) and, with real processes, [sim-real-results.json](src/data/sim-real-results.json). In the simulator statements never run at the same moment; only the smaller run with real processes tests that.

## Could an AI tool build this in three prompts?

For the failures we tried, yes. We gave a small ordinary chatbot and three prompts to an AI coding agent and put its result, the ordinary chatbot and Luno through the same crashes, lost connections, refreshes, frozen servers and doubled messages, 10 replies each. **The three-prompt version did as well as Luno:** neither lost, repeated or left unfinished a reply. Its median pause after a crash was a little shorter (7.4 and 7.7 seconds against 9.1 and 8.1). The ordinary chatbot lost all 20 replies whose server was killed.

One difference we read in the code and did not measure: after a crash the three-prompt version writes the reply again from the start, and Luno goes on from the saved text. All results, and what the comparison cannot show, are in [challenge/](challenge/README.md).

## Honest limits

* **Not tested:** this version on Vercel or Neon, with real AI models, or with real users. All numbers above come from a laptop, or from GitHub's servers for the simulator, with stand-in text. Some of the runs used earlier builds of the same engine and were not repeated after the last changes.
* **A crash is noticeable.** The answer pauses for about 8 seconds, because the claim has to run out first.
* **The model may stumble.** Saved text is never lost or saved twice, but an AI that is asked to go on in the middle of a sentence can repeat a phrase. If it starts again from the beginning, that part is written anew.
* **Somebody has to come back.** An abandoned answer goes on when its chat is open or when anyone sends the next message. There is no background scheduler.
* **It gives up in the end.** After more than 5 takeovers a reply ends with an error message. The text so far is kept.
* **Postgres is the one thing that must survive.** While it is down, no answer can be written.
* **Free AI models** are weaker than paid ones and have small daily limits.
* **Not for secrets.** Luno is not end-to-end encrypted: the server and the AI services read messages to answer them. The privacy page (`/privacy`) says what goes where.

## What is in the app

* Chats with saved history, search, pin and rename, and a Stop button that keeps what was written
* Replies that go on after a refresh or a lost connection as well
* Web search with search words the AI writes itself, and reading of pages whose address you paste
* Images, PDFs and text files as attachments
* Gemini, and optional Groq and OpenRouter models, with a switch to another free model when one is overloaded
* Private chats: answered by Groq only, without web search, gone from the list 24 hours after the last message
* Light and dark themes, personal instructions, reading aloud, PDF export
* A download of your data, and deletion of the account with everything in it
* Citations: a number beside a claim leads to its source and the lines that were read. Figures that do not match those lines get a mild note; the check cannot prove a claim true, and it sometimes marks a correct sentence
* Research: a longer search over more pages, with its own small daily limit
* Rewind: answer again, edit a question, switch between versions, or restart from an earlier step
* Python for sums and charts, run in the browser in a sandbox without access to your account
* Memory: facts you ask Luno to keep, which you can see, delete and turn off
* Keyboard shortcuts (press `?`)

Built with Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS 4, Clerk, Prisma and PostgreSQL.

## Setup for developers

You need Node.js 26 (see `.nvmrc`; run `nvm use`), a PostgreSQL database, a [Clerk](https://clerk.com) app and a Gemini API key from Google AI Studio.

```bash
git clone https://github.com/bixl007/Luno.git
cd Luno
npm install
cp .env.example .env        # then fill it in, see below
npx prisma migrate deploy   # creates the tables
npm run dev
```

Open http://localhost:3000. While you change the schema, use `npx prisma migrate dev` instead of `migrate deploy`.

### Environment variables

`.env.example` lists every variable with a comment, and [okf/operations/environment.md](okf/operations/environment.md) explains them. Never commit `.env`. Restart the server after a change. These are required:

| Variable | Value |
|---|---|
| `DATABASE_URL` | `postgresql://USER:PASSWORD@HOST:5432/DB_NAME?schema=public` |
| `BOT_API` | the Gemini API key |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | from the Clerk dashboard |
| `NEXT_PUBLIC_CLERK_SIGN_IN_URL`, `NEXT_PUBLIC_CLERK_SIGN_UP_URL` | `/signin` and `/signup` |
| `CLERK_WEBHOOK_SECRET` | the signing secret of the webhook below |

**Clerk webhook:** in the Clerk dashboard, add a webhook for `user.created` and `user.deleted` that points to `/api/webhooks/clerk`, and copy its signing secret.

**Hosted database:** let the app connect with a role that cannot change tables. Run `prisma/roles.sql` as the role that runs the migrations, set a password for `luno_app`, and use that role in the app's `DATABASE_URL`. Keep the owner's address for migrations. On Neon the app uses the pooled address (`-pooler` in the host) and migrations the direct one.

### Models and limits

* **Gemini** answers with `GEMINI_MODEL` (default `gemini-3.8-flash`). When that model is overloaded, out of quota, retired or silent for `GEMINI_HEDGE_MS`, the ones in `GEMINI_FALLBACK_MODELS` step in. `GEMINI_TITLE_MODEL` names new chats. `GEMINI_THINKING_LEVEL` is `low`, `medium` or `high`.
* **Free quota:** Google's free tier allows only about 20 requests a day for each model. A reply takes at least one; a search with Gemini, a new chat's title and a second model asked in parallel take one more each. Billing on the Google AI project lifts the limit.
* **Web search** needs no key. With `EXA_API_KEY` or `TAVILY_API_KEY` set, those are asked first. Otherwise it asks DuckDuckGo, Bing, Google News and Wikipedia, and falls back to Google Search through `GEMINI_SEARCH_MODEL`, which has to be a model that offers it for free (default `gemini-2.5-flash-lite`).
* **Groq and OpenRouter** are optional. Each appears in the model picker when its key is set:

  | Provider | Key from | Variables | Default model |
  |---|---|---|---|
  | Groq | https://console.groq.com/keys | `GROQ_API_KEY`, `GROQ_MODELS` | `qwen/qwen3.8-27b` |
  | OpenRouter | https://openrouter.ai/keys | `OPENROUTER_API_KEY`, `OPENROUTER_MODELS` | `openrouter/free` |

  `*_MODELS` is a comma-separated list, and every model in it must accept images. Ids change often, so check the provider's list, and your console for its limits. With such a key, **Auto** tries that model first and falls back to Gemini; `AUTO_PREFER_GEMINI=1` reverses that. PDFs and HEIC photos go to Gemini, except in a private chat. Private chats need the Groq key.
* **Limits for each person:** `DAILY_REPLIES` (20), `DAILY_RESEARCH` (1) and `FILE_STORAGE_MB` (20). `DAILY_RESEARCH_TOTAL` (6) is for everyone together. Days are UTC days, and 0 turns something off.
* **Files:** up to four for each message, 3 MB in total.

### Commands

| Command | Does |
|---|---|
| `npm run dev` | Development server |
| `npm run build`, `npm run start` | Production build and server. Do not build while `npm run dev` is running: it overwrites the dev server's files |
| `npm run build:check` | The same build into `.next-check`, safe beside the dev server |
| `npm run check` | Lint, types, tests and the check of `okf/`; the parts are `npm run lint`, `typecheck`, `test` and `okf:check` |
| `npm test` | Unit, API and integration tests, offline and without keys |
| `npm run test:db` | Database tests; needs `TEST_DATABASE_URL`, a Postgres on `localhost` or `127.0.0.1` |
| `npm run sim`, `npm run sim:replay -- 42`, `npm run sim:bugs` | The [crash simulator](okf/engine/simulator.md): many seeds (`-- --seeds 10000 --jobs 3`), one seed with everything that happened in it, and the deliberate bugs |
| `npm run sim:real` | The simulator's rules with real processes that are killed and frozen; needs `TEST_DATABASE_URL` |
| `npm run test:live` | Tests against the real Gemini API; they use up free quota |
| `npm run lab` | The Crash Lab on this machine; needs `LAB_DATABASE_URL` |
| `npm run move-messages` | Only for [going live](okf/operations/go-live.md): counts the messages from before runs, and moves them with `-- --yes` |

`npm install` also installs git hooks: a commit runs `npm run check`, a push runs `npm run build:check`.

The Crash Lab always runs on a server and a database of its own, never on the site. Its `LAB_*` settings and the steps for a Vercel project are in [okf/operations/crash-lab.md](okf/operations/crash-lab.md).

### Finding your way

* `src/app` holds the pages and API routes, `src/components` the interface, `src/lib` the logic (`engine/`, `runs/`, `ai/`, `db/`, `http/`, `lab/`), `prisma` the schema and migrations, `tests` the tests.
* `okf/` explains how everything works, for people and AI agents, in the [Open Knowledge Format](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md). Start at [okf/index.md](okf/index.md). The endpoints are in [okf/api/index.md](okf/api/index.md). After a change in behaviour, update the matching file and `okf/log.md`.

### Common problems

* **Prisma Client errors after installing:** run `npx prisma generate`.
* **No database connection:** check `DATABASE_URL` and that PostgreSQL is reachable.
* **Sign-in does not work:** check both Clerk keys and the sign-in and sign-up addresses.
* **Webhook signature invalid:** `CLERK_WEBHOOK_SECRET` must be exactly the secret in the Clerk dashboard.
* **Gemini requests fail:** check `BOT_API`, or try another `GEMINI_MODEL`.

## License

This project has no license file yet.
