---
type: Runbook
title: Going live with runs, and going back
description: The exact steps on Vercel, Neon, GitHub and the owner's laptop to move the live site and its messages to the version with runs, and to return to the earlier version.
resource: ../../scripts/move-old-messages.ts
tags: [deploy, migration, database, vercel, neon, runbook]
status: stable
sources:
  - id: neon-backups
    resource: https://neon.com/docs/manage/backups
    title: Neon, Backups
  - id: neon-restore
    resource: https://neon.com/docs/introduction/branch-restore
    title: Neon, Instant restore
  - id: neon-snapshots
    resource: https://neon.com/docs/guides/backup-restore
    title: Neon, Backup and restore
  - id: neon-dump
    resource: https://neon.com/docs/manage/backup-pg-dump
    title: Neon, pg_dump and pg_restore
  - id: neon-ownership
    resource: https://neon.com/docs/import/migrate-from-postgres
    title: Neon, Migrate from Postgres
  - id: neon-regions
    resource: https://neon.com/docs/introduction/regions
    title: Neon, Regions
  - id: neon-plans
    resource: https://neon.com/docs/introduction/plans
    title: Neon, Plans
  - id: brew-postgres
    resource: https://formulae.brew.sh/formula/postgresql@17
    title: Homebrew, postgresql@17
  - id: vercel-regions
    resource: https://vercel.com/docs/functions/configuring-functions/region
    title: Vercel, Function regions
  - id: vercel-deployments
    resource: https://vercel.com/docs/deployments/managing-deployments
    title: Vercel, Managing deployments
  - id: neon-pooling
    resource: https://neon.com/docs/connect/connection-pooling
    title: Neon, Connection pooling
  - id: neon-roles
    resource: https://neon.com/docs/manage/roles
    title: Neon, Roles
  - id: vercel-variables
    resource: https://vercel.com/docs/environment-variables
    title: Vercel, Environment variables
  - id: vercel-logs
    resource: https://vercel.com/docs/logs/runtime
    title: Vercel, Runtime logs
  - id: vercel-rollback
    resource: https://vercel.com/docs/instant-rollback
    title: Vercel, Instant Rollback
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T13:31:13Z }
---

The site runs on Vercel (Hobby plan) and its database on Neon. Do the steps in this order, in one sitting, when few people use the site. Stop at the first step that does not end as described: until step 7 the live site runs the earlier version, which works with the database in every state in between. Everything here fits in the free plans of Vercel and Neon.

| Step | Where |
|------|-------|
| 1. Back up | Neon console and laptop |
| 2. Migrations, 3. Role, 5. Count, 6. First move, 9. Second move | Laptop, with the **direct** address of the database's owner |
| 4. Settings of the new version | Vercel project settings: the **pooled** address with `luno_app`, the region and the keys |
| 7. Merge | GitHub; Vercel then builds and deploys by itself |
| 8. Check | The live site and Vercel's logs |

Neon's pooled address has `-pooler` in the host and the direct one does not. In the Neon console, **Connect** shows either, with the **Connection pooling** switch. Migrations and `pg_dump` need the direct one.[^neon-pooling] The migrations are never part of the Vercel build: `npm run build` only generates the client and builds the site, and has to stay that way.

# Some days before

None of this touches the live site or its data.

