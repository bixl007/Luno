# The three-prompt challenge

Can an AI coding tool make a chatbot survive crashes in three prompts, and does Luno's engine do better? We asked, and then put three systems through the same failures:

| System | What it is |
|---|---|
| **ordinary** | [`start/`](start/): a small chatbot that saves the reply when it is finished |
| **rival** | [`rival/`](rival/): the same chatbot after an AI coding agent got the three prompts in [prompts.md](prompts.md) |
| **luno** | Luno's own API routes, engine and reply-following code |

## The result

**The rival did as well as Luno.** Neither lost, repeated or left unfinished a single reply in these failures, and in both the open page recovered by itself. The rival's median pause was shorter than Luno's after both crashes (7.7 and 7.4 seconds against 8.1 and 9.1), because it waits 5 seconds before another server takes over and Luno waits 8. It was also a little shorter for a frozen server and a lost connection, and the rival's text came in smaller gaps when nothing went wrong. Luno's worst pause after a page refresh was shorter (0.5 against 0.9). The rival also handled two failures the prompts never named: a frozen server, and the same message arriving twice. The ordinary chatbot lost every reply whose server was killed, and answered twice when a message arrived twice.

Measured on 2026-12-25 with Luno at commit `112fda0`, runner at commit `7f4f4bf`, seed 1, 10 replies for each failure and system. All numbers, including every single reply, are in [`results/2026-12-25T1507.json`](results/2026-12-25T1507.json).

| Failure | System | Replies | Complete at the end | …without loading the page again | Text lost | Text repeated | Never finished | Longest pause, median / worst (s) | Model calls |
|---|---|---|---|---|---|---|---|---|---|
| none | ordinary | 10 | 10 | 10 | 0 | 0 | 0 | 0.1 / 0.1 | 10 |
| none | rival | 10 | 10 | 10 | 0 | 0 | 0 | 0.1 / 0.1 | 10 |
| none | luno | 10 | 10 | 10 | 0 | 0 | 0 | 0.3 / 0.4 | 10 |
| crash, restarted | ordinary | 10 | 0 | 0 | 10 | 0 | 10 | – / – | 10 |
| crash, restarted | rival | 10 | 10 | 10 | 0 | 0 | 0 | 7.7 / 9.8 | 20 |
| crash, restarted | luno | 10 | 10 | 10 | 0 | 0 | 0 | 8.1 / 10.2 | 20 |
| crash, second server | ordinary | 10 | 0 | 0 | 10 | 0 | 10 | – / – | 10 |
| crash, second server | rival | 10 | 10 | 10 | 0 | 0 | 0 | 7.4 / 9.1 | 20 |
| crash, second server | luno | 10 | 10 | 10 | 0 | 0 | 0 | 9.1 / 10.2 | 20 |
| connection lost | ordinary | 10 | 10 | 0 | 0 | 0 | 0 | 7.1 / 7.4 | 10 |
| connection lost | rival | 10 | 10 | 10 | 0 | 0 | 0 | 1.0 / 1.0 | 10 |
| connection lost | luno | 10 | 10 | 10 | 0 | 0 | 0 | 1.1 / 1.2 | 10 |
| page refreshed | ordinary | 10 | 10 | 0 | 0 | 0 | 0 | 5.0 / 7.6 | 10 |
| page refreshed | rival | 10 | 10 | 10 | 0 | 0 | 0 | 0.5 / 0.9 | 10 |
| page refreshed | luno | 10 | 10 | 10 | 0 | 0 | 0 | 0.5 / 0.5 | 10 |
| server frozen | ordinary | 10 | 10 | 0 | 0 | 0 | 0 | 48.9 / 48.9 | 10 |
| server frozen | rival | 10 | 10 | 10 | 0 | 0 | 0 | 7.7 / 9.7 | 20 |
| server frozen | luno | 10 | 10 | 10 | 0 | 0 | 0 | 7.9 / 10.2 | 20 |
| sent twice | ordinary | 10 | 0 | 10 | 0 | 10 | 0 | 0.1 / 0.1 | 20 |
| sent twice | rival | 10 | 10 | 10 | 0 | 0 | 0 | 0.0 / 0.1 | 10 |
| sent twice | luno | 10 | 10 | 10 | 0 | 0 | 0 | 0.4 / 0.4 | 10 |
| stop pressed | luno | 10 | 10 | 10 | 0 | 2 | 0 | – / – | 10 |

