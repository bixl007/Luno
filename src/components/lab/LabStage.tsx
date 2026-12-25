"use client";

import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { Check, X, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { RunEventBody } from "@/lib/engine/types";
import { readLog, type LabEvent, type LabRun } from "@/lib/lab/log";
import { QUESTIONS } from "@/lib/lab/questions";
import { cn } from "@/lib/utils";

type Props = {
  run: LabRun;
  events: LabEvent[];
  recorded: boolean;
  /** Why a recording is shown although a live run was asked for. */
  notice: string;
  connected: boolean;
  crashing: boolean;
  crashSeenAt: number | null;
  onCrash: () => void;
  headingRef?: Ref<HTMLHeadingElement>;
};

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const timeOf = (at: string) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3 });

/** One answer: what is happening, the numbers, the answer and its log beside it. */
export function LabStage({ run, events, recorded, notice, connected, crashing, crashSeenAt, onCrash, headingRef }: Props) {
  const { answer, rows, crashed, recoveryMs, matches } = readLog(run, events);
  const last = events.at(-1);
  const writers = events.filter((event, i) => event.epoch !== events[i - 1]?.epoch).map((event) => event.worker);
  const writer = last && `process ${last.worker}`;
  const waiting = run.crashedAt !== null && recoveryMs === null && last?.type !== "end";
  // Its own last note is all the log knows of a crash.
  const crashNote = run.crashMode === "exit" ? `Process ${crashed}: told to crash, ending now` : `Worker in process ${crashed}: told to stop without cleaning up`;
  const crash = run.crashMode === "exit" ? "crash" : "stop"; // no process crashes when only its worker stops

  const status = (() => {
    if (last?.type === "end") {
      if (last.data.status !== "done") return "The answer ended with an error, which its text describes. You can watch a recorded run instead.";
      return run.crashedAt === null && writers.length === 1 ? "The answer is finished. Nobody interrupted it." : `The answer is finished, by ${writer}.`;
    }
    if (waiting && last?.type === "takeover") return `${capital(writer!)} took over. It has read what was saved and is writing on.`;
    if (waiting) return `Nothing has come from process ${crashed} since it was told to ${crash}. Its claim runs out 8 seconds after its last sign of life. Then another worker can take over.`;
    if (crashing && run.crashedAt === null) return `The ${crash} is ordered. It happens instead of the next write.`;
    if (!connected) return "The connection broke. Connecting to a server again…";
    if (!last) return "Waiting for a worker to begin…";
    if (last.type === "takeover") return `${capital(writer!)} took over: the worker before it had not renewed its claim.`;
    if (recoveryMs !== null) return `${capital(writer!)} is writing the rest.`;
    return `${capital(writer!)} is writing.`;
  })();

  return (
    <section aria-labelledby="lab-stage" className="scroll-mt-4 space-y-4">
      <div className="flex flex-col gap-4 rounded-xl border border-border-strong bg-card p-4 shadow-sm sm:p-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 empty:hidden">
            {recorded && <Badge>Recorded</Badge>}
            {run.standIn && <Badge>Stand-in text, real {crash} and recovery</Badge>}
          </div>
          <h2 id="lab-stage" ref={headingRef} tabIndex={-1} className="mt-1 text-2xl font-semibold text-balance outline-none">
            {QUESTIONS[run.question]}
          </h2>
          <p role="status" className="mt-1 text-lg leading-snug text-muted-foreground lg:min-h-[3.1rem]">{status}</p>
        </div>
        {!recorded && (
          <Button
            variant="destructive"
            size="lg"
            className="w-full text-base aria-disabled:pointer-events-none aria-disabled:opacity-50 lg:w-auto"
            // Not `disabled`, which would drop the keyboard focus the moment it is pressed.
            aria-disabled={!last || last.type === "end" || crashing || run.crashedAt !== null}
            onClick={(event) => event.currentTarget.ariaDisabled !== "true" && onCrash()}
          >
            <Zap aria-hidden /> {run.crashMode === "exit" ? "Crash the server" : "Stop the worker"}
          </Button>
        )}
      </div>

      {(recorded || run.standIn) && (
        <p className="text-base leading-relaxed text-muted-foreground">
          {recorded && notice && `${notice} `}
          {recorded && events[0] && `This is not live. It is the log of a real run from ${new Date(events[0].at).toLocaleDateString("en-GB", { dateStyle: "long" })}, at the speed at which it happened. `}
          {run.standIn && `No AI wrote this text: it was prepared in advance. The ${crash}, the log and the recovery are real.`}
        </p>
      )}

      <dl className="grid gap-3 sm:grid-cols-3">
        <Fact label="Written by process">{writers.join(" → ") || "–"}</Fact>
        <Fact label={recoveryMs === null ? `Since the ${crash}` : `From the ${crash} to the next words`} strong={recoveryMs !== null}>
          {recoveryMs !== null ? seconds(recoveryMs) : waiting && crashSeenAt !== null ? <Stopwatch since={crashSeenAt} /> : run.crashedAt !== null && last?.type === "end" && last.data.status === "done" ? "Nothing was left to write" : "–"}
        </Fact>
        <Fact label="Saved answer and log">
          {matches === null ? "–" : matches ? (
            <><Check aria-hidden className="mr-1.5 inline size-5 text-success" />Identical, {answer.length.toLocaleString("en")} characters</>
          ) : (
            <><X aria-hidden className="mr-1.5 inline size-5 text-destructive" />Different</>
          )}
        </Fact>
      </dl>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="The answer">
          <Scroller label="The answer" className="px-5 py-4 text-lg leading-relaxed whitespace-pre-wrap lg:text-xl lg:leading-relaxed" grows={answer.length}>
            {answer ? <p className={cn(last?.type !== "end" && !waiting && "caret")}>{answer}</p> : <p className="text-muted-foreground">Nothing is written yet.</p>}
          </Scroller>
        </Panel>
        <Panel title="Its log in the database">
          <Scroller label="Log of the answer" className="font-mono text-[13px] sm:text-sm xl:text-base" grows={rows.length}>
            <ol>
              {rows.map((row) =>
                row === "crash" ? (
                  <li key="crash" className="border-y border-destructive bg-destructive-soft px-4 py-2 font-semibold text-destructive">
                    {timeOf(run.crashedAt!)} {crashNote}
                  </li>
                ) : (
                  <li key={row.seq} className={cn("flex gap-x-3 border-l-4 px-3 py-0.5", row.epoch > 1 ? "border-brand" : "border-border-strong", row.type === "takeover" && "bg-brand-soft py-2 font-semibold text-brand")}>
                    <span className="w-8 shrink-0 text-right text-muted-foreground">{row.seq}</span>
                    <span className="shrink-0 text-muted-foreground">{timeOf(row.at)}</span>
                    <span className="shrink-0 text-muted-foreground">e{row.epoch}</span>
                    <span className={cn("min-w-0", row.type === "takeover" ? "" : "truncate")}>{describe(row, row.worker)}</span>
                  </li>
                ),
              )}
            </ol>
          </Scroller>
        </Panel>
      </div>
      <p className="text-sm text-muted-foreground">
        Log columns: number, database time, epoch (e1 is the first worker, e2 the one after a takeover), event. Each server process gives itself a random name when it starts.
      </p>
    </section>
  );
}

