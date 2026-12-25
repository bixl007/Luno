// The model that every system talks to, outside the processes that are broken. It speaks the OpenAI protocol.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { randomFrom } from "./random";

const PIECE = 5;
const LENGTH = 720;

export const questionOf = (code: string) => `Please tell me the story of case ${code}.`;
const codeOf = (text: string) => text.match(/story of case (\w+)/)?.[1];

const WORDS = "harbour lantern copper quiet river seventeen orchard signal window winter marble engine letter bridge silver garden thunder paper compass velvet station island candle mirror forest anchor violin desert button meadow".split(" ");

/** The one right answer to a question: about 130 words that differ from question to question. Null for other texts. */
export function answerTo(question: string): string | null {
  const code = codeOf(question);
  if (!code) return null;
  const random = randomFrom(code);
  const pick = () => WORDS[Math.floor(random() * WORDS.length)];
  const sentences = [`${code} began with a ${pick()}.`];
  while (sentences.join(" ").length < LENGTH) {
    sentences.push(`Page ${sentences.length} tells of the ${pick()} ${pick()}, the ${pick()} and ${Math.floor(random() * 9000) + 1000} ${pick()}s 🎉.`);
  }
  return sentences.join(" ");
}

type Asked = { role: string; content: unknown };
const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => part?.text ?? "").join("\n") : "";

/**
 * What the model says to these messages. It looks for the beginning of its answer in them, wherever the system put it,
 * and goes on from the exact character: the best a real model could do. Without one it gives the whole answer.
 */
export function remaining(messages: Asked[]): string {
  const texts = messages.map(({ role, content }) => ({ role, text: textOf(content) }));
  const asked = texts.findLast(({ text }) => codeOf(text));
  const answer = asked && answerTo(asked.text);
  if (!answer) return "Hello! How can I help you?";
  let written = 0;
  for (const { role, text } of texts) {
    // The beginning, in full. A short one counts only as a message of its own.
    for (let at = text.indexOf(answer.slice(0, 20)); at >= 0; at = text.indexOf(answer.slice(0, 20), at + 1)) {
      let length = 20;
      while (length < answer.length && text[at + length] === answer[length]) length++;
      if (length < answer.length) written = Math.max(written, length);
    }
    if (role === "assistant" && answer.startsWith(text) && text.length < answer.length) written = Math.max(written, text.length);
    // Only its last words.
    const words = text.replace(/["'`]+\s*$|\n\s*$/, "").slice(-40);
    const at = words.length === 40 ? answer.indexOf(words) : -1;
    if (at >= 0 && at + 40 < answer.length) written = Math.max(written, at + 40);
  }
  return answer.slice(written);
}

/** Starts the model on a free port. It writes a piece of 5 characters every `pieceMs`. */
export async function startModel(pieceMs: number) {
  const asked = new Map<string, number>();
  const server = createServer(async (req, res) => {
    try {
      const { messages } = JSON.parse(Buffer.concat(await req.toArray()).toString()) as { messages: Asked[] };
      const code = codeOf(messages.map(({ content }) => textOf(content)).join("\n"));
      if (code) asked.set(code, (asked.get(code) ?? 0) + 1);
      const send = (delta: object, finish_reason: string | null = null) =>
        res.write(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", model: "fake", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      send({ role: "assistant" });
      const characters = [...remaining(messages)];
      for (let at = 0; at < characters.length && !res.destroyed; at += PIECE) {
        await delay(pieceMs);
        send({ content: characters.slice(at, at + PIECE).join("") });
      }
      send({}, "stop");
      res.end("data: [DONE]\n\n");
    } catch {
      res.destroy(); // the system that asked was killed
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`,
    /** How often the model was asked about a case. */
    calls: (code: string) => asked.get(code) ?? 0,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
