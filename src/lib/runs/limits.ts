import type { Limits } from "@/lib/engine/store";

/** A setting that is a number of zero or more; anything else, or nothing, gives the default. */
function setting(name: string, fallback: number): number {
  const value = process.env[name]?.trim();
  return value && Number(value) >= 0 ? Math.min(Number(value), 2 ** 31 - 1) : fallback;
}

/** What one person, and everyone together, may use. Days are UTC days. */
export const readLimits = (): Limits => ({
  replies: Math.floor(setting("DAILY_REPLIES", 20)),
  research: Math.floor(setting("DAILY_RESEARCH", 1)),
  researchForEveryone: Math.floor(setting("DAILY_RESEARCH_TOTAL", 6)),
  storageBytes: Math.min(Math.floor(setting("FILE_STORAGE_MB", 20) * 1_000_000), 2 ** 31 - 1),
});
