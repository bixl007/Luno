import type { Source, StepRow, ToolOutput } from "@/lib/engine/types";

type ReadSource = Source & { site?: string; date?: string; excerpt?: string };
const sourcesOf = ({ kind, output }: StepRow): ReadSource[] => (kind === "tool" && output && !(output as ToolOutput).failed && (output as ToolOutput).sources) || [];

/** The pages of a run's steps, numbered in the order they were first read. */
export function numberSources(steps: StepRow[]): (Source & { n: number })[] {
  const byUrl = new Map<string, Source & { n: number }>();
  for (const { title, url } of steps.flatMap(sourcesOf)) if (!byUrl.has(url)) byUrl.set(url, { n: byUrl.size + 1, title, url });
  return [...byUrl.values()];
}

/** The steps without source `n`: neither its name nor what was read from it is left. Null when they have no such source. */
export function removeSource(steps: StepRow[], n: number): StepRow[] | null {
  const gone = numberSources(steps).find((source) => source.n === n);
  if (!gone) return null;
  return steps.map((step) => {
    const sources = sourcesOf(step);
    if (!sources.some(({ url }) => url === gone.url)) return step;
    const left = sources.filter(({ url }) => url !== gone.url);
    // The text for the model is written anew from what was read on the pages that are left.
    const summary = left.map(({ title, url, date, excerpt }) => [`From ${title} (${url}${date ? `, ${date}` : ""}):`, excerpt].filter(Boolean).join("\n")).join("\n\n");
    const { query } = Object((step.output as ToolOutput).result);
    return { ...step, output: { result: { query, summary: summary || "The person removed the only page that was found.", sources: left.map(({ title }) => title) }, sources: left } };
  });
}
