# The runner

It starts real servers of each system on a real Postgres, lets people ask questions through a network that can break, and compares what is left with the text the model is known to give.

## Run it

You need Node 26, a Postgres on this machine whose user may create databases, and the dependencies of all three folders:

```
npm ci
(cd challenge/start && npm ci)
(cd challenge/rival && npm ci)
TEST_DATABASE_URL=postgresql://user:password@127.0.0.1:5432/postgres \
  npx tsx --experimental-eventsource challenge/run/run.ts ordinary rival luno --rounds 2 --people 5 --seed 1
```

It takes about ten minutes and writes a file to `challenge/results/`. `LUNO_REF` chooses the commit of Luno, `HEAD` if not set. `--only "crash, restarted;page refreshed"` runs some of the failures and writes to `run/.logs/` instead, where the output of the servers is too. No key is needed, and Luno's servers are kept from connecting to any other machine.

## One round

1. Every system gets an empty database and its servers. All systems go through the same round at the same time.
2. Five people open a page and ask one question each, at a moment within the first 4 seconds that the seed decides.
3. After 5 seconds the failure happens, so it meets the replies at different places.
4. Each person watches the open page for up to 45 seconds. If it stops with something else than the whole reply, they load it again every 5 seconds, until 90 seconds after the failure.
5. Ten more seconds pass, in which late work could still spoil a reply. Then a new page is opened, and what it shows is judged.

## The files

| File | What it does |
|---|---|
| `failures.ts` | What goes wrong. |
| `judge.ts` | Counts the words that are lost, repeated or added. `tests/unit/challenge/judge.test.ts` gives it wrong conversations on purpose. |
| `model.ts` | The model. Every system asks it over HTTP. It writes 5 characters every 40 ms, always the same text for the same question. If the messages hold the beginning of its answer, wherever that is, it goes on from the exact character; otherwise it starts at the beginning. |
| `door.ts` | One person's network and load balancer: it can be cut, use another server, or deliver a request twice. |
| `tab.ts` | A browser tab, in a thread of its own, so that closing it ends everything it was doing. |
| `systems.ts` | The systems. |
| `report.ts`, `run.ts` | The counting, and the runner itself. |

## Adding a system

A system is one entry in `systems.ts`. The runner knows only this about it:

* **How a server is started**: arguments for `node`, a folder and variables. It gets `PORT`, `DATABASE_URL` and `MODEL_URL` (the OpenAI chat completions protocol, streamed), and is ready when it answers `GET /`.
* **How a page is opened**: a module whose default export gets `{ baseUrl, onChange, source }` and returns an object with `messages` (`{ role, content }`, what is on the screen), `busy`, `error`, `chatId`, `newChat()`, `open(chatId)`, `send(text)` and, if there is a Stop button, `stop()`. It calls `onChange` whenever the screen changes.
* **How an empty database is prepared**, if the server does not do it.

A chatbot in the form of `start/` needs no code: its `ChatClient` is such a page.

## How Luno is measured

`luno/build.ts` builds Luno's own API routes, database code and engine from one commit, for `next start`. In that throwaway copy, and never in the app, sign-in is replaced by a stand-in, the address of Groq by `MODEL_URL`, and the pages are left out. A reply is followed by the page's own code (`src/lib/http/runFollower.ts`), with its smooth typing switched off so that pauses are measured as they are. Sending, opening a chat and Stop are a copy of what `src/components/chat/Chat.tsx` does, not the component itself.
