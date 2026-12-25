// What the engine is made of. It imports nothing from the rest of the app: the database, the clock, the model and the
// tools are handed to it, so tests can run the same code with ones they control.

export type Db = { query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> };
/** `sleep` resolves early when aborted. */
export type Clock = { now(): number; sleep(ms: number, signal?: AbortSignal): Promise<void> };

export type RunStatus = "queued" | "running" | "waiting" | "done" | "failed" | "stopped";
export type RunInput = { model?: string; mode: "normal" | "research"; fileIds: string[]; preferences?: unknown; isPrivate: boolean };
export type RunRow = {
  id: string;
  chatId: number;
  userId: string;
  questionId: number;
  status: RunStatus;
  epoch: number;
  takeovers: number;
  seq: number;
  stopRequested: boolean;
  input: RunInput;
};

export type ToolCall = { id: string; name: string; args: Record<string, unknown> };
export type ModelOutput = { text: string; toolCalls: ToolCall[]; model: string; raw?: unknown };
export type ToolOutput = { result: unknown; sources?: Source[]; failed?: boolean };
export type Source = { title: string; url: string };
/** A step without an output was started and not finished. */
export type StepRow = { index: number; kind: "model" | "tool"; name: string; input: unknown; output: ModelOutput | ToolOutput | null };

/** The answer as it was saved, in the shape the browser reads messages in. */
export type SavedMessage = {
  id: number;
  chatId: number;
  role: "assistant";
  content: string;
  createdAt: string;
  parentId: number;
  runId: string;
  sources: Source[] | null;
};

export type RunEventBody =
  | { type: "step"; data: { step: number; kind: "model" | "tool"; name: string; label: string; state: "started" | "finished" | "failed" } }
  | { type: "text"; data: { step: number; text: string } }
  | { type: "reset"; data: { step: number } }
  | { type: "takeover"; data: { epoch: number } }
  | { type: "end"; data: { status: "done" | "failed" | "stopped"; message: SavedMessage } };
export type RunEvent = RunEventBody & { seq: number };

export type ModelRequest = { run: RunRow; steps: StepRow[]; soFar: string; toolsAllowed: boolean; signal: AbortSignal };
/** `stream` rejects when the model fails or stops before a proper finish. */
export type Model = { stream(request: ModelRequest, onText: (text: string) => void): Promise<ModelOutput> };
export type Tool = {
  effect: "read" | "own-data";
  label(args: Record<string, unknown>): string;
  run(args: Record<string, unknown>, context: { run: RunRow; signal: AbortSignal }): Promise<ToolOutput>;
};

export type EngineDeps = {
  db: Db;
  clock: Clock;
  model: Model;
  tools: Record<string, Tool>;
  /** Tool calls to make before the first model call, for example the automatic search. */
  opening(run: RunRow): Promise<ToolCall[]>;
  /** How many model turns may still ask for tools. */
  maxToolRounds(run: RunRow, steps: StepRow[]): number;
  /** Friendly text; never carries upstream detail. */
  describeFailure(error: unknown): string;
  /** Errors the reply goes on after. They can hold private text, so log what `errorSummary` says about them. */
  log?(what: string, error: unknown): void;
};