**A. A program for the backup (laptop).** Find the version of Postgres first: in the Neon console, open the **SQL Editor** and run `SHOW server_version;`. The number before the dot is the version, for example 17. Then install the free programs of the **same** version with [Homebrew](https://brew.sh); nothing is started by it.[^brew-postgres] If the version is not 17, change it in both lines:

```bash
brew install postgresql@17
"$(brew --prefix postgresql@17)/bin/pg_dump" -V
```

The second line answers with that version.

**B. A database of their own for previews (Neon and Vercel).** Vercel builds a preview of every branch that is pushed, and a preview must never have the live address.

1. **Neon:** make a new project in the same region. The Free plan allows 100 projects.[^neon-plans] Do not use a branch of the live project: it starts as a copy of everyone's messages.
2. **Laptop**, in the project folder: `git switch luno-next`, `git pull`, `npm ci`, then the first line below. It waits: paste the new project's **direct** address and press Enter (nothing is shown). Then the other two:

   ```bash
   read -rs PREVIEW_URL
   ```

   ```bash
   DATABASE_URL="$PREVIEW_URL" npx prisma migrate deploy
   unset PREVIEW_URL
   ```

3. **Vercel:** in the project, **Environment Variables**, find `DATABASE_URL`. If it applies to more than Production, edit it with the three dots so that only **Production** is left. Then add a second `DATABASE_URL` for **Preview** only, with the new project's **pooled** address.
4. **Vercel:** previews that already exist keep the address they were made with.[^vercel-variables] Under **Deployments**, delete the old previews (the "..." button, **Delete**).[^vercel-deployments] Leave the production deployments: going back needs one.

# Before you start

**Laptop.** All commands are run in one terminal window, in the project folder. Copy one grey block at a time: a block that ends with `read` waits for an address, and anything pasted along with it would be taken for that address.

```bash
git switch luno-next
git pull
npm ci
read -rs OWNER_URL && export OWNER_URL
```

The last command waits: paste the **direct** address of the live database's owner and press Enter. It is not shown and not kept in the history. The address has to end with `?sslmode=require&sslaccept=strict`; if it already has a `?`, add the two with `&` and leave out other `sslmode` and `channel_binding` parts. Commands below that start with `DATABASE_URL="$OWNER_URL"` use this address instead of the one in `.env`.

# Going live

**1. Back up.** Make both, because they protect against different things:

* **Neon console:** **Backup & restore**, **Create snapshot**. The Free plan keeps one manual snapshot.[^neon-backups]
* **Laptop:** a file, with the program from step A. It does not know `sslaccept`, so after the first block paste the direct address again, exactly as Neon shows it, and press Enter. The file goes to your home folder, not into the project: it holds everything people wrote.

```bash
PG="$(brew --prefix postgresql@17)/bin"
read -rs DUMP_URL
```

```bash
"$PG/pg_dump" -Fc -d "$DUMP_URL" -f ~/luno-before-runs.dump
unset DUMP_URL
"$PG/pg_restore" -l ~/luno-before-runs.dump | grep "TABLE DATA"
```

The last command has to list `User`, `Chat` and `Message`. If it does not, the file is no backup: stop. [Using a backup](#using-a-backup) says how to get the data back.

A further safety net is Neon's own history. Its documentation gives a window of 6 hours and at most 1 GB of changes on the Free plan, and 1 day by default on the Launch and Scale plans.[^neon-backups]

**2. Apply the migrations (laptop).** Reading and writing wait while this runs: about a third of a second for 200,000 messages on a laptop. Do not press Ctrl-C, even if it seems to hang: it may be waiting for a message that is being saved.

```bash
DATABASE_URL="$OWNER_URL" npx prisma migrate deploy
DATABASE_URL="$OWNER_URL" npx prisma migrate status
```

The first ends with `All migrations have been successfully applied.` (or `No pending migrations to apply.` if you repeat it), the second with `Database schema is up to date!`.

**If it did not end like that**, because it showed an error, was interrupted or lost the connection: wait a minute and run the first command again. Often it now ends well. If it shows `P3009` or `P3018`, it names one migration, after `The` or after `Migration name:`. The database has kept either all of that migration or nothing of it, and one of its tables shows which:

| Migration it names | Table |
|--------------------|-------|
| `20261225120000_add_runs` | `Run` |
| `20261225180000_add_lab_runs` | `LabRun` |
| `20261225200000_add_send_keys` | `SendKey` |

1. Ask for the table of the migration that was named. This is the line for `Run`; for another one, change only that word:

   ```bash
   npx prisma db execute --url "$OWNER_URL" --stdin <<< 'SELECT 1 FROM "Run" LIMIT 1;'
   ```

2. Tell Prisma, with the name of the migration that was named at the end of the line:

   * `Script executed successfully.`: it was kept.

     ```bash
     DATABASE_URL="$OWNER_URL" npx prisma migrate resolve --applied 20261225120000_add_runs
     ```

   * `P1014`, the table `does not exist`: nothing was kept. Wait for a quieter moment first.

     ```bash
     DATABASE_URL="$OWNER_URL" npx prisma migrate resolve --rolled-back 20261225120000_add_runs
     ```

   * Any other error: the database could not be reached. Ask again.

3. Start step 2 again from its first command. If it names a migration again, the same one or the next, repeat this: an interrupted command can still finish in the database after you asked.

Do not look for the name in `migrate status`: while other migrations are still to come it lists only those and does not say that one has failed. If `resolve` answers `P3008` or `P3012`, there is nothing to repair: start step 2 again.

**3. Make the app's database role (laptop)** and give it a password:

```bash
npx prisma db execute --url "$OWNER_URL" --file prisma/roles.sql
APP_PASSWORD=$(openssl rand -hex 24)
npx prisma db execute --url "$OWNER_URL" --stdin <<< "ALTER ROLE luno_app LOGIN PASSWORD '$APP_PASSWORD';"
echo "$APP_PASSWORD"
```

Both `prisma` commands answer `Script executed successfully.` The role may read and write the rows of every table, those of later migrations included, as long as the same owner applies them. Do not make the role in the Neon console: roles made there get the rights of an administrator.[^neon-roles]

**4. Settings of the new version (Vercel).** Change these in the project's settings and do **not** redeploy: a deployment keeps the values it was made with,[^vercel-variables] so the running version stays as it is and the deployment of step 7 is the first with the new ones. That also keeps the way back open: on the Hobby plan Vercel can only return to the deployment just before the current one.[^vercel-rollback]

* **Environment Variables**, for **Production** only:
  * `DATABASE_URL`: the **pooled** address of the live database, with the user `luno_app` and the password from step 3 instead of the owner's.
  * `GROQ_API_KEY`: a free key from https://console.groq.com/keys. Private chats use Groq only, so without it they cannot answer.
  * `TAVILY_API_KEY` and `EXA_API_KEY` are optional. Luno searches the web without them, and better with one, above all if the free sources refuse Vercel's servers. According to their own pages Tavily's free plan needs no card, and Exa may ask for one to verify the account.
  * `LAB_ENABLED` must **never** be set here, not even to try it: it turns the whole site into the public [Crash Lab](/operations/crash-lab.md), which is a Vercel project of its own.
  * The daily limits need nothing: 20 replies and 1 research answer for each person, 6 research answers for everyone, 20 MB of files for each person. `DAILY_REPLIES`, `DAILY_RESEARCH`, `DAILY_RESEARCH_TOTAL` and `FILE_STORAGE_MB` change them.
* **Settings**, **Functions**, **Function Regions**: the region of the database, because every reply asks the database many times. The Hobby plan runs functions in one region, and new projects start in Washington (`iad1`).[^vercel-regions] The database's region is in the Neon console on the project's overview, and in the host, just before `.aws.neon.tech`:[^neon-regions]

  | Neon | Vercel |
  |------|--------|
  | `us-east-1` | `iad1`, Washington |
  | `us-east-2` | `cle1`, Cleveland |
  | `us-west-2` | `pdx1`, Portland |
  | `eu-central-1` | `fra1`, Frankfurt |
  | `eu-west-2` | `lhr1`, London |
  | `ap-southeast-1` | `sin1`, Singapore |
  | `ap-southeast-2` | `syd1`, Sydney |
  | `sa-east-1` | `gru1`, São Paulo |

**5. Count (laptop).** This changes nothing:

```bash
DATABASE_URL="$OWNER_URL" npm run move-messages
```

Check that `Database host` is the one of step 1 and that the numbers look right.

**6. First move (laptop):**

```bash
DATABASE_URL="$OWNER_URL" npm run move-messages -- --yes
```

It ends with `Done.` If it ends with `Stopped`, for example because the connection was lost, run it again: whole chats are done or not, nothing in between. From here until step 7 is live, the earlier version does not show the source lists of older answers. They are safe in the database.

**7. Merge (GitHub)** the pull request from `luno-next` into `main`. Vercel builds and deploys it. Wait until it is the current production deployment. Merge nothing else until you are sure that you will not go back.

**8. Check (live site and Vercel).** Open the project's **Logs** in Vercel and switch on **Live mode**. The Hobby plan keeps logs for one hour,[^vercel-logs] so copy anything odd at once. Then, in this order:

1. **The database.** Sign in and open an old chat. If nothing loads and the logs show `PrismaClientInitializationError`, the site cannot reach the database: a wrong address or password, or Neon's certificate was not accepted. The new version checks that certificate strictly, and this has never been tried from Vercel. Go back, then look for the cause.
2. **The first reply.** Send a message in the old chat and in a new one. Both have to be answered.
3. **A refresh during a reply.** Ask for something long and reload the page while it is being written. The question has to be there and the answer has to go on to its end.
4. **A closed tab.** Send another long question and close the tab at once. Open the chat again after two minutes: the finished answer has to be there.
5. **An old answer that had sources** still shows them.

If something is wrong that you cannot explain, [go back](#going-back).

**9. Second move (laptop)**, right after the check. Messages that the earlier version saved after step 6 only get their place now, and until then the AI does not see what was said before them. Retry and Edit also work in an old chat only once its messages were moved:

```bash
DATABASE_URL="$OWNER_URL" npm run move-messages -- --yes
```

Run it once more, and again the next day, for browser windows that were still open with the earlier version. The move is complete when it shows `Chats changed: 0` and no chats left for the next time.

**10. Close the window**, or `unset OWNER_URL APP_PASSWORD`. Keep the backup until you are sure, then delete it: it holds people's messages, including those of accounts deleted later.

# Going back

The migrations stay, all three of them. The earlier version works with them: they add tables and columns it does not know and does not need. Removing them would delete what the new version saved.

1. **Laptop: delete the Private chats.** The earlier version does not know them: it would list them like any other chat, keep them for ever and send them to any AI provider. This cannot be undone.

   ```bash
   npx prisma db execute --url "$OWNER_URL" --stdin <<< 'DELETE FROM "Chat" WHERE "isPrivate";'
   ```

2. **Laptop: put the source lists back** at the end of the answers, where the earlier version looks for them. It took 4.5 seconds for 30,000 answers on a laptop. If it ends with an error, because someone was deleting a chat at that moment, run it again; that person may have to delete the chat once more too. It is also of use between steps 6 and 7 above, if the deployment has to wait for another day:

   ```bash
   npx prisma db execute --url "$OWNER_URL" --file prisma/sources-into-text.sql
   ```

3. **Vercel: Instant Rollback**, on the production deployment in the project's overview. Choose the deployment before the merge and confirm. It has its old variables, the old `DATABASE_URL` included,[^vercel-variables] so do not change the owner's password before you are sure that you will not go back.
4. **Laptop: repeat 1**, for Private chats made in the meantime.
5. **Vercel:** after a rollback, new pushes to `main` do not go live by themselves. To end that, promote a deployment with **Manage** on the same tile.[^vercel-rollback]

If Vercel no longer offers the deployment, because another one was made after the merge: do 1 and 2, revert the merge on GitHub, wait for the deployment, and do 4. The earlier version also works with the address from step 4.

What the earlier version does not show: answers that were still being written, the sources of answers the new version wrote, files, and memories. They stay in the database.

**Going forward again:** steps 5 and 6, then promote the new deployment in Vercel (or merge again), then steps 8 and 9. The move adds what the earlier version saved to the end of each chat's branch.

# Using a backup

Only if data is damaged or missing. Going back, above, is enough for everything else, and it loses nothing.

Every backup of step 1 is from **before** the migrations, so only the earlier version works with it. First do step 3 of going back (Instant Rollback). What people wrote after the backup is not in it. To go live again later, start from step 1.

**The Neon snapshot** is the quickest. **Neon console:** **Backup & restore**, find the snapshot, **Restore**, **One-step restore**, and confirm with **Restore**. The addresses stay the same. The damaged state is kept in a branch named after the live one with `(old)`, so newer messages can still be looked up there.[^neon-snapshots] The Free plan allows three such root branches: if Neon refuses, delete one that is not needed.

**Neon's history** goes back to any minute of the last 6 hours on the Free plan. **Neon console:** **Backup & Restore**, **Restore from history**, choose the live branch and the time, **Next**, **Restore**. It replaces **all** databases of the branch and keeps the state before it in a branch of its own.[^neon-restore] If the time is after step 2, the new version works with it and there is no need to go back.

**The file** is for the case that the Neon project itself is lost:

1. **Neon console:** make a new project with the same Postgres version and region, and in it a database with the same name as the old one, if it is not there already (**Databases**, **Add database**).[^neon-dump]
2. **Laptop:** after the first block paste the new project's **direct** address and press Enter. `-O` makes its owner the owner of everything; without it Neon refuses parts of the file.[^neon-ownership]

   ```bash
   PG="$(brew --prefix postgresql@17)/bin"
   read -rs NEW_URL
   ```

   ```bash
   "$PG/pg_restore" -v -O -d "$NEW_URL" ~/luno-before-runs.dump
   unset NEW_URL
   ```

3. **Vercel:** put the new project's **pooled** address into `DATABASE_URL` for Production. Then, under **Deployments**, find the deployment from before the merge, open its "..." menu and choose **Redeploy**:[^vercel-deployments] a deployment only takes a new address when it is made again. After an Instant Rollback a new deployment does not go live by itself: choose it with **Manage** on the production deployment.[^vercel-rollback]

# What the move does

`scripts/move-old-messages.ts` calls `moveOldMessages` (`src/lib/db/moveOldMessages.ts`). A message is old if no [run](/data/run.md) wrote it and it is not a run's question.

* **`parentId`**: each old message follows the one before it, in the order of their ids, which is the order the new version uses. If the chat has a `leafId`, old messages after it are added to the end of that branch and `leafId` moves on with them.
* **`leafId` stays empty** in a chat the new version has not touched. Empty means "the newest message", so the next question also follows messages that the earlier version saves after the move.
* **A question that skipped an old message**, which was being saved at that moment, is put behind it. So is a question that was being answered when the answer to an older question was saved. Where there are already branches nothing is rearranged: the message is linked beside the branch on screen and counted.
* **Sources** leave the text only if the list is, to the last character, as the app writes it. Any other list stays in the text and is counted. A person's own text is never changed.
* It does not change `context`, the dates or the order of the chats, or a Private chat's 24 hours. A chat with a reply being made, or with messages being deleted, waits for the next time.
* Each chat is one transaction, which locks the chat and then its messages, and does not wait for a message that someone else has locked. It prints counts and the host's name only.

Measured on a laptop with the database on the same machine, 200,000 messages in 10,000 chats: counting 10 seconds, moving 42 seconds, moving again 1.2 seconds. Over a network each changed chat takes about five round trips, so expect a second or more for each chat if the database is far away.

# What was rehearsed

On 2026-12-25, on a local Postgres 18:

* Step 2 and its repair, with the first and with the last migration: cancelled by the server (nothing kept), and interrupted while it waited (all of it kept, but recorded as failed). Also asking for the table too early, while the interrupted command was still waiting in the database. The migration in the middle was not made to fail; it follows the same rule.
* Step 3 after all migrations and before the last one: the role gets the rows of the new tables both times.
* Steps 5, 6 and 9, steps 1 and 2 of going back, and going forward again, with messages saved by the earlier version's database client in between. This was before the last two migrations, which do not touch chats or messages.
* The earlier version's database client on the database with all migrations: it makes, reads and deletes chats and an account.

**Not rehearsed:** making a backup and using one, step A included, because `pg_dump` is not on the computer this was written on; and everything done in Neon, Vercel and GitHub. What this page says about those comes from their documentation, read on 2026-12-25. The move was not measured against Neon.

[^brew-postgres]: Homebrew, "postgresql@17", read on 2026-12-25.
[^neon-snapshots]: Neon, "Backup and restore", read on 2026-12-25.
[^neon-dump]: Neon, "pg_dump and pg_restore", read on 2026-12-25.
[^neon-ownership]: Neon, "Migrate from Postgres", read on 2026-12-25.
[^neon-regions]: Neon, "Regions", read on 2026-12-25.
[^neon-plans]: Neon, "Plans", read on 2026-12-25.
[^vercel-regions]: Vercel, "Configuring regions for Vercel Functions", read on 2026-12-25.
[^vercel-deployments]: Vercel, "Managing deployments", read on 2026-12-25.
[^neon-pooling]: Neon, "Connection pooling", read on 2026-12-25.
[^neon-roles]: Neon, "Roles", read on 2026-12-25.
[^neon-backups]: Neon, "Backups", read on 2026-12-25.
[^neon-restore]: Neon, "Instant restore", read on 2026-12-25.
[^vercel-variables]: Vercel, "Environment variables", read on 2026-12-25.
[^vercel-logs]: Vercel, "Runtime logs", read on 2026-12-25.
[^vercel-rollback]: Vercel, "Instant Rollback", read on 2026-12-25.

Related: [environment](/operations/environment.md), [message](/data/message.md), [chat](/data/chat.md).
