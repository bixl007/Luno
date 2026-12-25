"use client";

import { Check, ChevronRight, Loader2, RotateCcw, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import type { Activity } from "@/lib/http/runFollower";
import { cn } from "@/lib/utils";
import { checkSaved } from "./pythonOutput";
import type { PythonOutput, RunSteps, Step, StepChange } from "./types";
import { resultKey } from "./usePython";

type Load = (url: string) => Promise<Response>;

/** The steps of a finished answer, their Python output checked; `undefined` while loading, `null` when they could not be loaded. */
export function useSteps(runId: string | null, load: Load): RunSteps | null | undefined {
  const [loaded, setLoaded] = useState<{ runId: string; steps: RunSteps | null } | null>(null);
  useEffect(() => {
    if (!runId) return;
    let isWanted = true;
    load(`/api/runs/${runId}/steps`)
      .then((res) => (res.ok ? (res.json() as Promise<RunSteps>) : null))
      .then((run) => run && { ...run, steps: run.steps.map((step) => (step.output ? { ...step, output: checkSaved(step.output) } : step)) })
      .catch(() => null)
      .then((steps) => isWanted && setLoaded({ runId, steps }));
    return () => {
      isWanted = false;
    };
  }, [runId, load]);
  return loaded?.runId === runId ? loaded.steps : undefined;
}

const seconds = (value: number | null | undefined) => (value == null ? "" : `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)} s`);
const times = (n: number) => (n === 1 ? "once" : `${n} times`);

/** "Searched 2 times, read 3 pages". */
function summaryOf({ steps }: RunSteps): string {
  const searches = steps.filter((s) => s.name === "web_search").length;
  const pages = new Set(steps.flatMap((s) => s.sources?.map((source) => source.url) ?? [])).size;
  const programs = steps.filter((s) => s.name === "run_python").length;
  const parts = [searches && `searched ${times(searches)}`, pages && `read ${pages} ${pages === 1 ? "page" : "pages"}`, programs && `ran Python ${times(programs)}`].filter(Boolean);
  const text = parts.join(", ") || "answered without looking anything up";
  return text[0].toUpperCase() + text.slice(1);
}

export function PythonResult({ code, output }: { code?: string; output?: PythonOutput }) {
  const box = "scrollbar-quiet max-h-60 overflow-auto rounded-lg border border-border bg-code p-2.5 font-mono text-xs leading-5 whitespace-pre-wrap break-words";
  const failure = output?.error || output?.stderr;
  return (
    <div className="mt-1.5 space-y-1.5">
      {code && (
        <details>
          <summary className="cursor-pointer text-xs text-subtle-foreground hover:text-foreground">Python code</summary>
          <pre className={cn(box, "mt-1.5 text-foreground")}>{code}</pre>
        </details>
      )}
      {output?.stdout && <pre className={cn(box, "text-foreground")}>{output.stdout}</pre>}
      {failure && <pre className={cn(box, "text-destructive")}>{failure}</pre>}
      {output?.images?.map((image, i) => (
        // eslint-disable-next-line @next/next/no-img-element -- a picture made by the code, held in the page
        <img key={i} src={`data:image/png;base64,${image}`} alt={`Chart ${i + 1} made by the code`} className="max-w-full rounded-lg border border-border bg-white" />
      ))}
    </div>
  );
}

function StateIcon({ state }: { state: string }) {
  if (state === "started" || state === "waiting") return <Loader2 className="mt-1 size-3 shrink-0 animate-spin" aria-label="Running" />;
  if (state === "failed") return <TriangleAlert className="mt-1 size-3 shrink-0 text-destructive" aria-label="Failed" />;
  return <Check className="mt-1 size-3 shrink-0 text-success" aria-label="Done" />;
}

const listStyle = "mt-1.5 ml-1.5 space-y-1.5 border-l border-border pl-3.5 text-sm text-muted-foreground";
const toggleStyle = "-ml-1 flex max-w-full items-center gap-2 rounded-md px-1 py-0.5 text-left text-sm text-muted-foreground transition-colors hover:text-foreground";

/** What Luno is doing now, which opens to everything it did so far for this answer. */
export function LiveActivity({ status, activity }: { status?: string | null; activity: Activity[] }) {
  const [isOpen, setIsOpen] = useState(false);
  const line = status && (
    <>
      <span className="flex shrink-0 items-center gap-1" aria-hidden>
        {[0, 1, 2].map((i) => (
          <span key={i} className="size-1.5 animate-dot rounded-full bg-brand" style={{ animationDelay: `${i * 0.15}s` }} />
        ))}
      </span>
      <span role="status" aria-live="polite" className="min-w-0 truncate">
        {status}
      </span>
    </>
  );
  if (!activity.length) return line ? <div className="flex items-center gap-2.5 py-1 text-sm text-muted-foreground">{line}</div> : null;
  return (
    <div className="py-1">
      <button type="button" className={toggleStyle} aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", isOpen && "rotate-90")} aria-hidden />
        {line || (activity.length === 1 ? "1 step" : `${activity.length} steps`)}
      </button>
      {isOpen && (
        <ul className={listStyle}>
          {activity.map((a) => (
            <li key={a.key} className="flex gap-2">
              <StateIcon state={a.state} />
              <div className="min-w-0 flex-1 break-words">
                {a.label}
                {a.code && <PythonResult code={a.code} />}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type StepListProps = {
  run: RunSteps;
  /** Given where an answer can be started again from one of its steps. */
  onRestart?: (step: number, change?: StepChange) => void;
  /** What Python printed and drew is shown in the answer beside this list, which then has only its errors. */
  withoutOutput?: boolean;
};

const small = "rounded-md px-1.5 py-0.5 text-xs text-subtle-foreground transition-colors hover:bg-accent hover:text-foreground";

/** `next` is the step after this one, from which an answer without one of this step's pages starts. */
function StepItem({ step, next, onRestart, withoutOutput }: { step: Step; next?: number } & Omit<StepListProps, "run">) {
  const [query, setQuery] = useState<string | null>(null);
  return (
    <li className="flex gap-2">
      <StateIcon state={step.state} />
      <div className="min-w-0 flex-1 break-words">
        <p>
          {step.kind === "model" ? "Thinking and writing" : step.label}
          {step.query && <span className="text-foreground"> “{step.query}”</span>}
          <span className="ml-2 text-xs text-subtle-foreground tabular-nums">{seconds(step.seconds)}</span>
        </p>
        {step.sources && step.sources.length > 0 && (
          <ul className="mt-1 space-y-0.5 text-xs">
            {step.sources.map((s) => (
              <li key={s.n} className="flex items-center gap-1">
                <span className="min-w-0 flex-1 truncate">
                  [{s.n}] {s.title}
                </span>
                {onRestart && next !== undefined && (
                  <button type="button" className={cn(small, "shrink-0")} onClick={() => onRestart(next, { removeSource: s.n })} aria-label={`Answer again without source ${s.n}`}>
                    Leave out
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {(step.code || step.output) && <PythonResult code={step.code} output={withoutOutput && step.output ? { ...step.output, stdout: "", images: [] } : step.output} />}
        {onRestart && query === null && (
          <div className="mt-0.5 -ml-1.5 flex flex-wrap">
            <button type="button" className={cn(small, "flex items-center gap-1")} onClick={() => onRestart(step.index)}>
              <RotateCcw className="size-3" aria-hidden />
              Restart from here
            </button>
            {step.query && step.name === "web_search" && (
              <button type="button" className={small} onClick={() => setQuery(step.query!)}>
                Change search
              </button>
            )}
          </div>
        )}
        {onRestart && query !== null && (
          <form
            className="mt-1.5 flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (query.trim()) onRestart(step.index, { query: query.trim() });
            }}
          >
            <input
              autoFocus
              value={query}
              maxLength={500}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setQuery(null)}
              aria-label="Search for this instead"
              className="h-7 min-w-0 flex-1 rounded-md border border-border-strong bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
            />
            <button type="submit" className="h-7 shrink-0 rounded-md bg-primary px-2 text-xs font-medium text-primary-foreground">
              Search
            </button>
          </form>
        )}
      </div>
    </li>
  );
}

export function StepList({ run, onRestart, withoutOutput }: StepListProps) {
  return (
    <>
      <ul className={listStyle}>
        {run.steps.map((step, i) => (
          <StepItem key={step.index} step={step} next={run.steps[i + 1]?.index} onRestart={onRestart} withoutOutput={withoutOutput} />
        ))}
      </ul>
      {run.takeovers > 0 && <p className="mt-2 text-xs text-subtle-foreground">Another server took over {times(run.takeovers)}.</p>}
      {run.forkOf && <p className="mt-2 text-xs text-subtle-foreground">Started from the steps of an earlier answer.</p>}
    </>
  );
}

type PythonResultsProps = {
  runId?: string | null;
  /** From this visit, by `resultKey`. */
  results: Record<string, PythonOutput>;
  /** The saved steps, once they are loaded. */
  run?: RunSteps | null;
};

/** What the Python of an answer printed and drew, each step once, whether it ran in this visit or is saved. Its errors are for the model, and are with the steps. */
export function PythonResults({ runId, results, run }: PythonResultsProps) {
  const outputs = new Map(run?.steps.flatMap((step) => (step.output ? [[step.index, step.output] as const] : [])));
  for (const [key, output] of Object.entries(results)) {
    if (runId && key.startsWith(resultKey(runId, ""))) outputs.set(Number(key.slice(resultKey(runId, "").length)), output);
  }
  return [...outputs]
    .filter(([, { stdout, images }]) => stdout || images.length)
    .sort(([a], [b]) => a - b)
    .map(([step, { stdout, images }]) => <PythonResult key={step} output={{ stdout, stderr: "", images }} />);
}

type SavedActivityProps = Pick<PythonResultsProps, "results"> & { runId: string; ranPython?: boolean; load: Load };

/** The closed line above a finished answer and its Python output. The steps are loaded when one of the two needs them. */
export function SavedActivity({ runId, ranPython, results, load }: SavedActivityProps) {
  const [isOpen, setIsOpen] = useState(false);
  const run = useSteps(isOpen || ranPython ? runId : null, load);
  return (
    <div className="mb-1">
      <button type="button" className={toggleStyle} aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", isOpen && "rotate-90")} aria-hidden />
        {isOpen && run ? `${summaryOf(run)} · ${seconds(run.seconds)}` : "How Luno answered"}
      </button>
      {isOpen && run && <StepList run={run} withoutOutput />}
      {!run && (isOpen || (ranPython && run === null)) && (
        <p className={listStyle} role="status">
          {run === null ? "The steps couldn't be loaded." : "Loading…"}
        </p>
      )}
      <PythonResults runId={runId} results={results} run={run} />
    </div>
  );
}
