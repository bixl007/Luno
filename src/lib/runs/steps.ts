import { tools } from "@/lib/ai/tools";
import { db } from "@/lib/db/sql";
import type { RunStatus, StepRow, ToolCall, ToolOutput } from "@/lib/engine/types";
import { EXPIRED } from "./chats";
import { numberSources } from "./sources";

type Row = StepRow & { seconds: number; label: string | null; state: string | null };
export type ShownStep = {
  index: number;
  kind: "model" | "tool";
  name: string;
  label: string;
  state: string;
  seconds: number;
  query?: string;
  code?: string;
  output?: { stdout: string; stderr: string; images: string[]; error?: string };
  sources?: { n: number; title: string; url: string }[];
};
export type Timeline = { status: RunStatus; seconds: number; takeovers: number; forkOf: string | null; steps: ShownStep[] };

const seconds = (from: string, to: string) => `round(extract(epoch FROM ${to} - ${from})::numeric, 1)::float8`;

/** How this person's run was made, step by step. Null when they have no such run. */
export async function readTimeline(runId: string, userId: string): Promise<Timeline | null> {
  const [run] = await db.query<Omit<Timeline, "steps"> & { steps: Row[] }>(
    `SELECT r.status, r.takeovers, r."forkOf", ${seconds('r."createdAt"', 'COALESCE(r."endedAt", engine_now())')} AS seconds,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object('index', s.index, 'kind', s.kind, 'name', s.name, 'input', s.input, 'output', s.output,
           'seconds', ${seconds('s."startedAt"', 'COALESCE(s."finishedAt", r."endedAt", engine_now())')}, 'label', told.data->'label', 'state', told.data->'state') ORDER BY s.index)
         FROM "RunStep" s LEFT JOIN LATERAL (
           SELECT e.data FROM "RunEvent" e WHERE e."runId" = r.id AND e.type = 'step' AND (e.data->>'step')::int = s.index ORDER BY e.seq DESC LIMIT 1
         ) told ON true WHERE s."runId" = r.id
       ), '[]') AS steps
     FROM "Run" r JOIN "Chat" c ON c.id = r."chatId" WHERE r.id = $1::text AND r."userId" = $2::text AND NOT ${EXPIRED}`,
    [runId, userId]
  );
  if (!run) return null;
  const numbers = new Map(numberSources(run.steps).map(({ n, url }) => [url, n]));
  return { ...run, steps: run.steps.map((step) => show(step, numbers)) };
}

function show({ index, kind, name, input, output, seconds, label, state }: Row, numbers: Map<string, number>): ShownStep {
  const { args = {} } = Object(input) as Partial<ToolCall>;
  const { failed, sources, result, images = [] } = Object(output) as Partial<ToolOutput>;
  const shown: ShownStep = {
    index,
    kind,
    name,
    // A step that was copied from another run has no events of its own.
    label: label ?? (kind === "model" ? "Thinking" : (tools[name]?.label(args) ?? "Using a tool")),
    state: state ?? (failed ? "failed" : output ? "finished" : "started"),
    seconds,
  };
  if (name === "web_search" && typeof args.query === "string") shown.query = args.query;
  if (name === "run_python" && typeof args.code === "string") {
    shown.code = args.code;
    const { stdout, stderr, error } = Object(result);
    if (output) shown.output = { stdout: stdout ?? "", stderr: stderr ?? "", images, ...(error ? { error } : {}) };
  }
  const read = (sources ?? []).flatMap(({ title, url }) => (numbers.has(url) ? [{ n: numbers.get(url)!, title, url }] : []));
  if (read.length) shown.sources = read;
  return shown;
}