How to read it:

* **Complete at the end**: somebody who opens the chat at the very end sees the question once and the whole reply once, word for word. For a pressed Stop it means that the text stayed as it was, a true beginning of the reply.
* **Without loading the page again**: the page that was open got there by itself.
* **Longest pause**: the longest time without new text after the failure. A dash means that the reply never got to its end.
* **Stop** exists only in Luno, so the others have no row and nothing is held against them.
* The 2 under "text repeated" for Stop are not repeated text. All ten stopped replies were exact beginnings of the answer. The word counter takes a word that was cut at the end for another word of the answer if it happens to look like one, as "candle" from "candles" would. The count is left as the runner wrote it.

## The failures

| Failure | What happens | Named in |
|---|---|---|
| crash, restarted | The only server is killed (`SIGKILL`) and starts again after 1 second | prompt 1 |
| crash, second server | One of two servers is killed and stays away | prompt 2 |
| connection lost | The browser is offline for 1 second and then reaches the other server | prompt 2 |
| page refreshed | The page is loaded again and reaches the other server | prompt 2 |
| server frozen | One of two servers stands still (`SIGSTOP`) for 45 seconds and then goes on | **no prompt** |
| sent twice | The network delivers the message a second time, to the other server | **no prompt** |
| stop pressed | The person presses Stop | **no prompt** |

## How it was kept fair

* The prompts were committed before anything was built, and the failures, the judge and the way each system is driven before anyone who wrote them had looked at the rival. Nothing was changed afterwards. A short trial with 2 replies each came before the published run and is not part of it.
* The rival's agent got `start/` and the prompts one at a time, in a folder and a database of its own. Its code is published unedited. The agent was Claude Opus 5.6 in Claude Code, the same model that wrote most of Luno.
* **It was not perfectly shut off from Luno.** Besides the prompts it got practical notes (its folder, its database, no other network requests, decide for itself). The tool also loaded this repository's `CLAUDE.md`, which does not describe the engine, the titles of five recent commits, two of which mention a crashed worker or a run engine, and messages about progress from Luno's owner, none of which describe the design. It was told not to use anything about Luno, and it opened no file outside its own folder. We cannot rule out that this helped it a little.
* All three ran at the same time on the same machine, with the same seeds, the same model and the same judge, which is plain code that knows the right text.
* The people who made Luno also wrote the ordinary chatbot, the failures and the runner.

## What this does not show

* **How it feels when a reply is written again.** After a crash the rival starts the reply from the beginning, so the text on the screen is replaced; Luno goes on from the text it saved. We read this in the code and did not measure it. Our model gives the same words every time, which hides that a real one may word the second attempt differently.
* **How well a real model continues.** Our model goes on from the exact character. That is the best case for Luno, which depends on it.
* **Rare bugs.** With 10 replies, no failure seen still allows a real failure rate of up to about 26 % (95 % confidence). The pauses are from one laptop.
* **Other failures**: a database that fails, crashes again and again, several questions in one chat, files, or web search.
* **Replies that use tools.** The replies here are plain text. The measured commit of Luno had a bug that this comparison could not see and our crash simulator found: a reply could fail when the model asked for Python and another tool in the same turn. It was fixed afterwards.
* **Hosting.** Everything ran as normal servers on one machine. The rival looks for cut-off replies from a loop in a server that is always on; how it would do on a host that starts functions per request was not tried. Neither was Luno on its real host here.
* **The whole Luno app.** Sign-in was a stand-in, and sending, opening and Stop are a copy of what the page does. [run/README.md](run/README.md) says exactly what was replaced.
* **What another AI tool, or the same one on another day, would build.** This is one attempt.

[run/README.md](run/README.md) explains how to run it and how to add a system.
