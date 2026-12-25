# API

All routes live under `src/app/api/`, are wrapped in `route()` from `src/lib/http/route.ts` (anything thrown is logged by `errorSummary` and answered with a plain `500`), read JSON bodies with `readBody` (a body that is not an object, or holds text Postgres cannot store: a null character or half a surrogate pair, is a `400`) and ids with `readId` (an id no row can have is a `400`), and set `maxDuration = 300` where a run is worked on (`/api/runs`).

* [/api/runs](runs.md) - Send a message as a run, follow its events, stop it.
* [Crash Lab](lab.md) - The public page `/lab` and its routes, on a server of its own.
* [/api/chat](chat.md) - List, create (optionally with a first message) and delete chats.
* [/api/message](message.md) - List a chat's messages and send a new one.
* [/api/preferences](preferences.md) - Read and save profile and personalisation settings.
* [/api/account](account.md) - Delete the signed-in user's data and account.
* [/api/account/export](account-export.md) - Download everything the signed-in user has saved.
* [/api/memories](memories.md) - List and delete what a person asked Luno to remember.
* [/api/webhooks/clerk](clerk-webhook.md) - Mirrors new and deleted Clerk users in the database.
