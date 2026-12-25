---
okf_version: "0.2"
---

# Luno knowledge bundle

An [Open Knowledge Format](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md) (v0.2) description of this repository, for people and AI agents. Start with the overview, then follow links. Check conformance with `npm run okf:check`.

# Start here

* [Luno overview](overview.md) - What the app is, its stack and a map of the repo.
* [Request flow](request-flow.md) - What happens, step by step, when a user sends a chat message.
* [Worker](engine/worker.md) - How a reply goes on after the server writing it crashed.
* [Crash Lab](api/lab.md) - The page where a visitor crashes the server, and [how to run it](operations/crash-lab.md).
* [Authentication](auth.md) - Clerk sign-in, route protection and the user-sync webhook.

# Areas

* [AI](ai/) - Models, system prompt, tools and web search.
* [Engine](engine/) - Replies as runs in the database that any server process can continue.
* [API](api/) - The HTTP endpoints.
* [Data](data/) - Prisma models: chats, messages, runs, files, memories and usage.
* [UI](ui/) - Chat interface, landing page, privacy page and design system.
* [Operations](operations/) - Environment variables, development, testing, going live, the Crash Lab, limits and quotas.

# Decisions

* [Gemini model and search choice](decisions/gemini-model-and-search.md) - Why the chat model and the search model differ.

# Showing it

* [One-minute video](video-script.md) - Script and shot list for a recording of the Crash Lab.
