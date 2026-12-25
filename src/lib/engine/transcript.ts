import type { RunEventBody } from "./types";

/**
 * The text of a reply, from its events in order. This is the only definition of it: the saved message, the page and the
 * tests all use this function.
 */
export function textOf(events: RunEventBody[]): string {
  const steps = new Map<number, string>();
  for (const { type, data } of events) {
    if (type === "text") steps.set(data.step, (steps.get(data.step) ?? "") + data.text);
    else if (type === "reset") steps.delete(data.step);
  }
  return [...steps]
    .sort(([a], [b]) => a - b)
    .map(([, text]) => text)
    .filter(Boolean)
    .join("\n\n");
}
