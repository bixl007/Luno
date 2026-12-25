/** @typedef {{ id?: number, role: "user" | "assistant", content: string }} Message */

/** How long to try again when no server answers. */
const RECONNECT_MS = 60_000;
/** The server writes something twice a second, so a connection that is silent for this long is broken. */
const SILENCE_MS = 10_000;

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One open chat, as the page shows it: `messages` is what is on the screen, and `onChange` is called when anything
 * changes. It does not touch the page, so a program can use it the same way.
 */
export class ChatClient {
  /** The messages before the reply that is being followed. Another value here ends the following. @type {Message[] | null} */
  #asked = null;
  /** Counts what was asked of this client, so that a chat that opens slowly does not replace something newer. */
  #turn = 0;

  /** @param {{ baseUrl?: string, onChange?: () => void }} [options] */
  constructor({ baseUrl = "", onChange = () => {} } = {}) {
    this.baseUrl = baseUrl;
    this.onChange = onChange;
    /** @type {number | null} */
    this.chatId = null;
    /** @type {Message[]} */
    this.messages = [];
    /** True while a reply is being written. */
    this.busy = false;
    /** @type {string | null} */
    this.error = null;
  }

  /** Starts an empty chat and returns its id. */
  async newChat() {
    this.#turn++;
    const { id } = await this.#json("/api/chats", { method: "POST" });
    this.chatId = id;
    this.#asked = null;
    this.#update({ messages: [], busy: false, error: null });
    return /** @type {number} */ (id);
  }

  /**
   * Shows a saved chat, as when the page is loaded. If a reply is still being written, `busy` is true and the reply
   * goes on appearing. @param {number} chatId
   */
  async open(chatId) {
    const turn = ++this.#turn;
    /** @type {Message[]} */
    const messages = await this.#json(`/api/chats/${chatId}/messages`, {}, answer);
    /** @type {(id?: number) => (signal: AbortSignal) => Promise<Response>} */
    const replyTo = (id) => (signal) => fetch(`${this.baseUrl}/api/replies/${id}`, { signal });
    // Mostly this is the last message or none, but two pages can ask in the same chat.
    const unanswered = messages.filter(({ role }, i) => role === "user" && messages[i + 1]?.role !== "assistant");
    const found = await Promise.all(
      unanswered.map(async ({ id }) => {
        const res = await answer(replyTo(id));
        res.body?.cancel().catch(() => {}); // only its status was needed
        return res.ok;
      }),
    );
    if (turn !== this.#turn) return;
    const [next, ...others] = unanswered.filter((_, i) => found[i]);
    this.chatId = chatId;
    this.#asked = null;
    this.#update({ messages, busy: !!next, error: null });
    if (!next) return;
    const end = messages.indexOf(next) + 1;
    this.#follow(messages.slice(0, end), replyTo(next.id), messages.slice(end)).then(() => {
      if (others.length && turn === this.#turn) this.open(chatId).catch(() => {}); // shows the next one
    });
  }

  /** Sends a message and shows the reply while it arrives. Ends when the reply is finished or has failed. @param {string} content */
  async send(content) {
    if (this.busy) return;
    this.#turn++;
    /** @type {Message[]} */
    const asked = [...this.messages, { role: "user", content }];
    this.#update({ messages: asked, busy: true, error: null });
    // The key makes it safe to send the question again when it is not known whether it arrived.
    const body = JSON.stringify({ content, key: `${Date.now()}-${Math.random()}` });
    const url = `${this.baseUrl}/api/chats/${this.chatId}/messages`;
    const headers = { "Content-Type": "application/json" };
    await this.#follow(asked, (signal) => fetch(url, { method: "POST", headers, body, signal }));
  }

  /**
   * Shows a reply between `asked` and `later` while it arrives, and makes the request again when the connection breaks.
   * @param {Message[]} asked @param {(signal: AbortSignal) => Promise<Response>} request @param {Message[]} [later]
   */
  async #follow(asked, request, later = []) {
    this.#asked = asked;
    /** @param {Partial<Pick<ChatClient, "messages" | "busy" | "error">>} changes */
    const update = (changes) => {
      if (this.#asked === asked) this.#update(changes);
    };
    try {
      while (this.#asked === asked) {
        const res = await answer(request);
        if (!res.ok) throw new Error((await res.json()).error);
        let text = "";
        for await (const event of readLines(res)) {
          if (this.#asked !== asked) return;
          if (event.type === "error") throw new Error(event.message);
          if (event.type === "token" && !event.text) continue; // only a sign of life
          text = event.type === "done" ? event.message.content : text + event.text;
          update({ messages: [...asked, { role: "assistant", content: text }, ...later] });
          if (event.type === "done") return;
        }
        await sleep(500);
      }
    } catch (error) {
      update({ messages: [...asked, ...later], error: error instanceof Error ? error.message : String(error) });
    } finally {
      update({ busy: false });
    }
  }

  /** @param {Partial<Pick<ChatClient, "messages" | "busy" | "error">>} changes */
  #update(changes) {
    Object.assign(this, changes);
    this.onChange();
  }

  /**
   * @param {string} path @param {RequestInit} init
   * @param {(request: (signal?: AbortSignal) => Promise<Response>) => Promise<Response>} [send]
   */
  async #json(path, init, send = (request) => request()) {
    const res = await send((signal) => fetch(this.baseUrl + path, { ...init, signal }));
    const body = await res.json();
    if (!res.ok) throw Object.assign(new Error(body.error), { status: res.status });
    return body;
  }
}

/** Makes a request again and again until a server answers it. @param {(signal: AbortSignal) => Promise<Response>} request */
async function answer(request) {
  const giveUp = Date.now() + RECONNECT_MS;
  for (;;) {
    const tooLong = new AbortController();
    const timer = setTimeout(() => tooLong.abort(), SILENCE_MS);
    const res = await request(tooLong.signal).catch(() => null);
    clearTimeout(timer);
    if (res && res.status < 500) return res;
    if (Date.now() > giveUp) throw new Error("The server does not answer. Load the page again later.");
    await sleep(500);
  }
}

/** Reads a response with one JSON object per line. Just ends when the connection breaks or goes silent. @param {Response} res */
async function* readLines(res) {
  const reader = /** @type {ReadableStream<Uint8Array>} */ (res.body).getReader();
  const decoder = new TextDecoder();
  const close = () => void reader.cancel().catch(() => {});
  let buffer = "";
  try {
    for (;;) {
      const timer = setTimeout(close, SILENCE_MS);
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
      clearTimeout(timer);
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = /** @type {string} */ (lines.pop());
      for (const line of lines) yield JSON.parse(line);
    }
  } finally {
    close();
  }
}
