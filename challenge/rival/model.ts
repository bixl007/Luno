export type ChatMessage = { role: "user" | "assistant" | "system"; content: string };

/**
 * Asks the model for the next message of a conversation. `onToken` gets each piece of text as it arrives; the whole
 * text is returned at the end. Every call to a model goes through this function.
 */
export type CallModel = (messages: ChatMessage[], onToken: (token: string) => void, signal: AbortSignal) => Promise<string>;

export const callModel: CallModel = (messages, onToken, signal) =>
  process.env.MODEL_URL ? callModelServer(messages, onToken, signal) : callDemoModel(messages, onToken, signal);

/** Any server that speaks the OpenAI chat completions protocol. */
const callModelServer: CallModel = async (messages, onToken, signal) => {
  const res = await fetch(process.env.MODEL_URL!, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.MODEL_API_KEY ?? ""}` },
    body: JSON.stringify({ model: process.env.MODEL_NAME ?? "default", messages, stream: true }),
    signal,
  });
  if (!res.ok) throw new Error(`The model answered with status ${res.status}`);

  let text = "";
  let buffer = "";
  let finished = false;
  for await (const piece of withLastLine(res.body!)) {
    buffer += piece;
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return text;
      const choice = JSON.parse(data).choices?.[0];
      if (choice?.finish_reason) finished = true;
      const token = choice?.delta?.content;
      if (token) {
        text += token;
        onToken(token);
      }
    }
  }
  if (finished) return text; // some servers do not send [DONE]
  throw new Error("The model's reply ended early");
};

/** The text of a response, with a line end after its last line, which servers may leave out. */
async function* withLastLine(body: ReadableStream<BufferSource>) {
  yield* body.pipeThrough(new TextDecoderStream());
  yield "\n";
}

/** Lets you try the chatbot without a model: repeats your question and says the same few sentences each time. */
const callDemoModel: CallModel = async (messages, onToken, signal) => {
  const text =
    `You asked: "${messages.at(-1)?.content}". This is the built-in demo model, so it cannot really answer. ` +
    "It writes one word at a time, like a real model does, so that you can see how a reply appears on the page. " +
    "Set MODEL_URL to connect a real one.";
  for (const word of text.match(/\S+\s*/g)!) {
    await new Promise((resolve) => setTimeout(resolve, 30));
    signal.throwIfAborted();
    onToken(word);
  }
  return text;
};
