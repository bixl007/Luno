/** @typedef {{ role: "user" | "assistant", content: string }} Message */

/**
 * One open chat, as the page shows it: `messages` is what is on the screen, and `onChange` is called when anything
 * changes. It does not touch the page, so a program can use it the same way.
 */
export class ChatClient {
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
    const { id } = await this.#json("/api/chats", { method: "POST" });
    this.chatId = id;
    this.#update({ messages: [], error: null });
    return /** @type {number} */ (id);
  }

  /** Shows a saved chat, as when the page is loaded. @param {number} chatId */
  async open(chatId) {
    const messages = await this.#json(`/api/chats/${chatId}/messages`);
    this.chatId = chatId;
    this.#update({ messages, error: null });
  }

  /** Sends a message and shows the reply while it arrives. Ends when the reply is finished or has failed. @param {string} content */
  async send(content) {
    if (this.busy) return;
    /** @type {Message[]} */
    const asked = [...this.messages, { role: "user", content }];
    this.#update({ messages: asked, busy: true, error: null });
    try {
      const res = await fetch(`${this.baseUrl}/api/chats/${this.chatId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      let text = "";
      let finished = false;
      for await (const event of readLines(res)) {
        if (event.type === "error") throw new Error(event.message);
        if (event.type === "done") finished = true;
        text = event.type === "done" ? event.message.content : text + event.text;
        this.#update({ messages: [...asked, { role: "assistant", content: text }] });
      }
      if (!finished) throw new Error("The reply ended early. Please try again.");
    } catch (error) {
      this.#update({ messages: asked, error: error instanceof Error ? error.message : String(error) });
    } finally {
      this.#update({ busy: false });
    }
  }

  /** @param {Partial<Pick<ChatClient, "messages" | "busy" | "error">>} changes */
  #update(changes) {
    Object.assign(this, changes);
    this.onChange();
  }

  /** @param {string} path @param {RequestInit} [init] */
  async #json(path, init) {
    const res = await fetch(this.baseUrl + path, init);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    return body;
  }
}

/** Reads a response with one JSON object per line. @param {Response} res */
async function* readLines(res) {
  const reader = /** @type {ReadableStream<Uint8Array>} */ (res.body).getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = /** @type {string} */ (lines.pop());
    for (const line of lines) yield JSON.parse(line);
  }
}
