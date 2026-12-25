---
type: Runbook
title: One-minute video
description: Script and shot list for a one-minute screen recording of the Crash Lab, with what to check before recording and what not to claim.
resource: ../src/components/lab/Lab.tsx
tags: [lab, video, demo]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:53:13Z }
---

One idea: the server dies, the answer does not. Everything on screen is the [Crash Lab](/api/lab.md) on a laptop.

# Before recording

1. Start the Lab as in [running it](/operations/crash-lab.md), without AI keys, so that every take has the same text:
   ```bash
   BOT_API= GROQ_API_KEY= OPENROUTER_API_KEY= LAB_DATABASE_URL="postgresql://USER:PASSWORD@localhost:5432/luno_lab" npm run lab
   ```
2. Clear the terminal after it has started, so that the command and the password in it are not in the picture.
3. Browser at http://localhost:4000/lab, about 1280 px wide, so that the answer and its log stand side by side. Close other tabs, bookmarks and notifications.
4. A small terminal window below or beside the browser, large type. It prints a line when a server process ends and when the next one starts.
5. Do one full rehearsal. A prepared answer takes about 25 seconds to write, plus about 8 for the recovery.

# Shots

Shots 2 to 5 are **one take without a cut**, and never sped up: the wait is the proof.

| Time | On screen | Say |
|------|-----------|-----|
| 0:00 to 0:06 | 1. Top of the page: "Crash the server. Keep the answer." | "If a server crashes while an AI is writing, the answer is usually gone. I built Luno so that it isn't." |
| 0:06 to 0:14 | 2. Click "Why is the sky blue at noon and red at sunset?". The text grows on the left, the log on the right | "On the left, the answer. On the right, its log in Postgres. Every piece is saved there before I see it." |
| 0:14 to 0:18 | 3. Press the red "Crash the server" button. The terminal prints that the process ended | "Now I end the server process that is writing it. For real." |
| 0:18 to 0:27 | 4. The text stands still, the stopwatch runs | "That process held a claim on this answer for eight seconds. It can't renew it any more, so the claim runs out, and another process may take over." |
| 0:27 to 0:44 | 5. The takeover appears in the log, "Written by process" shows a second name, the text goes on to the end. Point at the seconds, then at "Identical" | "There it is. It read what was saved and is writing the rest. If the old one woke up now, the database would refuse its writes. And the saved answer is identical to the log." |
| 0:44 to 0:54 | 6. A card with the text below | "I did this forty-three times on my laptop. All forty-three answers were finished, about eight seconds after each crash." |
| 0:54 to 1:00 | 7. The first screen of the readme on GitHub | "The code, and the command to try it yourself, are in the readme." |

Card for shot 6:

> 43 crashes, 43 recoveries
> 8.0 to 8.3 seconds to the next text
> 33 real process exits, 10 workers that just stop. Measured on a laptop, with stand-in text.

# Keep it true

* Leave the label "Stand-in text, real crash and recovery" in the picture. Do not say that an AI wrote this text.
* Say "on my laptop". Vercel, real AI models and real users were not tested.
* Do not say that Luno survives more than what an AI tool builds in three prompts. In our comparison (`challenge/README.md`) both survived everything.
* If a take fails, find out why before recording again, and do not cut two takes together.
* Press the button while a good part of the text is still missing. Near the end there may be nothing left to write, and the page says so.
* Without a voice, use the "Say" column as subtitles, shortened.
