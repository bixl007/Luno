/** Only a deployment that is the Crash Lab and nothing else sets this: its visitors can end its server processes. */
export const labEnabled = () => process.env.LAB_ENABLED === "1";

/** What a crash does. `exit` ends the server process. `halt` is for hosts that do not allow that: the worker stops and cleans nothing up. */
export type CrashMode = "exit" | "halt";

/** The Lab's settings. Throws when one is missing or wrong, so that the Lab does not start with a guess. */
export function labSettings(): { secret: string; crash: CrashMode; dailyRuns: number } {
  const secret = process.env.LAB_SECRET?.trim() ?? "";
  if (secret.length < 32) throw new Error("LAB_SECRET must be a random text of at least 32 characters");
  const crash = process.env.LAB_CRASH;
  if (crash !== "exit" && crash !== "halt") throw new Error("LAB_CRASH must be exit or halt");
  const dailyRuns = Number(process.env.LAB_DAILY_RUNS?.trim() || 20);
  if (!Number.isInteger(dailyRuns) || dailyRuns < 0 || dailyRuns >= 2 ** 31) throw new Error("LAB_DAILY_RUNS must be a whole number, zero or more");
  return { secret, crash, dailyRuns };
}
