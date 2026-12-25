# API

All routes live under `src/app/api/` and set `maxDuration = 60` where they call the model.

* [/api/chat](chat.md) - List, create (optionally with a first message) and delete chats.
* [/api/message](message.md) - List a chat's messages and send a new one.
* [/api/preferences](preferences.md) - Read and save profile and personalisation settings.
* [/api/account](account.md) - Delete the signed-in user's data and account.
* [/api/webhooks/clerk](clerk-webhook.md) - Mirrors new and deleted Clerk users in the database.
