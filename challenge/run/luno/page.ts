// Luno's chat page without the drawing. Following a reply is the page's own code (`RunFollower`); sending, opening and
// stopping do what src/components/chat/Chat.tsx does.
import { randomUUID } from "node:crypto";
import type { Message } from "../judge";
import type { OpenPage } from "../systems";

type Shown = Message & { id?: number };

const openPage: OpenPage = async ({ baseUrl, onChange, source }) => {
  const { RunFollower } = await import(source);
  let messages: Shown[] = [];
  let live: string | null = null;
  let chatId: number | null = null;
  let runId: string | null = null;
  let error: string | null = null;
  let busy = false;
  let follower: { close(): void } | undefined;

  function follow(id: string | null) {
    follower?.close();
    runId = id;
    busy = id !== null;
    live = id === null ? null : "";
    if (id === null) return onChange();
    follower = new RunFollower(id, {
      open: (path: string) => new EventSource(baseUrl + path),
      check: async (path: string) => {
        const done = new AbortController();
        const timer = setTimeout(() => done.abort(), 10_000);
        try {
          return (await fetch(baseUrl + path, { signal: done.signal })).status;
        } catch {
          return 0;
        } finally {
          clearTimeout(timer);
          done.abort();
        }
      },
      refreshSignIn: async () => {},
      steady: false, // as with "reduce motion": the text is shown when it arrives, so that pauses are measured as they are
      onView(view: { text: string }) {
        live = view.text;
        onChange();
      },
      onEnd(end: { message: Shown }) {
        if (!messages.some(({ id }) => id === end.message.id)) messages = [...messages, end.message];
        follow(null);
      },
      onGone: () => void page.open(chatId),
    });
    onChange();
  }

  const page = {
    get messages() {
      return live ? [...messages, { role: "assistant", content: live }] : messages;
    },
    get busy() {
      return busy;
    },
    get error() {
      return error;
    },
    get chatId() {
      return chatId;
    },
    async newChat() {}, // the first message makes the chat
    async open(id: number | null) {
      chatId = id;
      const res = await fetch(`${baseUrl}/api/message?chatId=${id}`).catch(() => null);
      const body = res?.ok ? await res.json().catch(() => null) : null;
      if (!body) {
        error = "Couldn't load this conversation";
        return onChange();
      }
      error = null;
      messages = body.messages;
      follow(body.activeRun?.id ?? null);
    },
    async send(content: string) {
      if (busy) return;
      busy = true;
      error = null;
      const question: Shown = { role: "user", content };
      messages = [...messages, question];
      onChange();
      const res = await fetch(`${baseUrl}/api/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientKey: randomUUID(), chatId: chatId ?? undefined, content, attachments: [], model: "auto", isPrivate: false }),
        signal: AbortSignal.timeout(90_000),
      }).catch(() => null);
      const body = await res?.json().catch(() => null);
      if (!res?.ok || !body?.runId) {
        messages = messages.filter((message) => message !== question);
        busy = false;
        error = body?.error ?? "Failed to send message. Please try again.";
        return onChange();
      }
      chatId = body.chatId;
      question.id = body.questionId;
      follow(body.runId);
    },
    async stop() {
      if (runId) await fetch(`${baseUrl}/api/runs/${runId}/stop`, { method: "POST" });
    },
  };
  return page;
};
export default openPage;
