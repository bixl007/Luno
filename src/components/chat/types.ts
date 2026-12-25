import type { AttachmentMeta } from "@/lib/attachments";
import type { SavedSource } from "@/lib/engine/types";
import type { Activity } from "@/lib/http/runFollower";

/** `isPrivate` is missing until the server has said it. */
export type Chat = { id: number; title: string | null; isPrivate?: boolean; pinned?: boolean; updatedAt?: string };

/** A page an answer used. Answers saved before citations have only a title and an address. */
export type Source = Partial<SavedSource> & { title: string; url: string };

export type Message = {
  id?: number;
  content: string;
  role: string;
  runId?: string | null;
  /** Python printed or drew something for this answer; its output is saved with the steps of the run. */
  ranPython?: boolean;
  /** The ids of the messages in this one's place on all branches, its own included. */
  siblings?: number[];
  attachments?: AttachmentMeta[] | null;
  sources?: Source[] | null;
  /** The reply is still being written; `status` says what Luno is doing while no text arrives. */
  live?: true;
  status?: string | null;
  activity?: Activity[];
};

export type PythonOutput = { stdout: string; stderr: string; images: string[]; error?: string };

/** One step of an answer, as `GET /api/runs/:id/steps` tells it. */
export type Step = {
  index: number;
  kind: "model" | "tool";
  name: string;
  label: string;
  state: string;
  seconds: number | null;
  query?: string;
  code?: string;
  output?: PythonOutput;
  sources?: { n: number; title: string; url: string }[];
};
export type RunSteps = { status: string; seconds: number | null; takeovers: number; forkOf: string | null; steps: Step[] };
export type StepChange = { removeSource?: number; query?: string };
