import { labEnabled, labSettings } from "@/lib/lab/config";

/** Next.js calls this once when a server starts, and does not start it if this throws. */
export function register() {
  if (labEnabled()) labSettings();
}
