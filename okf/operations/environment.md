---
type: Configuration
title: Environment variables
description: Every environment variable Luno reads, with defaults and what depends on it.
resource: ../../.env.example
tags: [config, env, setup]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:18:49Z }
---

Copy `.env.example` to `.env` and fill it in. Never commit `.env`.

| Variable | Required | Default | Used for |
|----------|----------|---------|----------|
| `DATABASE_URL` | yes | none | PostgreSQL connection for Prisma, see [below](#database-connection) |
| `BOT_API` | yes | none | Google AI Studio API key, for chat and search ([Gemini chat model](/ai/chat-model.md)) |
| `GEMINI_MODEL` | no | `gemini-3.8-flash` | Chat model |
| `GEMINI_FALLBACK_MODELS` | no | `gemini-3.6-flash,gemini-3.5-flash-lite` | Comma-separated free models tried, in order, when the chat model is overloaded, out of quota or retired ([failover](/ai/chat-model.md)). Empty disables failover |
| `GEMINI_HEDGE_MS` | no | `2500` | Milliseconds a model may stay silent before the next one starts alongside it ([failover](/ai/failover.md)). Higher saves requests, lower is faster |
| `GROQ_API_KEY`, `OPENROUTER_API_KEY` | no | none | Free keys for the extra vision providers ([models and files](/ai/models-and-files.md)). A provider's models appear in the picker only when its key is set |
| `GROQ_MODELS`, `OPENROUTER_MODELS` | no | `qwen/qwen3.8-27b`, `openrouter/free` | Comma-separated model ids offered for that provider. Every id must accept image input. `GROQ_MODEL` (a single id) still works for Groq |
| `AUTO_PREFER_GEMINI` | no | unset | Set to `1` so Auto tries Gemini first instead of a configured Groq or OpenRouter model ([models and files](/ai/models-and-files.md)) |
| `GEMINI_THINKING_LEVEL` | no | `low` | Thinking effort: `low`, `medium` or `high`. Sent to `gemini-3*` models only |
| `GEMINI_TITLE_MODEL` | no | `gemini-3.1-flash-lite` | Small free model that writes [chat titles](/ai/chat-title.md) |
| `GEMINI_SEARCH_MODEL` | no | `gemini-2.5-flash-lite` | First model tried for [web search](/ai/web-search.md); it must support Google Search grounding. `gemini-2.5-flash-lite` and `gemini-2.5-flash` are always tried after it, so an outdated value is harmless |
| `EXA_API_KEY`, `TAVILY_API_KEY` | no | none | Better [web search](/ai/web-search.md): Exa is asked first, then Tavily, then the free sources. Luno searches without either. Read for every search |
| `DAILY_REPLIES`, `DAILY_RESEARCH` | no | `20`, `1` | Replies, and research answers among them, that one person can ask for on a UTC day through [/api/runs](/api/runs.md). `0` turns them off |
| `DAILY_RESEARCH_TOTAL` | no | `6` | Research answers a UTC day for everyone together |
| `FILE_STORAGE_MB` | no | `20` | Megabytes of files one person can keep; uploads over it are refused, nothing is deleted |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | yes | none | Clerk, browser side. Also read at build time for the [browser headers](/auth.md) |
| `CLERK_SECRET_KEY` | yes | none | Clerk, server side |
| `NEXT_PUBLIC_CLERK_SIGN_IN_URL` | yes | `/signin` | Sign-in page |
| `NEXT_PUBLIC_CLERK_SIGN_UP_URL` | yes | `/signup` | Sign-up page |
| `CLERK_WEBHOOK_SECRET` | for webhook | none | Verifies [Clerk webhook](/api/clerk-webhook.md) calls |
| `LAB_ENABLED` | no | unset | `1` makes the server the [Crash Lab](/api/lab.md) and nothing else. Never set it on the site |
| `LAB_SECRET` | for the Lab | none | Signs the Lab's visitor cookies; at least 32 random characters, or the server does not start |
| `LAB_CRASH` | for the Lab | none | What a crash does: `exit` ends the server process, `halt` only stops the worker, without cleaning up |
| `LAB_DAILY_RUNS` | no | `20` | Live runs a UTC day for all visitors of the Lab together |
| `LAB_DATABASE_URL`, `LAB_PORT` | for `npm run lab` | none, `4000` | The local database and the port of the [Lab on a laptop](/operations/crash-lab.md). Read from the command or the terminal only, not from `.env` |
| `NEXT_DIST_DIR` | no | `.next` | Build output folder. `npm run build:check` sets it to `.next-check` so a check build never overwrites a running dev server's files; `npm run lab` sets it to `.next-lab` |
| `NODE_ENV` | no | set by Next.js | Caches the Prisma client across reloads outside production |

`GEMINI_MODEL`, `GEMINI_FALLBACK_MODELS`, `GEMINI_TITLE_MODEL`, `GEMINI_SEARCH_MODEL` and the provider key and model variables are read once at startup; restart the server after changing them.

# Database connection

The app's client gets its address from `databaseUrl()` (`src/lib/db/connection.ts`). For a Neon host (`*.neon.tech`) it always sets `sslmode=require&sslaccept=strict`, so the server's certificate and name are checked, and, unless the address has its own, `connect_timeout=15` and `pool_timeout=20`, because a sleeping Neon database takes a moment to wake and a query waits for its connection no longer than `pool_timeout`. Other hosts are left as they are. `sslaccept=strict` is what makes Prisma check.

On Neon, give the app the pooled address (`-pooler` in the host, without `pgbouncer=true`) and run `prisma migrate` with the direct one. The Prisma CLI does not use `databaseUrl()`, so add `sslmode=require&sslaccept=strict` to that address yourself.

`prisma/roles.sql` makes `luno_app`, a role that reads and writes rows and cannot create, change, empty or drop tables. Run it once after `prisma migrate deploy`, as the role that runs the migrations, then give `luno_app` a password and use it in the app's `DATABASE_URL`. Migrations keep the owner's address. Tables added by later migrations are covered. Let the file create the role: a role made in Neon's console can do far more, and the file stops with an error if `luno_app` has rights it should not have. Like every role, `luno_app` can still create temporary tables, which only its own connection sees.
