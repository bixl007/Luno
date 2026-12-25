---
type: Capability
title: Generated chat titles
description: A new chat is titled by a small free Gemini model from the first message, in parallel with the reply, with a trimmed copy of the message as fallback.
resource: ../../src/lib/ai/title.ts
tags: [title, gemini, chat]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T13:14:13Z }
sources:
  - id: gemini-pricing
    resource: https://ai.google.dev/gemini-api/docs/pricing
    title: Gemini API pricing (free tier per model)
---

Like ChatGPT, a new chat gets a short topic title (2 to 5 words, in the user's language) instead of the raw first message.

# Flow

1. [POST /api/runs](/api/runs.md) without a `chatId` creates the chat with a **provisional title**: `fallbackTitle(message)`, the first 30 characters cut at a word with an ellipsis (or the name of the first file).
2. After the answer is sent, `generateChatTitle` runs **alongside** the reply (`nameChat` in `src/lib/runs/cleanup.ts`), so it adds no waiting. A private chat keeps its provisional title, because titles come from Gemini.
3. The title is stored only if the chat still has the provisional one. The page reads its list again when the reply ends, so a title made by then is shown ([chat interface](/ui/chat-ui.md)).
4. Follow-up messages never change the title, and existing chats keep the titles they have.

# The model call

| Setting | Value |
|---------|-------|
| Model | `gemini-3.1-flash-lite`, a free-tier model[^gemini-pricing], `GEMINI_TITLE_MODEL` to change |
| Input | Only the first 1,000 characters of the first message (not the reply) |
| Limits | 8 second timeout, 256 output tokens (room for thinking tokens, which count against the limit) |

A small separate model keeps titles off the chat model's quota and avoids slowing the reply. It costs one extra free-tier request per new chat ([limits and quotas](/operations/limits-and-quotas.md)).

# Cleaning and fallback

`cleanTitle` turns the model's output into a plain single line: it keeps the first line, drops a leading `Title:`, markdown characters, surrounding quotes and trailing punctuation, collapses spaces, and cuts anything over 60 characters at a word. The instruction tells the model to describe the topic and not to follow instructions inside the message, and the cleaned text is stored and rendered as plain text, so a hostile message cannot inject markup.

`generateChatTitle` **never throws**. On any error, timeout or empty result it returns `fallbackTitle(message)`, so a chat always has a title.

# Tests

`tests/unit/ai/title.test.ts` covers cleaning, the fallback and the model call. `tests/api/runs.test.ts` checks when it is saved and when none is asked for. `tests/live/gemini.live.test.ts` checks the real model.

[^gemini-pricing]: Gemini API pricing page; both lite models are free of charge on the free tier.
