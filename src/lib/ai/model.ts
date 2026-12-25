// Luno's models as the engine calls them: one call writes one step of a reply, or continues a half-written one.
import { isDeepStrictEqual } from "node:util";
import { isVisionReadable, kindOf, type Attachment } from "@/lib/attachments";
import type { Db, Model, ModelOutput, ModelRequest, RunRow, StepRow, ToolCall, ToolOutput } from "@/lib/engine/types";
import { errorSummary } from "@/lib/errorSummary";
import { readPreferences } from "@/lib/preferences";
import { streamCompat, userContent, type CompatMessage, type CompatProvider, type CompatToolCall } from "./compat";
import { numberSources } from "./citations";
import { closeBody, FILE_PATIENCE, GEMINI_MODELS, streamWithFailover, textOf, type Content, type Part } from "./gemini";
import { loadHistory, type Turn } from "./history";
import { availableModels, fastFirstModel, pickModel, type ModelOption } from "./models";
import { attachmentParts, buildSystemInstruction, withSearchNotes, type SearchNote } from "./prompt";
import { needsFreshData } from "./needsSearch";
import { declarationsFor, LOOKUPS, MAX_CALLS_PER_ROUND, MAX_MEMORIES, remembers, resultFor } from "./tools";

/** Groq's limit for its image model; more make the whole request fail. */
const MAX_IMAGES = 3;
// Groq's free plan refuses any request over this many tokens, which is also all it allows in a minute (read on 2026-12-25).
// shortcut: the same for every GROQ_MODELS entry and plan, change it when another one is used.
const GROQ_MAX_TOKENS = 8000;
const GROQ_IMAGE_TOKENS = 2048;
// English takes about 4 bytes a token, code and most other scripts about 3. Every digit is a token of its own.
const LIKELY_BYTES = 4;
const CAREFUL_BYTES = 3;
// The fast providers' free tiers allow few input tokens a minute, and every round sends the whole conversation again.
const GEMINI_TOOL_ROUNDS = 2;
const COMPAT_TOOL_ROUNDS = 1;
/** With MAX_CALLS_PER_ROUND, 8 searches and pages at most. */
const RESEARCH_TOOL_ROUNDS = 4;
/** About how much of the memories fits in every request, the newest first. */
const MAX_MEMORY_CHARS = 6000;

const CONTINUE =
  "Your reply was cut off. Continue it from the exact point where it stopped: begin with the next character, do not repeat anything you already wrote, and do not mention the interruption.";
// Some models print a tool call as text when tools are withheld, unless they are told plainly.
const ANSWER_NOW = "Answer now using the search results above. Do not call any tools and do not search again.";
const NOT_RUN = { error: "Too many tool calls at once. Use the results you already have." };

/** A failure whose message is written for the person who asked. */
class ReplyError extends Error {}

const INTERRUPTED = "_The response was interrupted. Please try again._";
const PRIVATE_NOT_SET_UP = "Private chat uses only Groq, and Groq is not set up here. Your message was sent to no other provider. You can start a normal chat instead.";
const PRIVATE_DOWN = "Private chat uses only Groq, and Groq is not answering right now. Your message was sent to no other provider. Please try again in a few minutes.";
const PRIVATE_TOO_LONG = "This is too long for a private chat, which uses only Groq's free plan. Your message was sent to no other provider. Please shorten it or attach a smaller file, or start a normal chat.";
const PRIVATE_FILES = "Private chat can't read these files. It reads text files and up to 3 images (PNG, JPEG or WebP) at a time. For other files, start a normal chat.";

export function failureText(status?: number, code?: string): string {
  if (status === 429) return "I'm getting a lot of requests right now and have hit my rate limit. Please try again in a minute.";
  if (status === 503) return "The AI models are temporarily overloaded. Please try again in a few moments.";
  if (code === "ERR_BLOCKED") return "The AI provider declined to answer this. Try asking in a different way.";
  if (code === "ECONNABORTED" || code === "ETIMEDOUT") {
    return "The AI models took too long to start answering. Please try again, or pick a different model from the list.";
  }
  return "I ran into a technical problem answering that. Please try again shortly. If it keeps happening, visit https://xyrix.fun/ to reach Luno's creator, Bishal Baira.";
}

/** What the reply says when it failed. */
export function describeFailure(error: unknown): string {
  if (error instanceof ReplyError) return error.message;
  const { response, status, code } = Object(error);
  return failureText(response?.status ?? status, code);
}

const lastModelOutput = (steps: StepRow[]) => steps.findLast((step) => step.kind === "model" && step.output)?.output as ModelOutput | undefined;

