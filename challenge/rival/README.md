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

The tests need a Postgres database too. They only add chats of their own; the crash tests use a schema of their own and remove it.

```
DATABASE_URL=postgresql://user:password@127.0.0.1:5432/chatbot npm test
npm run typecheck
```

## How it works

| File | What it does |
|---|---|
| `server.ts` | The HTTP server. `createApp({ db, callModel })` makes one, which is how the tests give it another model. |
| `model.ts` | `callModel(messages, onToken, signal)`, the one function that every call to a model goes through. |
| `db.ts`, `schema.sql` | The queries and the tables: `chats`, `messages` and `replies` (how far the reply to each question is). |
| `public/chat.js` | `ChatClient`, one open chat as the page shows it. |
| `public/index.html` | The page around it. |

Sending a message saves it, asks the model with the whole conversation, streams the reply to the page and saves the reply when it is finished.

A reply survives these:

- **The page is loaded again, or the connection breaks.** The server goes on writing. The page asks for the reply again and shows what is written so far and then the rest. It also notices a connection that has gone silent, after 10 seconds. A question that may not have arrived is sent again with the same `key`, so it is asked only once.
- **The server crashes.** The server that writes a reply notes that in the database twice a second. If the notes stop for 5 seconds, the reply is written again from the beginning, by the same server once it is back or by another one. Something has to start a crashed server again: `npm start` does not do that by itself.
- **Several servers run on one database.** One of them writes a reply, and all of them can show it. If it was only stuck and wakes up after another took over, its version is not saved.

A model may word the second attempt differently, and it is a second call to the model. A reply that was cut off is given up after 5 attempts in all, which includes attempts at which the model fails. The page tries for a minute to reach a server; after that it shows an error, and loading it again later shows the reply.

| Request | Answer |
|---|---|
| `POST /api/chats` | `{ "id": 1 }` |
| `GET /api/chats/1/messages` | The saved messages, oldest first, each reply below its question: `[{ "id", "role", "content" }]` |
| `POST /api/chats/1/messages` with `{ "content": "Hi" }`, and a `"key"` if you may have to send it again | One JSON object per line: `{ "type": "token", "text" }` for each piece of the reply (an empty one only shows that the connection works), then `{ "type": "done", "message" }` or `{ "type": "error", "message" }`. The `Question-Id` header is the id of the saved question. |
| `GET /api/replies/7` | The reply to question 7 in the same form, with what is written so far as the first piece. 404 if there is none. |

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

`messages` is what is on the screen (`{ role, content }`), `busy` is true while a reply is being written (also after `open`, which does not wait for it), and `error` is the message shown when something failed.
