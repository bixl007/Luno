# Small chatbot

A chatbot with one Node server, a Postgres database and a page. You write a message, the reply appears word by word, and the conversation is saved.

## Run it

You need Node 26 or newer (it runs the TypeScript files directly) and an empty Postgres database. The tables are created at the first start.

```
npm install
DATABASE_URL=postgresql://user:password@127.0.0.1:5432/chatbot npm start
```

Open http://127.0.0.1:3000.

| Variable | What it is |
|---|---|
| `DATABASE_URL` | The Postgres database. Required. |
| `PORT` | The port of the server, 3000 if not set. |
| `MODEL_URL` | A chat completions address that speaks the OpenAI protocol with streaming, for example `https://example.com/v1/chat/completions`. Without it a built-in demo model answers, so you can try everything without a key. |
| `MODEL_API_KEY`, `MODEL_NAME` | The key and the model name to send to that address. |

## Test it

The tests need a Postgres database too. They only add chats of their own.

```
DATABASE_URL=postgresql://user:password@127.0.0.1:5432/chatbot npm test
npm run typecheck
```

## How it works

| File | What it does |
|---|---|
| `server.ts` | The HTTP server. `createApp({ db, callModel })` makes one, which is how the tests give it another model. |
| `model.ts` | `callModel(messages, onToken, signal)`, the one function that every call to a model goes through. |
| `db.ts`, `schema.sql` | The queries and the tables: `chats` and `messages`. |
| `public/chat.js` | `ChatClient`, one open chat as the page shows it. |
| `public/index.html` | The page around it. |

Sending a message saves it, asks the model with the whole conversation, streams the reply to the page and saves the reply when it is finished.

| Request | Answer |
|---|---|
| `POST /api/chats` | `{ "id": 1 }` |
| `GET /api/chats/1/messages` | The saved messages, oldest first: `[{ "id", "role", "content" }]` |
| `POST /api/chats/1/messages` with `{ "content": "Hi" }` | One JSON object per line: `{ "type": "token", "text" }` for each piece of the reply, then `{ "type": "done", "message" }` or `{ "type": "error", "message" }` |

## Use it from a program

`ChatClient` does not touch the page, so scripts use it as well. They rely on the names below and on starting the server with `node server.ts` and the variables above, so please keep those working.

```js
import { ChatClient } from "./public/chat.js";

const chat = new ChatClient({ baseUrl: "http://127.0.0.1:3000", onChange: () => console.log(chat.messages) });
const id = await chat.newChat();
await chat.send("Hello"); // ends when the reply is finished or has failed

const again = new ChatClient({ baseUrl: "http://127.0.0.1:3000" });
await again.open(id); // what somebody sees who loads the page
console.log(again.messages, again.busy, again.error);
```

`messages` is what is on the screen (`{ role, content }`), `busy` is true while a reply is being written, and `error` is the message shown when something failed.