/** How many model turns of a reply may ask for tools, counting the ones that already did. */
export function maxToolRounds(run: RunRow, steps: StepRow[]): number {
  if (run.input.isPrivate) return 0;
  if (run.input.mode === "research") return RESEARCH_TOOL_ROUNDS;
  const last = lastModelOutput(steps);
  return !last || pickModel(last.model)?.provider === "gemini" ? GEMINI_TOOL_ROUNDS : COMPAT_TOOL_ROUNDS;
}

type Round = { output: ModelOutput; results: unknown[] };
type Gathered = { notes: SearchNote[]; rounds: Round[] };

function noteOf(result: unknown): SearchNote {
  const { query, place, url, summary } = Object(result);
  return { query: query ?? place ?? url ?? "a tool", summary: summary ?? JSON.stringify(result) };
}

/** Whether a tool turn can be given back as it came. A step copied into another run may have other calls than its model made. */
function isAsItCame({ toolCalls, raw }: ModelOutput): boolean {
  if (!Array.isArray(raw)) return false;
  const made = (raw as (Part & Partial<CompatToolCall>)[]).flatMap(({ functionCall, name, arguments: json }) =>
    functionCall ? { name: functionCall.name, args: functionCall.args ?? {} } : name ? { name, args: argumentsOf(json ?? "") } : []
  );
  return isDeepStrictEqual(made.slice(0, MAX_CALLS_PER_ROUND), toolCalls.map(({ name, args }) => ({ name, args })));
}

/** What the finished steps mean to `model`: its own tool turns with their results, and all other results as notes. */
function gather(steps: StepRow[], model?: string): Gathered {
  const notes: SearchNote[] = [];
  const rounds: Round[] = [];
  let own: Round | undefined;
  const numbered = numberSources(steps);
  for (const { kind, name, output } of steps) {
    if (!output) continue;
    if (kind === "model") {
      own = (output as ModelOutput).model === model && isAsItCame(output as ModelOutput) ? { output: output as ModelOutput, results: [] } : undefined;
      if (own) rounds.push(own);
      continue;
    }
    const { failed } = output as ToolOutput;
    const result = resultFor(name, output as ToolOutput, numbered);
    if (own) own.results.push(result);
    else if (!failed) notes.push(noteOf(result));
  }
  return { notes, rounds };
}

/** Gemini's turn exactly as it came, because its signatures ride on the parts, after any text an earlier worker had saved. */
function echo({ text, raw }: ModelOutput): Part[] {
  const parts = raw as Part[];
  const own = parts.map((part) => (part.thought ? "" : (part.text ?? ""))).join("");
  const before = text.endsWith(own) ? text.slice(0, text.length - own.length) : "";
  return before ? [{ text: before }, ...parts] : parts;
}

const isImage = (file: Attachment) => kindOf(file.mimeType) === "image";
const compatCanRead = (files: Attachment[]) => files.every(isVisionReadable) && files.filter(isImage).length <= MAX_IMAGES;

function geminiContents(turns: Turn[], { rounds }: Gathered, soFar: string): Content[] {
  const contents: Content[] = turns.map(({ role, text, files }) => ({ role: role === "user" ? "user" : "model", parts: [...attachmentParts(files), { text }] }));
  for (const { output, results } of rounds) {
    const parts = echo(output);
    const calls = parts.flatMap((part) => part.functionCall ?? []);
    contents.push(
      { role: "model", parts },
      { role: "user", parts: calls.map(({ id, name }, i) => ({ functionResponse: { ...(id ? { id } : {}), name, response: results[i] ?? NOT_RUN } })) }
    );
  }
  if (soFar) contents.push({ role: "model", parts: [{ text: soFar }] }, { role: "user", parts: [{ text: CONTINUE }] });
  return contents;
}

function compatMessages(turns: Turn[], { rounds }: Gathered, soFar: string, tools: boolean): CompatMessage[] {
  let room = MAX_IMAGES;
  const messages = turns
    .toReversed() // the newest images first
    .map(({ role, text, files }): CompatMessage => {
      const readable = files.filter(isVisionReadable);
      const images = readable.filter(isImage).slice(0, room);
      room -= images.length;
      return { role, content: userContent([...attachmentParts(readable.filter((file) => !isImage(file))).map((part) => part.text), text].join("\n\n"), images) };
    })
    .reverse();
  for (const { output, results } of rounds) {
    const calls = output.raw as CompatToolCall[];
    messages.push(
      { role: "assistant", content: output.text || null, tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })) },
      ...calls.map((c, i): CompatMessage => ({ role: "tool", tool_call_id: c.id, content: JSON.stringify(results[i] ?? NOT_RUN) }))
    );
  }
  if (rounds.length && !tools) messages.push({ role: "user", content: ANSWER_NOW });
  if (soFar) messages.push({ role: "assistant", content: soFar }, { role: "user", content: CONTINUE });
  return messages;
}

