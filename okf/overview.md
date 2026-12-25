---
type: Application
title: Luno
description: "AI chat app whose replies survive a server crash: what it is, its stack and a map of the repository."
resource: https://github.com/bixl007/Luno
tags: [overview, nextjs, engine, gemini, chatbot]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:53:13Z }
---

# What it is

Luno is a signed-in chat assistant whose replies survive a server crash. A reply is a [run](/data/run.md): rows in Postgres that hold everything written so far. A server process saves each piece before the browser gets it, and any other process can go on from there ([engine](/engine/index.md)). The [Crash Lab](/api/lab.md) shows this on a page where a visitor ends the server.

Around that it is an ordinary chat app: saved chats, [web search](/ai/web-search.md) with sources for questions about current facts, files, private chats, a download of one's data and account deletion.

# Stack

| Layer | Choice |
|-------|--------|
| Framework | Next.js 15 (App Router), React 19, TypeScript |
| Styling | Tailwind CSS 4 |
| Auth | Clerk, see [Authentication](/auth.md) |
| Database | PostgreSQL through Prisma 6, see [Data](/data/index.md). It also carries the runs: no queue and no workflow library |
| AI | Gemini, and optionally Groq and OpenRouter, over REST with axios (no SDK), see [AI](/ai/index.md) |

# Repository map

| Path | Holds |
|------|-------|
| `src/app/` | Routes only: pages and the endpoints, see [API](/api/index.md) |
| `src/components/{chat,landing,auth,theme,brand,ui,lab}/` | Dashboard chat UI, landing page, auth frame, theming, reusable pieces and the Lab's page, see [UI](/ui/index.md) |
| `src/lib/engine/` | The [engine](/engine/index.md): claims, writes and continues a reply |
| `src/lib/runs/` | What the [runs API](/api/runs.md) does around the engine: limits, clean-up, branches, what the engine is given |
| `src/lib/ai/` | The models and their tools: transport and failover (`gemini.ts`, `compat.ts`), prompt (`prompt.ts`), [models in a run](/ai/run-model.md) (`model.ts`, `history.ts`, `tools.ts`), [titles](/ai/chat-title.md) (`title.ts`), [web search](/ai/web-search.md), [auto search](/ai/auto-search.md) |
| `src/lib/http/` | The wrapper of every API route (`route.ts`), and the reader of a reply's [events](/ai/streaming.md) in the browser (`runFollower.ts`) |
| `src/lib/db/` | Prisma client (generated into `src/generated/prisma`, git-ignored), plain SQL for the engine (`sql.ts`), user rows |
| `src/lib/lab/` | The [Crash Lab](/api/lab.md) |
| `src/middleware.ts` | Clerk route protection |
| `scripts/` | `npm run lab`, the move of old messages, the check of this bundle |
| `tests/` | Unit, api, integration, database and live tests, see [testing](/operations/testing.md) |
| `prisma/` | Schema, migrations and the app's database role |
| `okf/` | This knowledge bundle |

Where new files belong: [repository structure](/operations/repository-structure.md).

# Where to go next

* A message's journey: [Request flow](/request-flow.md).
* How a crash is survived: [Worker](/engine/worker.md), then the [run store](/engine/store.md).
* See it happen: [Running the Crash Lab](/operations/crash-lab.md).
* Setup, commands and git hooks: [Development](/operations/development.md) and [Environment](/operations/environment.md).
* Quotas and time limits that shape the design: [Limits and quotas](/operations/limits-and-quotas.md).
