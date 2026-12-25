---
type: Runbook
title: Running the Crash Lab
description: The Lab as a second Vercel project with its own Neon project, step by step, and as one command on a laptop.
resource: ../../scripts/lab.mjs
tags: [lab, deployment, vercel, neon, operations]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:18:49Z }
---

What the Lab is and how it works: [Crash Lab](/api/lab.md). Its settings: [environment](/operations/environment.md).

A server with `LAB_ENABLED=1` is the Lab and nothing else: its middleware answers `404` to every page and route except `/lab` and `/api/lab/*`, and sends `/` to `/lab`. So never set `LAB_ENABLED` on the real site: the site would be gone until it is removed. The Lab always gets a database of its own.

# On Vercel

These steps are for the owner. They were written from the code and have not been tried on Vercel or Neon.

1. **Neon:** create a new project for the Lab, separate from the site's. Copy its two addresses: the pooled one (`-pooler` in the host) and the direct one.
2. **Tables:** from a checkout of the version you deploy. **Never run a Prisma command here without the address in front of it.** Prisma otherwise takes `DATABASE_URL` from the checkout's `.env`, which may be the site's live database. `${LAB_DIRECT:?}` stops the command when the address is missing, for example in a new terminal.

   Give the direct address a name of its own, then only look:
   ```bash
   LAB_DIRECT="postgresql://OWNER:PASSWORD@LAB-DIRECT-HOST/DB?sslmode=require&sslaccept=strict"
   DATABASE_URL="${LAB_DIRECT:?}" npx prisma migrate status
   ```
   It changes nothing and prints `Datasource "db": PostgreSQL database "DB", schema "public" at "LAB-DIRECT-HOST"`. **Go on only if that is the host of the Lab's Neon project.** It also lists the migrations that are not applied yet. Then:
   ```bash
   DATABASE_URL="${LAB_DIRECT:?}" npx prisma migrate deploy
   DATABASE_URL="${LAB_DIRECT:?}" npx prisma db execute --url "${LAB_DIRECT:?}" --file prisma/roles.sql
   ```
   In Neon's SQL editor for this project: `ALTER ROLE luno_app LOGIN PASSWORD 'A-LONG-RANDOM-PASSWORD';`.

   Before you deploy a later version with new migrations, do the same again: set `LAB_DIRECT`, look at the host with `migrate status`, then `migrate deploy`, each with the address in front. The Vercel build never migrates.
3. **Vercel:** add a new project from the same repository. Leave the framework (Next.js) and the build command as they are. Do not connect the site's domain to it.
   * **Branch:** a new project deploys `main`. If `main` does not have the Lab yet, the ordinary site would be built there, so wait for the release or choose the branch that has it: Settings, Environments, Production, Branch Tracking[^branch].
   * **No previews:** otherwise every push to any branch also builds here and uses up the account's daily deployments. In Settings, Build and Deployment, Ignored Build Step, use the command `[ "$VERCEL_ENV" != "production" ]`. It ends with 0, which skips the build, for everything but production[^ignored].
4. **Environment variables**, for the Production environment only:

   | Name | Value |
   |------|-------|
   | `DATABASE_URL` | the Lab's pooled address, as `luno_app`: `postgresql://luno_app:PASSWORD@LAB-POOLED-HOST/DB` |
   | `LAB_ENABLED` | `1` |
   | `LAB_SECRET` | the output of `openssl rand -hex 32` |
   | `LAB_CRASH` | `exit` (see step 7) |
   | `LAB_DAILY_RUNS` | `20` or less: the Lab uses the same free allowance of the Vercel account as the site |
   | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | `pk_test_ZXhhbXBsZS5jbGVyay5hY2NvdW50cy5kZXYk`, a made-up value: the build needs one, the Lab has no sign-in and never uses it |
   | `BOT_API`, `GROQ_API_KEY` or `OPENROUTER_API_KEY` | optional. With one, an AI writes the answers. Each run costs one or two model calls, taken from that key's allowance. Without any, the Lab shows stand-in text and says so |

   No `CLERK_SECRET_KEY` and no webhook secret: the Lab has no use for them.
5. **Region:** in the project's function settings choose the region of the Lab's Neon project.
6. **Deploy**, then open `/lab`. The address without `/lab` must lead there too, and `/dashboard` must answer `404`.
7. **First check of the crash:** start a question, wait for some text, press the button. It works when the log shows the crash, a takeover by a process with another name, and "Identical" at the end. The function log should also show that the process exited. Whether Vercel lets a function end its own process is not documented. If the page never shows a takeover, or a process with the same name goes on, set `LAB_CRASH` to `halt` and deploy again: the worker then stops without cleaning up, the process stays, and the page says exactly that.
8. **Check the cap:** set `LAB_DAILY_RUNS` to `0`, deploy, and pick a question: the page must show the run from step 7, labelled "Recorded". Set the number back and deploy.

If the Lab shows an error on every address, a setting is missing or wrong: the server ends itself as it starts, and its log names the setting.

# On a laptop

One command, without an account, Docker or sign-in. It needs an empty Postgres database on the same machine, and refuses any other host:

```bash
LAB_DATABASE_URL="postgresql://USER:PASSWORD@localhost:5432/luno_lab" npm run lab
```

Then open http://localhost:4000/lab. It applies the migrations, builds into `.next-lab` when the source is newer than the last build, and starts two servers behind one address. When one ends, the terminal says so and a new one is started. Ctrl+C stops all of it.

* The first start builds, which takes about a minute and needs the internet for the fonts. Later starts take seconds and need no internet, unless an AI writes the answers.
* The script reads its settings from the command or the terminal's environment, not from `.env`. It passes the address of `LAB_DATABASE_URL` to Prisma and the servers itself, so a `DATABASE_URL` in `.env` is never used.
* AI keys in the environment or in `.env` are used. To get the stand-in text although there is a key, for example without internet, put `BOT_API= GROQ_API_KEY= OPENROUTER_API_KEY=` in front of the command.
* Unless they are set, the script uses a new random `LAB_SECRET`, `LAB_CRASH=exit` and `LAB_DAILY_RUNS=200`. `LAB_PORT` changes the port; the two after it are used as well.
* To see the recording, start it with `LAB_DAILY_RUNS=0` after at least one run was crashed and finished.

[^branch]: Vercel, "Deploying Git Repositories with Vercel", https://vercel.com/docs/git, read on 2026-12-25.
[^ignored]: The same page: "Exit code `0` skips the build and `1` continues it."
