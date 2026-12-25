---
type: Playbook
title: Answer quality check
description: 100 questions in 10 areas that a person runs and marks by hand, with a runner that keeps to a daily limit and resumes.
resource: ../../quality
tags: [testing, quality, quotas]
status: stable
generated: { by: claude-code/claude-sonnet-5-6, at: 2026-12-25T14:24:29Z }
---

`quality/questions.json` holds 10 questions in each of: current events, coding, maths, writing, science, documents, images, planning, Hinglish, and questions with no reliable answer. Each has a checklist of yes/no points. Their files are in `quality/files/`. It is not part of `npm test` or CI: it spends real quota.

# Running it

1. Export the keys in the shell: `BOT_API`, and `GROQ_API_KEY` or `OPENROUTER_API_KEY` if used. No `.env` file is read.
2. `npm run quality -- --limit gemini=40,groq=40` prints what would be asked and how many requests that takes. Nothing is sent.
3. Add `--yes` to ask. Run the same command again on later days until nothing is left.
4. `npm run quality -- mark` shows each answer and asks about each point.
5. `npm run quality -- summary` gives scores by area and names those under 70%.

Options: `--model <id>` (default Auto) and `--pause <seconds>` (default 30).

# How it works

`quality/runner.ts` asks each question as a normal, non-private chat through [the engine](/engine/index.md), [the models in a run](/ai/run-model.md), the tools and the prompt, on a database in memory (PGlite, the same helper the tests use). No Luno database, Clerk or server is needed. [/api/runs](/api/runs.md) uses the same parts, but the page still sends through the older [models in a run](/ai/run-model.md), so results here are not yet a measure of what the page shows.

* `--limit` is the most requests a day to each AI provider (days are UTC). Every one is counted before it is sent, including retries, hedges and the Gemini search fallback. When one would pass the limit it is not sent, the answer being made is thrown away and the pass stops. Free web searches and weather lookups are not counted.
* Each answer is saved at once to `quality/results/results.json` (git-ignored) with its model, sources, tools that failed, time and commit. A later start asks only what has no answer, or whose question changed.
* A failed reply is not saved and goes to the back of the queue. Three failures in a row stop the pass.
* A score counts only points a person marked. An answer left half marked counts as unmarked.

The free plans allow few tokens a minute and a day, so one pass is likely to take several days. When the first provider fails, the next one answers: the model saved with each answer says which did.

Related: [testing](/operations/testing.md), [limits and quotas](/operations/limits-and-quotas.md).