const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

function describe(event: RunEventBody, worker: string | null): string {
  switch (event.type) {
    case "text": return event.data.text;
    case "step": return `[step ${event.data.state}: ${event.data.label}]`;
    case "reset": return "[the text so far is written again]";
    case "takeover": return `Takeover by process ${worker}`;
    case "end": return `[end: ${event.data.status}, answer saved]`;
  }
}

function Badge({ children }: { children: ReactNode }) {
  return <span className="rounded-full border border-border-strong bg-brand-soft px-2.5 py-0.5 text-sm font-semibold text-brand">{children}</span>;
}

function Fact({ label, strong, children }: { label: string; strong?: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 rounded-xl border border-border bg-card px-4 py-3 sm:block">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className={cn("mt-0.5 text-xl font-semibold tabular-nums", strong && "text-brand")}>{children}</dd>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex h-[22rem] min-w-0 flex-col overflow-hidden rounded-xl border border-border-strong bg-card lg:h-[max(18rem,calc(100dvh-22rem))]">
      <h3 className="border-b border-border px-4 py-2 text-sm font-semibold">{title}</h3>
      {children}
    </div>
  );
}

/** Follows new content unless the reader has scrolled up. Reachable by keyboard, so that it can be scrolled. */
function Scroller({ label, grows, className, children }: { label: string; grows: number; className: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    if (atEnd.current) box.current?.scrollTo({ top: box.current.scrollHeight, behavior: "instant" });
  }, [grows]);
  return (
    <div
      ref={box}
      role="region"
      aria-label={label}
      tabIndex={0}
      onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => void (atEnd.current = scrollHeight - scrollTop - clientHeight < 40)}
      className={cn("scrollbar-quiet min-h-0 flex-1 overflow-y-auto focus-visible:outline-offset-[-2px]", className)}
    >
      {children}
    </div>
  );
}

function Stopwatch({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, []);
  return seconds(Math.max(0, now - since));
}
