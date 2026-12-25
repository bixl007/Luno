# Data

PostgreSQL through Prisma; schema in `prisma/schema.prisma`, client generated to `src/generated/prisma` (git-ignored, created by `prisma generate`).

* [User](user.md) - A Clerk user, plus the synthetic `luno-ai` assistant.
* [Chat](chat.md) - One conversation, with a stored text history.
* [Message](message.md) - One message in a chat.
* [Chat context](chat-context.md) - The text history sent back to the model.
* [Run](run.md) - One reply being made, with its steps and its event log.
* [File](file.md) - A file sent with a message.
* [Memory](memory.md) - A fact a person asked Luno to remember.
* [SendKey](send-key.md) - The keys of recent sends.
* [Usage](usage.md) - Allowances used per day.
