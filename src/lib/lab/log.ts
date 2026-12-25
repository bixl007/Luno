// What the Lab's server tells its page about a run. Shared by both, so it imports only types.
import type { RunEvent } from "@/lib/engine/types";
import type { CrashMode } from "./config";

/** An event as the log has it: who wrote it, and when by the database's clock. */
export type LabEvent = RunEvent & { epoch: number; at: string; worker: string | null };
export type LabRun = {
  id: string;
  question: number;
  /** Written by the built-in text, not by an AI. */
  standIn: boolean;
  crashMode: CrashMode;
  /** When the worker that was told to crash did, written by itself as its last act. */
  crashedAt: string | null;
};
export type Recording = { run: LabRun; events: LabEvent[] };
