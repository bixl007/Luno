---
type: UI Component
title: Privacy page
description: Public page that says in plain words what Luno saves, which services receive it, and how to download or delete it.
resource: ../../src/app/privacy/page.tsx
tags: [ui, privacy]
status: draft
sources:
  - id: gemini-terms
    resource: https://ai.google.dev/gemini-api/terms
    title: Gemini API additional terms of service
  - id: groq-data
    resource: https://console.groq.com/docs/your-data
    title: Your data in GroqCloud
  - id: groq-agreement
    resource: https://console.groq.com/docs/legal/services-agreement
    title: Groq services agreement
  - id: openrouter-privacy
    resource: https://openrouter.ai/docs/features/privacy-and-logging
    title: OpenRouter privacy and logging
  - id: neon-plans
    resource: https://neon.com/docs/introduction/plans
    title: Neon plans
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T13:09:28Z }
---

`/privacy` is linked from the landing page footer, the settings dialog and the note under the file button (`src/components/chat/FileNote.tsx`). It has to be true: change it, and the date at its top, in the same change that adds a service, sends something new to one, or saves something new. `tests/unit/lib/privacy.test.ts` fails if a service is not named; it cannot check the rest.

It already describes stored files, private chats and stored runs, which the app does not have yet.

What the page says about others was read on 2026-12-25: Google on the free Gemini API[^gemini-terms], Groq on keeping[^groq-data] and training[^groq-agreement], OpenRouter[^openrouter-privacy], and Neon's 6 hours of history on the free plan[^neon-plans].

[^gemini-terms]: Gemini API terms, "Unpaid services".
[^groq-data]: Groq, "Your data".
[^groq-agreement]: Groq services agreement, section 4.2.
[^openrouter-privacy]: OpenRouter, "Privacy and logging".
[^neon-plans]: Neon, "Plans".
