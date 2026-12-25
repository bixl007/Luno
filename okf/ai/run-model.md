---
type: Process
title: Models in a run
description: How one step of a run is written, what history, files and tool results the model gets, how a half-written answer is continued, and what a private chat may reach.
resource: ../../src/lib/ai/model.ts
tags: [models, runs, history, tools, private]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:32:56Z }
---

`src/lib/ai/model.ts`, `history.ts` and `tools.ts` give Luno's models and tools the shape of `src/lib/engine/types.ts`. No route uses them yet; replies still come from the [reply loop](/ai/reply-loop.md).

| Export | What it is |
|--------|------------|
| `createModel({ db })` | `Model`: writes one step, or rejects |
| `createTools({ db })` | The tools below |
| `createOpening({ db })` | No calls: nothing is looked up before the model's first turn |
| `maxToolRounds(run, steps)` | Model turns that may ask for tools, counting those that did: 2 on Gemini, 1 on the other providers, 4 in research mode, 0 in a private chat |
| `finish(run, steps, text)` | The sources to save with the answer, [checked](/ai/citations.md) |
| `removeSource(steps, n)` | The steps as if source `n` had never been found, or `null` |
| `describeFailure(error)` | The friendly text for a failed reply |

# Tools

| Tool | Effect | What it does |
|---|---|---|
| `web_search` | read | [Web search](/ai/web-search.md), with words the model writes from the whole conversation |
| `open_page` | read | Up to 8,000 characters of one page, through the shared page helper. **Only addresses the person wrote in this chat, or that a search found for this or an earlier answer**, and always the address as it was written or found, so that a page cannot make the model send something out in one |
| `place_conditions` | read | [Time and weather](/ai/place-conditions.md) |
| `remember` | own-data | Hands one fact of at most 300 characters to the engine, which saves the [memory](/data/memory.md) |
| `run_python` | browser | Declared here, run by the person's browser. Only what it prints reaches the model, not its images |

* **Fresh facts**: when [`needsFreshData`](/ai/auto-search.md) matches, the first turn has to call one of the first three (`ANY` on Gemini, `required` on the others). The person's message itself is not searched.
* **Research mode** (`mode: "research"`) runs on Gemini only, whatever model was picked, with 4 rounds of 2 calls, so 8 searches and pages at most, and starts with a lookup.
* **Numbers**: results reach the model with the numbers of [numberSources](/ai/citations.md). Citations in earlier answers are taken out of the history, because their numbers mean other pages.
* **Memory**: at most 100 facts are kept, and the newest of them (6,000 characters) are part of the system prompt. With the setting `memory` off, neither they nor `remember` are there.

# What the model is sent

* **History** (`loadHistory`): the messages from the question back along `parentId`, only in the same chat and only if the chat is the run's owner's. User and assistant turns are separate. Whole messages are kept, newest first, up to 12,000 characters; if the message just before the question is longer than that by itself, its end is kept. When something is left out, the first turn says so. Turns of the same role in a row are joined, and the first turn is always the user's, because some providers refuse anything else.
* **Files**: those of the last 3 turns that had any, the question included, newest first up to 3 MB, each with its own turn. They come from [File](/data/file.md) through the file ids in the turn's [run](/data/run.md), and must belong to the run's owner and chat. Earlier turns also name their files. A file whose turn was left out goes with the first turn.
* **Tool results**: the model that asked gets its own turn back unchanged (Gemini signatures ride on its parts) with one answer per call. Any other model, and a copied turn whose calls were changed, gets the results as notes in the question, labelled as untrusted. Only the first 2 calls of a turn run; the others are answered with an error.

# Which model answers

The order is as in the [reply loop](/ai/reply-loop.md): the picked model, or on Auto the fast provider and then the Gemini chain with [failover and hedging](/ai/failover.md). After a tool turn the model that asked goes first; if it fails, the others answer from notes without tools. If the person picked one Gemini model and it answers `429` after a tool turn, it is not asked again. The fast providers are skipped when a turn has a file they cannot read or more than 3 images, and get at most the 3 newest images of the conversation. Groq is also skipped when a request is surely over the 8,000 tokens its free plan accepts. A request refused with `400` is sent once more: after a tool turn with the results as notes, otherwise with only the question. An answer the provider stops for its content is not tried elsewhere, and the reply says that the provider declined. Once text was passed on, no other model starts over: the call rejects.

# Continuing

When a step already has text, the model gets the conversation, that text as its own turn, and a closing user turn that asks it to go on from the exact point. The closing turn is needed because current Gemini models refuse a conversation that ends with the model's turn. Only the new text is returned.

# Private chats

A run with `isPrivate` asks Groq and nothing else, whatever model was picked: no Gemini, no OpenRouter, no tools, no automatic search and no fallback. Its [system prompt](/ai/system-prompt.md) says that it cannot look things up. A request is kept within Groq's 8,000 tokens (counted with care: 3 bytes a token, every digit a token, 2,048 an image) by leaving out older files first and then older turns. If Groq still answers `413`, it is asked once more with only the question and its own files. If Groq has no key, fails, cannot read the question's own files, or the question alone is too large, the reply says which. Whoever makes [titles](/ai/chat-title.md) must skip private chats: titles come from Gemini.

# Tests

`tests/unit/ai/model.test.ts`, `history.test.ts`, `tools.test.ts` and `transport.test.ts`. The private tests record the host of every request. How well real models continue a half-written answer has not been tested.
