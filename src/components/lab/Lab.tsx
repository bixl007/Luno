"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Logo } from "@/components/brand/Logo";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { Button } from "@/components/ui/button";
import type { CrashMode } from "@/lib/lab/config";
import type { LabEvent, LabRun, Recording } from "@/lib/lab/log";
import { QUESTIONS } from "@/lib/lab/questions";
import { LabStage } from "./LabStage";

const RETRY_MS = 1000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `children` stand between the run and the explanation. */
export function Lab({ crashMode, initial, children }: { crashMode: CrashMode; initial: LabRun | null; children?: ReactNode }) {
  const [run, setRun] = useState(initial);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [events, setEvents] = useState<LabEvent[]>([]);
  const [connected, setConnected] = useState(true);
  const [starting, setStarting] = useState(false);
  const [crashing, setCrashing] = useState(false);
  /** Roughly when the crash was, by this page's own clock: only for the stopwatch. */
  const [crashSeenAt, setCrashSeenAt] = useState<number | null>(null);
  const heardAt = useRef(0);
  const [problem, setProblem] = useState("");
  /** Why a recording is shown although a live run was asked for. */
  const [notice, setNotice] = useState("");
  const stage = useRef<HTMLHeadingElement>(null);

  const live = run && !recording ? run.id : null;
  const ended = events.at(-1)?.type === "end";

  useEffect(() => {
    if (!live) return;
    let last = 0;
    let failures = 0;
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout>;
    const open = () => {
      source = new EventSource(`/api/lab/runs/${live}/events?after=${last}`);
      source.onopen = () => {
        failures = 0;
        setConnected(true);
      };
      source.onmessage = (message: MessageEvent<string>) => {
        const event = { seq: Number(message.lastEventId), ...JSON.parse(message.data) } as LabEvent;
        if (event.seq <= last) return;
        last = event.seq;
        heardAt.current = Date.now();
        setEvents((all) => [...all, event]);
        if (event.type === "end") source.close();
      };
      source.onerror = () => {
        setConnected(false);
        // After a dropped connection the browser connects again by itself; after an error response it never does.
        if (source.readyState !== EventSource.CLOSED) return;
        if (++failures < 30) retry = setTimeout(open, RETRY_MS);
        else setProblem("This answer can't be reached any more. Reload the page to start again.");
      };
    };
    open();
    return () => {
      clearTimeout(retry);
      source.close();
    };
  }, [live]);

  // A recording is shown at the speed at which it happened.
  useEffect(() => {
    if (!recording) return;
    const { run, events } = recording;
    const begin = Date.parse(events[0].at);
    const at = (time: string, show: () => void) => setTimeout(show, Date.parse(time) - begin);
    const timers = events.map((event) => at(event.at, () => setEvents((all) => [...all, event])));
    timers.push(at(run.crashedAt!, () => (setRun(run), setCrashSeenAt(Date.now()))));
    return () => timers.forEach(clearTimeout);
  }, [recording]);

  /** Shows what the request gives: a live run or a recording. */
  async function start(request: Promise<Response>) {
    setStarting(true);
    setProblem("");
    try {
      const res = await request;
      const body: { run?: LabRun; recording?: Recording | null; error?: string } = await res.json();
      const next = body.run ?? (body.recording && { ...body.recording.run, crashedAt: null });
      if (!next) return setProblem([body.error, body.recording === null && "There is no recording to show yet."].filter(Boolean).join(" ") || "That didn't work.");
      setEvents([]);
      setCrashing(false);
      setCrashSeenAt(null);
      setConnected(true);
      setRecording(body.recording ?? null);
      setNotice(body.error ?? "");
      setRun(next);
      requestAnimationFrame(() => {
        stage.current?.focus({ preventScroll: true });
        stage.current?.closest("section")?.scrollIntoView();
      });
    } catch {
      setProblem("The server can't be reached. Please try again.");
    } finally {
      setStarting(false);
    }
  }

  async function crash(id: string) {
    const pressedAt = Date.now();
    setCrashing(true);
    setProblem("");
    // The server that is asked may be the one that ends, so no answer is not a failure: another one knows the time.
    for (let tries = 0; tries < 20; tries++, await wait(300)) {
      const res = await fetch(`/api/lab/runs/${id}/crash`, { method: "POST" }).catch(() => null);
      if (!res || res.status >= 500) continue;
      if (!res.ok) break;
      const { crashedAt } = await res.json();
      setCrashSeenAt(Math.max(pressedAt, heardAt.current)); // this answer may have taken seconds to get here
      return setRun((run) => run && { ...run, crashedAt });
    }
    setCrashing(false);
    setProblem("That came too late or too early: nobody was writing this answer at that moment.");
  }

  const busy = starting || (run !== null && !ended);
  return (
    <div className="min-h-dvh">
      <header className="border-b border-border/60">
        <div className="mx-auto flex h-14 w-full max-w-7xl items-center justify-between px-4 sm:px-8">
          <p className="flex items-center gap-3">
            <Logo />
            <span className="border-l border-border-strong pl-3 text-sm font-medium text-muted-foreground">Crash Lab</span>
          </p>
          <ThemeToggle />
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl px-4 pb-20 sm:px-8">
        <section aria-labelledby="lab-title" className="pt-10 pb-8">
          <h1 id="lab-title" className="font-display text-4xl leading-tight text-balance sm:text-5xl">
            {crashMode === "exit" ? "Crash the server. Keep the answer." : "Stop the writer. Keep the answer."}
          </h1>
          <p className="mt-3 max-w-3xl text-lg leading-relaxed text-pretty text-muted-foreground">
            Pick a question. While the answer is being written, {crashMode === "exit" ? "end the server process that writes it" : "stop the worker that writes it"}, and watch another worker finish it.
          </p>
          <h2 className="mt-7 text-base font-semibold">Pick a question</h2>
          <ul className="mt-3 grid gap-3 sm:grid-cols-2">
            {QUESTIONS.map((question, i) => (
              <li key={question}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => start(fetch("/api/lab/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: i }) }))}
                  className="h-full w-full rounded-xl border border-border-strong bg-card px-4 py-3 text-left text-base font-medium shadow-xs transition-colors hover:bg-accent disabled:opacity-60 disabled:hover:bg-card"
                >
                  {question}
                </button>
              </li>
            ))}
          </ul>
          <Button variant="link" className="mt-3 px-0 text-base" disabled={busy} onClick={() => start(fetch("/api/lab/recording"))}>
            Or watch a recording of an earlier run
          </Button>
          <p role="alert" className="mt-4 text-base text-destructive empty:hidden">{problem}</p>
        </section>

        {run && (
          <LabStage
            headingRef={stage}
            run={run}
            events={events}
            recorded={recording !== null}
            notice={notice}
            connected={connected}
            crashing={crashing}
            crashSeenAt={crashSeenAt}
            onCrash={() => crash(run.id)}
          />
        )}

        {children}

        <Explanation crashMode={crashMode} />
      </main>
    </div>
  );
}

function Explanation({ crashMode }: { crashMode: CrashMode }) {
  const steps = [
    ["Save first, then show", "Every piece of the answer goes into a numbered log in the database before you see it. What you have read is never only in a server's memory."],
    ["A claim that runs out", "The worker that writes an answer holds a claim on it for 8 seconds and keeps renewing it. A crashed worker cannot renew, so its claim runs out by itself."],
    ["Only one writer counts", "Whoever takes over raises the epoch by one, reads what is saved and writes on. The database refuses anything that still arrives under an old epoch."],
  ];
  return (
    <div className="mt-14 grid gap-12 border-t border-border pt-10 lg:grid-cols-2">
      <section aria-labelledby="lab-how">
        <h2 id="lab-how" className="font-display text-3xl">Why nothing is lost</h2>
        <ol className="mt-5 space-y-5">
          {steps.map(([title, text], i) => (
            <li key={title} className="flex gap-4">
              <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-soft text-sm font-semibold text-brand">{i + 1}</span>
              <div>
                <h3 className="text-base font-semibold">{title}</h3>
                <p className="mt-1 text-base leading-relaxed text-muted-foreground">{text}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
      <section aria-labelledby="lab-real">
        <h2 id="lab-real" className="font-display text-3xl">What is real here</h2>
        <ul className="mt-5 list-disc space-y-3 pl-5 text-base leading-relaxed text-muted-foreground">
          {crashMode === "exit" ? (
            <li>
              <strong className="font-semibold text-foreground">The crash.</strong> The button ends the server process itself. Instead of its next write the process notes the time and exits. It hands nothing over and warns nobody. If your page was connected to that process, the connection breaks as well and the page connects again.
            </li>
          ) : (
            <li>
              <strong className="font-semibold text-foreground">The crash, with one difference.</strong> Here the server process itself keeps running. The button makes the worker inside it stop for good: instead of its next write it notes the time, then it saves nothing, hands nothing over and stops renewing its claim. Another worker takes over, possibly in the same process.
            </li>
          )}
          <li><strong className="font-semibold text-foreground">The numbers.</strong> All times in the log are the database&rsquo;s own, and the seconds are measured between them. Only the stopwatch that runs while you wait is your browser&rsquo;s.</li>
          <li><strong className="font-semibold text-foreground">The speed is not.</strong> Text is slowed down to reading speed, so that there is time to press the button. The recovery is not slowed down.</li>
          <li>
            {crashMode === "exit"
              ? "You can only crash your own answer. One process can serve several visitors: if it was also writing someone else's answer, that one stops too and recovers the same way. In the same way their crash can stop yours."
              : "You can only crash your own answer."}
          </li>
          <li>When an AI writes the answer, it is asked to go on from the exact point. It usually reads well, but it can repeat a phrase.</li>
        </ul>
      </section>
    </div>
  );
}
