import { labEnabled, labSettings } from "@/lib/lab/config";

/** Next.js calls this once when a server starts. An error here would not stop it, so a Lab without its settings ends itself. */
export function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !labEnabled()) return;
  try {
    labSettings();
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
