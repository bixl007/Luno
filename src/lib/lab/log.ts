// What the Lab's server tells its page about a run, and what the page reads from it. Shared by both.
import { textOf } from "@/lib/engine/transcript";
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

/** What the log of a run says so far. Every time in it comes from the database's clock. */
export function readLog({ crashedAt }: LabRun, events: LabEvent[]) {
  const crash = crashedAt === null ? Infinity : Date.parse(crashedAt);
  const after = events.filter((event) => Date.parse(event.at) > crash);
  const before = events.slice(0, events.length - after.length);
  const epoch = before.at(-1)?.epoch ?? 0;
  const answer = textOf(events);
  const last = events.at(-1);
  // A failed answer ends with a friendly line, which is not a continuation.
  const apology = last?.type === "end" && last.data.status === "failed" ? last.seq - 1 : null;
  const next = after.find((event) => event.type === "text" && event.epoch > epoch && event.seq !== apology);
  return {
    answer,
    rows: [...before, ...(crashedAt === null ? [] : ["crash" as const]), ...after],
    /** The worker that crashed, or null before there was a crash. */
    crashed: crashedAt === null ? null : (before.at(-1)?.worker ?? null),
    /** From the crash to the first text that another worker saved. */
    recoveryMs: next ? Date.parse(next.at) - crash : null,
    /** Whether the answer that was saved at the end is the text in the log. */
    matches: last?.type === "end" ? last.data.message.content === answer : null,
  };
}