/** About how many tokens a request takes on Groq. */
function groqTokens(messages: CompatMessage[], bytesPerToken: number): number {
  let images = 0;
  const text = JSON.stringify(messages, (key, value) => {
    if (key !== "image_url") return value;
    images++;
  });
  const digits = text.match(/\d/g)?.length ?? 0;
  return images * GROQ_IMAGE_TOKENS + digits + (Buffer.byteLength(text) - digits) / bytesPerToken;
}

/** The same conversation, smaller each time: without its older files, oldest first, and then without its older turns. */
function* smaller(turns: Turn[], questionFiles: number): Generator<Turn[]> {
  yield turns;
  for (let i = 0; i < turns.length - 1; i++) if (turns[i].files.length) yield (turns = turns.with(i, { ...turns[i], files: [] }));
  const question = turns.at(-1)!;
  if (question.files.length > questionFiles) yield (turns = turns.with(-1, { ...question, files: question.files.slice(0, questionFiles) }));
  while (turns.length > 1) yield (turns = turns.slice(2)); // a question and its answer
}

function argumentsOf(json: string): Record<string, unknown> {
  try {
    const args = JSON.parse(json || "{}");
    return args && typeof args === "object" && !Array.isArray(args) ? args : {};
  } catch {
    return {}; // the tool answers a call without its argument with an error the model can read
  }
}

