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

The site runs on Vercel (Hobby plan) and its database on Neon. Do the steps in this order, in one sitting, when few people use the site. Stop at the first step that does not end as described: until step 7 the live site runs the earlier version, which works with the database in every state in between.

| Step | Where |
|------|-------|
| 1. Back up | Neon console and laptop |
| 2. Migrations, 3. Role, 5. Count, 6. First move, 9. Second move | Laptop, with the **direct** address of the database's owner |
| 4. New address for the app | Vercel project settings: the **pooled** address with `luno_app` |
| 7. Merge | GitHub; Vercel then builds and deploys by itself |
| 8. Check | The live site and Vercel's logs |

Neon's pooled address has `-pooler` in the host and the direct one does not. In the Neon console, **Connect** shows either, with the **Connection pooling** switch. Migrations and `pg_dump` need the direct one.[^neon-pooling] The migrations are never part of the Vercel build: `npm run build` only generates the client and builds the site, and has to stay that way.

# Before you start

**Laptop.** All commands are run in one terminal window, in the project folder:

```bash
git switch luno-next
git pull
npm ci
read -rs OWNER_URL && export OWNER_URL
```

The last command waits: paste the **direct** address of the database's owner and press Enter. It is not shown and not kept in the history. The address has to end with `?sslmode=require&sslaccept=strict`; if it already has a `?`, add the two with `&` and leave out other `sslmode` and `channel_binding` parts. Commands below that start with `DATABASE_URL="$OWNER_URL"` use this address instead of the one in `.env`.

# Going live

**1. Back up.** Make both, because they protect against different things:

* **Neon console:** **Backup & restore**, **Create snapshot**. The Free plan keeps one manual snapshot.[^neon-backups]
* **Laptop:** a file, with a `pg_dump` of the same Postgres version as the database (`pg_dump -V` shows it). `pg_dump` does not know `sslaccept`, so paste the direct address again as Neon shows it. Keep the file out of the project folder: it holds everything people wrote.

```bash
read -rs DUMP_URL
pg_dump -Fc -d "$DUMP_URL" -f ~/luno-before-runs.dump
ls -l ~/luno-before-runs.dump
unset DUMP_URL
```

A second safety net is Neon's own history. Its documentation (read on 2026-12-25) gives a window of 6 hours and at most 1 GB of changes on the Free plan, and 1 day by default on the Launch and Scale plans.[^neon-backups] Restoring from it replaces **all** databases of the branch, so everything written since is gone from it; Neon keeps the replaced state in a branch of its own.[^neon-restore]

**2. Apply the migrations (laptop).** Reading and writing wait while this runs: about a third of a second for 200,000 messages on a laptop.

```bash
DATABASE_URL="$OWNER_URL" npx prisma migrate deploy
DATABASE_URL="$OWNER_URL" npx prisma migrate status
```

The first ends with `All migrations have been successfully applied.`, the second with `Database schema is up to date!`.

If the first ends with `P3018` (a message was being saved or deleted at that moment) or `P3009` (an earlier try failed), nothing of the migration was kept. Wait for a quieter moment, tell Prisma so, and go back to the start of this step:

```bash
DATABASE_URL="$OWNER_URL" npx prisma migrate resolve --rolled-back 20261225120000_add_runs
```

**3. Make the app's database role (laptop)** and give it a password:

```bash
npx prisma db execute --url "$OWNER_URL" --file prisma/roles.sql
APP_PASSWORD=$(openssl rand -hex 24)
npx prisma db execute --url "$OWNER_URL" --stdin <<< "ALTER ROLE luno_app LOGIN PASSWORD '$APP_PASSWORD';"
echo "$APP_PASSWORD"
```

Both `prisma` commands answer `Script executed successfully.` Do not make the role in the Neon console: roles made there get the rights of an administrator.[^neon-roles]

**4. Give the new version its address (Vercel).** In the project's settings, under environment variables, change `DATABASE_URL` for **Production** only: the **pooled** address, with the user `luno_app` and the password from step 3 instead of the owner's. Do **not** redeploy now. A deployment keeps the values it was made with,[^vercel-variables] so the running version keeps its old address and the deployment of step 7 is the first with the new one. That also keeps the way back open: on the Hobby plan Vercel can only return to the deployment just before the current one.[^vercel-rollback]

**5. Count (laptop).** This changes nothing:

```bash
DATABASE_URL="$OWNER_URL" npm run move-messages
```

Check that `Database host` is the one of step 1 and that the numbers look right.

**6. First move (laptop):**

```bash
DATABASE_URL="$OWNER_URL" npm run move-messages -- --yes
```

It ends with `Done.` If it ends with `Stopped`, run it again: whole chats are done or not, nothing in between. From here until step 7 is live, the earlier version does not show the source lists of older answers. They are safe in the database.

**7. Merge (GitHub)** the pull request from `luno-next` into `main`. Vercel builds and deploys it. Wait until it is the current production deployment. Merge nothing else until you are sure that you will not go back.

**8. Check (live site and Vercel).** Open the project's **Logs** in Vercel and switch on **Live mode**. The Hobby plan keeps logs for one hour,[^vercel-logs] so copy anything odd at once. Then, in this order:

1. **The database.** Sign in and open an old chat. If nothing loads and the logs show `PrismaClientInitializationError`, the site cannot reach the database: a wrong address or password, or Neon's certificate was not accepted. The new version checks that certificate strictly, and this has never been tried from Vercel. Go back, then look for the cause.
2. **The first reply.** Send a message in the old chat and in a new one. Both have to be answered.
3. **A refresh during a reply.** Ask for something long and reload the page while it is being written. The question has to be there and the answer has to go on to its end.
4. **An old answer that had sources** still shows them.

If something is wrong that you cannot explain, [go back](#going-back).

**9. Second move (laptop)**, right after the check. Messages that the earlier version saved after step 6 only get their place now, and until then the AI does not see what was said before them:

```bash
DATABASE_URL="$OWNER_URL" npm run move-messages -- --yes
```

Run it once more, and again the next day, for browser windows that were still open with the earlier version. The move is complete when it shows `Chats changed: 0` and no chats left for the next time.

**10. Close the window**, or `unset OWNER_URL APP_PASSWORD`. Keep the backup until you are sure, then delete it: it holds people's messages, including those of accounts deleted later.

# Going back

The migrations stay. The earlier version works with them, and removing them would delete what the new version saved.

1. **Laptop: delete the Private chats.** The earlier version does not know them: it would list them like any other chat, keep them for ever and send them to any AI provider. This cannot be undone.

   ```bash
   npx prisma db execute --url "$OWNER_URL" --stdin <<< 'DELETE FROM "Chat" WHERE "isPrivate";'
   ```

2. **Laptop: put the source lists back** at the end of the answers, where the earlier version looks for them. It took 4.5 seconds for 30,000 answers on a laptop and can be repeated. It is also of use between steps 6 and 7 above, if the deployment has to wait for another day:

   ```bash
   npx prisma db execute --url "$OWNER_URL" --file prisma/sources-into-text.sql
   ```

3. **Vercel: Instant Rollback**, on the production deployment in the project's overview. Choose the deployment before the merge and confirm. It has its old variables, the old `DATABASE_URL` included,[^vercel-variables] so do not change the owner's password before you are sure that you will not go back.
4. **Laptop: repeat 1**, for Private chats made in the meantime.
5. **Vercel:** after a rollback, new pushes to `main` do not go live by themselves. To end that, promote a deployment with **Manage** on the same tile.[^vercel-rollback]

If Vercel no longer offers the deployment, because another one was made after the merge: do 1 and 2, revert the merge on GitHub, wait for the deployment, and do 4. The earlier version also works with the address from step 4.

What the earlier version does not show: answers that were still being written, the sources of answers the new version wrote, files, and memories. They stay in the database.

**Going forward again:** steps 5 and 6, then promote the new deployment in Vercel (or merge again), then steps 8 and 9. The move adds what the earlier version saved to the end of each chat's branch.

# What the move does

`scripts/move-old-messages.ts` calls `moveOldMessages` (`src/lib/db/moveOldMessages.ts`). A message is old if no [run](/data/run.md) wrote it and it is not a run's question.

* **`parentId`**: each old message follows the one before it, in the order of their ids, which is the order the new version uses. If the chat has a `leafId`, old messages after it are added to the end of that branch and `leafId` moves on with them.
* **`leafId` stays empty** in a chat the new version has not touched. Empty means "the newest message", so the next question also follows messages that the earlier version saves after the move.
* **A question that skipped an old message**, which was being saved at that moment, is put behind it. Where there are already branches, or the message came between a question and its answer, nothing is rearranged: the message is linked beside the branch on screen and counted.
* **Sources** leave the text only if the list is, to the last character, as the app writes it. Any other list stays in the text and is counted. A person's own text is never changed.
* It does not change `context`, the dates or the order of the chats, or a Private chat's 24 hours. A chat with a reply being made waits for the next time.
* Each chat is one transaction that locks the chat before its messages, as saving and deleting do. It prints counts and the host's name only.

Measured on a laptop with the database on the same machine, 200,000 messages in 10,000 chats: counting 10 seconds, moving 42 seconds, moving again 1.2 seconds. Over a network each changed chat takes about five round trips, so expect a second or more for each chat if the database is far away.

# What was rehearsed

On 2026-12-25, on a local Postgres 18 filled as the earlier version fills it: steps 2 (with a cancelled migration and its recovery), 3, 5, 6 and 9, and steps 1 and 2 of going back, with messages saved by the earlier version's database client in between. **Not rehearsed:** the backup and restoring it (step 1), and everything done in Neon, Vercel and GitHub (steps 4, 7 and 8, and the rollback). What this page says about Vercel and Neon comes from their documentation, read on 2026-12-25. The move was not measured against Neon.

[^neon-pooling]: Neon, "Connection pooling", read on 2026-12-25.
[^neon-roles]: Neon, "Roles", read on 2026-12-25.
[^neon-backups]: Neon, "Backups", read on 2026-12-25.
[^neon-restore]: Neon, "Instant restore", read on 2026-12-25.
[^vercel-variables]: Vercel, "Environment variables", read on 2026-12-25.
[^vercel-logs]: Vercel, "Runtime logs", read on 2026-12-25.
[^vercel-rollback]: Vercel, "Instant Rollback", read on 2026-12-25.

Related: [environment](/operations/environment.md), [message](/data/message.md), [chat](/data/chat.md).
