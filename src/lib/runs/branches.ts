// What a retry, an edited question or "Restart from here" begins with. Each names a message or a run by an id from the
// browser, so everything is looked up through its owner, and the new run always stays in the chat it came from.
import { removeSource } from "@/lib/ai/tools";
import { cutText } from "@/lib/cutText";
import { db } from "@/lib/db/sql";
import type { Send } from "@/lib/engine/store";
import type { ModelOutput, RunInput, RunStatus, StepRow, ToolOutput } from "@/lib/engine/types";
import { EXPIRED } from "./chats";

type Origin = { chatId: number; questionId: number; parentId: number | null; role: string; content: string; input: Partial<RunInput>; isPrivate: boolean };
export type Refusal = { status: number; error: string; runId?: string };
/** The parts of a send that a branch decides. `content` is the text of the question, new or not. */
export type Branch = { chatId: number } & Pick<Send, "isPrivate" | "content" | "questionId" | "parentId" | "fileIds" | "model" | "mode" | "steps" | "forkOf" | "forkStep">;

const NOT_FOUND = { status: 404, error: "Not found" };
const NOT_MOVED = { status: 400, error: "This message is from an older version of Luno and can't be changed." };

/** The question that message `$1` is, or that it answers, with the settings of its last run. */
const ORIGIN = `
  SELECT c.id AS "chatId", c."isPrivate", asked.id AS "questionId", asked."parentId", asked.content, m.role,
    COALESCE((SELECT r.input FROM "Run" r WHERE r."questionId" = asked.id ORDER BY r."createdAt" DESC LIMIT 1), '{}') AS input
  FROM "Message" m JOIN "Chat" c ON c.id = m."chatId"
  LEFT JOIN "Message" asked ON asked."chatId" = c.id AND asked.role = 'user' AND asked.id = CASE m.role WHEN 'user' THEN m.id ELSE m."parentId" END
  WHERE m.id = $1::int AND c."userId" = $2::text AND NOT ${EXPIRED}`;

async function findOrigin(messageId: number, userId: string): Promise<Origin | Refusal> {
  const [origin] = await db.query<Origin>(ORIGIN, [messageId, userId]);
  if (!origin) return NOT_FOUND;
  return origin.questionId ? origin : NOT_MOVED;
}

const settingsOf = ({ chatId, isPrivate, input }: Origin) => ({ chatId, isPrivate, fileIds: input.fileIds ?? [], model: input.model, mode: input.mode ?? "normal" });

/** A new answer to the question that `messageId` is or answers. */
export async function retry(messageId: number, userId: string): Promise<Branch | Refusal> {
  const origin = await findOrigin(messageId, userId);
  return "status" in origin ? origin : { ...settingsOf(origin), content: origin.content, questionId: origin.questionId };
}

/** A new question beside `messageId`, with its files. */
export async function edit(messageId: number, userId: string, content: string): Promise<Branch | Refusal> {
  const origin = await findOrigin(messageId, userId);
  if ("status" in origin) return origin;
  if (origin.role !== "user") return { status: 400, error: "Only a question can be edited." };
  return { ...settingsOf(origin), content, parentId: origin.parentId };
}

export type Change = { removeSource?: number; query?: string; question?: string };

/** The run again from step `at` on: the finished steps before it are kept, with one thing changed. */
export async function fork(runId: string, userId: string, at: number, change: Change): Promise<Branch | Refusal> {
  const [run] = await db.query<Origin & { status: RunStatus; steps: StepRow[] }>(
    `SELECT r.status, r.input, c.id AS "chatId", c."isPrivate", q.id AS "questionId", q."parentId", q.content,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('index', s.index, 'kind', s.kind, 'name', s.name, 'input', s.input, 'output', s.output) ORDER BY s.index) FROM "RunStep" s WHERE s."runId" = r.id), '[]') AS steps
     FROM "Run" r JOIN "Chat" c ON c.id = r."chatId" JOIN "Message" q ON q.id = r."questionId"
     WHERE r.id = $1::text AND r."userId" = $2::text AND c."userId" = $2::text AND NOT ${EXPIRED}`,
    [runId, userId]
  );
  if (!run) return NOT_FOUND;
  if (!["done", "failed", "stopped"].includes(run.status)) return { status: 409, error: "Luno is still answering in this chat.", runId };
  const step = run.steps.find(({ index }) => index === at);
  if (!step) return { status: 400, error: "This answer has no such step." };

  let steps: StepRow[] | null = run.steps.filter(({ index }) => index < at);
  // An answer that failed or was stopped can have steps without a result.
  if (steps.some(({ index, output }, i) => index !== i || !output)) return { status: 400, error: "An earlier step was not finished. Restart from that one." };
  if (change.removeSource !== undefined) {
    steps = removeSource(steps, change.removeSource);
    if (!steps) return { status: 400, error: "That source was not read before this step." };
  }
  if (change.query !== undefined) {
    steps = withQuery(steps, step, change.query);
    if (!steps) return { status: 400, error: "This step is not a search whose words can be changed." };
  }
  return {
    ...settingsOf(run),
    steps,
    forkOf: runId,
    forkStep: at,
    ...(change.question === undefined ? { content: run.content, questionId: run.questionId } : { content: change.question, parentId: run.parentId }),
  };
}

/** The steps, with the model turn that asked for `step` asking for another search instead. */
function withQuery(steps: StepRow[], step: StepRow, query: string): StepRow[] | null {
  const turn = steps.findLast(({ kind }) => kind === "model");
  if (step.kind !== "tool" || step.name !== "web_search" || !turn) return null;
  const output = turn.output as ModelOutput;
  const place = step.index - turn.index - 1;
  if (output.toolCalls[place]?.name !== "web_search") return null;
  const toolCalls = output.toolCalls.map((call, i) => (i === place ? { ...call, args: { ...call.args, query } } : call));
  // The model's own turn is signed and no longer says what was asked. Without it and its name every model reads the results as notes.
  const changed: ModelOutput = { text: output.text, toolCalls, model: "" };
  return steps.map((other) => (other === turn ? { ...turn, output: changed } : other));
}

/** Longest output of a program that is kept; the model reads all of it. */
const MAX_OUTPUT_CHARS = 20_000;
const cut = (text: string) => (text.length > MAX_OUTPUT_CHARS ? `${cutText(text, MAX_OUTPUT_CHARS)}\n(cut here)` : text);

/** What the browser says about the Python it ran, as the step keeps it. The pictures are for the person: the model is told how many there are. */
export function pythonOutput(body: Record<string, unknown>): ToolOutput | null {
  const { ok, stdout, stderr, images, error } = body;
  if (typeof ok !== "boolean" || typeof stdout !== "string" || typeof stderr !== "string") return null;
  if (error !== undefined && typeof error !== "string") return null;
  if (!Array.isArray(images) || !images.every((image) => typeof image === "string" && image.length % 4 === 0 && /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(image))) return null;
  return { result: { ok, stdout: cut(stdout), stderr: cut(stderr), ...(error === undefined ? {} : { error: cut(error) }), images: images.length }, images, failed: !ok };
}