async function answer(turns: Turn[], memories: string[] | undefined, { run, steps, toolsAllowed, signal, ...request }: ModelRequest, onText: (text: string) => void): Promise<ModelOutput> {
  const { isPrivate, model, preferences } = run.input;
  const research = run.input.mode === "research";
  const soFar = request.soFar.trim() ? request.soFar : "";
  const system = buildSystemInstruction({ preferences: readPreferences(preferences), isPrivate, run: { research, memories } });
  const declarations = declarationsFor(run);
  // A question about fresh facts is looked up first, with words the model writes from the whole conversation.
  const mustLookUp = !soFar && !steps.some(({ output }) => output) && (research || needsFreshData(turns.at(-1)!.text));
  let said = "";
  const say = (text: string) => {
    if (signal.aborted) return;
    said += text;
    onText(text);
  };

  const withNotes = ({ notes }: Gathered): Turn[] => turns.with(-1, { ...turns.at(-1)!, text: withSearchNotes(turns.at(-1)!.text, notes) });

  const finish = (model: string, calls: ToolCall[], raw: unknown): ModelOutput => {
    signal.throwIfAborted();
    if (!said.trim() && !soFar && !calls.length) throw new Error("The model returned nothing");
    return { text: said, toolCalls: calls.slice(0, MAX_CALLS_PER_ROUND), model, ...(calls.length ? { raw } : {}) };
  };

  const askGemini = async (models: string[], gathered: Gathered, tools: boolean, minimal = false) => {
    const contents = geminiContents(minimal ? turns.slice(-1) : withNotes(gathered), gathered, soFar);
    const { parts, model } = await streamWithFailover(
      models,
      contents,
      {
        system,
        tools: tools ? [{ functionDeclarations: declarations }] : undefined,
        mustCall: mustLookUp ? LOOKUPS : undefined,
        thinking: !minimal,
        signal,
        complete: true,
        ...(turns.some((turn) => turn.files.length) ? FILE_PATIENCE : {}),
      },
      say
    );
    const calls = tools ? parts.flatMap((part) => part.functionCall ?? []) : [];
    return finish(model, calls.map(({ id, name, args }, i) => ({ id: id ?? `call_${i}`, name, args: args ?? {} })), parts);
  };

  const messagesOf = (conversation: Turn[], gathered: Gathered, tools: boolean): CompatMessage[] => [
    { role: "system", content: system },
    ...compatMessages(conversation, gathered, soFar, tools),
  ];

  const askCompat = async ({ provider, id }: ModelOption, gathered: Gathered, tools: boolean, messages = messagesOf(withNotes(gathered), gathered, tools)) => {
    if (provider === "groq" && groqTokens(messages, LIKELY_BYTES) > GROQ_MAX_TOKENS) {
      throw Object.assign(new Error("Too large for Groq"), { code: "ERR_TOO_LARGE" });
    }
    const declared = tools ? declarations.filter(({ name }) => !mustLookUp || LOOKUPS.includes(name)).map((declaration) => ({ type: "function", function: declaration })) : undefined;
    const { toolCalls } = await streamCompat(provider as CompatProvider, id, messages, declared, say, { signal, complete: true, mustCall: mustLookUp });
    const calls = tools ? toolCalls : [];
    return finish(id, calls.map((call) => ({ id: call.id, name: call.name, args: argumentsOf(call.arguments) })), toolCalls);
  };

  const chosen = pickModel(model);
  // Research takes more input than the fast providers' free plans allow.
  const picked = research && !isPrivate && chosen?.provider !== "gemini" ? null : chosen;
  const attempts: (() => Promise<ModelOutput>)[] = [];

  if (isPrivate) {
    // Nothing below this block runs for a private chat: Groq is the only provider it may reach.
    const groq = picked?.provider === "groq" ? picked : availableModels().find((option) => option.provider === "groq");
    if (!groq) throw new ReplyError(PRIVATE_NOT_SET_UP);
    // An earlier question that got no answer is part of the last turn. Its files come after the question's own.
    const questionFiles = run.input.fileIds.length;
    if (!compatCanRead(turns.at(-1)!.files.slice(0, questionFiles))) throw new ReplyError(PRIVATE_FILES);
    const gathered = gather(steps);
    const sizes = [...smaller(withNotes(gathered), questionFiles)];
    const fitting = sizes.find((conversation) => groqTokens(messagesOf(conversation, gathered, false), CAREFUL_BYTES) <= GROQ_MAX_TOKENS);
    if (!fitting) throw new ReplyError(soFar ? INTERRUPTED : PRIVATE_TOO_LONG);
    const askGroq = (conversation: Turn[]) => askCompat(groq, gathered, false, messagesOf(conversation, gathered, false));
    try {
      return await askGroq(fitting).catch((error) => {
        // The count is an estimate. What Groq still finds too large is asked with only the question and its own files.
        const smallest = sizes.at(-1)!;
        if (error.response?.status !== 413 || fitting === smallest) throw error;
        closeBody(error);
        return askGroq(smallest);
      });
    } catch (error: any) {
      closeBody(error);
      signal.throwIfAborted();
      console.error("Groq error in a private chat:", errorSummary(error));
      if (error.code === "ERR_BLOCKED") throw error;
      if (said.trim() || soFar) throw new ReplyError(INTERRUPTED);
      throw new ReplyError(error.response?.status === 413 ? PRIVATE_TOO_LONG : PRIVATE_DOWN);
    }
  }

  // After a tool turn the same model goes on if it can, since only it accepts its own turn back. Any other model
  // answers from the results as notes.
  const last = lastModelOutput(steps);
  const pinned = last && pickModel(last.model);
  if (pinned) {
    const own = gather(steps, pinned.id);
    attempts.push(() => (pinned.provider === "gemini" ? askGemini([pinned.id], own, toolsAllowed) : askCompat(pinned, own, toolsAllowed)));
  }
  const notes = gather(steps);
  const first = research ? null : (picked ?? fastFirstModel());
  if (first && first.provider !== "gemini" && first.id !== pinned?.id && turns.every((turn) => compatCanRead(turn.files))) {
    attempts.push(() => askCompat(first, notes, toolsAllowed && !pinned));
  }
  const chain = picked?.provider === "gemini" ? [picked.id] : GEMINI_MODELS;
  attempts.push(() => askGemini(chain, notes, toolsAllowed && !pinned));

  let failure: any;
  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch (error: any) {
      closeBody(error);
      signal.throwIfAborted();
      console.error("Model call failed:", errorSummary(error));
      if (error.code === "ERR_BLOCKED") throw error;
      // Text is on screen already, so no other model may start over.
      if (said.trim()) throw new ReplyError(INTERRUPTED);
      failure = error;
      // A picked model that just ran out of requests would only refuse again.
      if (chain.length === 1 && chain[0] === pinned?.id && error.response?.status === 429) break;
    }
  }
  // Something in the request was refused, so ask with nothing but the question. After a tool turn, asking with notes was that second try.
  if (failure.response?.status === 400 && !soFar && !pinned) return askGemini(chain, { notes: [], rounds: [] }, false, true);
  throw soFar ? new ReplyError(INTERRUPTED) : failure;
}

export const createModel = ({ db }: { db: Db }): Model => ({
  stream: async (request, onText) => {
    const { run } = request;
    const [turns, memories] = await Promise.all([
      loadHistory(db, run),
      remembers(run) ? db.query<{ text: string }>(`SELECT text FROM "Memory" WHERE "userId" = $1::text ORDER BY id DESC LIMIT $2::int`, [run.userId, MAX_MEMORIES]) : undefined,
    ]);
    request.signal.throwIfAborted();
    let room = MAX_MEMORY_CHARS;
    return answer(turns, memories?.map(({ text }) => text).filter((text) => (room -= text.length) >= 0), request, onText);
  },
});
