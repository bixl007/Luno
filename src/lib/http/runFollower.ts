import { textOf } from "@/lib/engine/transcript";
import type { RunEventBody } from "@/lib/engine/types";

/** Something Luno did for a reply, or a change of server. `code` is Python that is run in this browser. */
export type Activity = { key: string; label: string; state: "started" | "waiting" | "finished" | "failed"; step?: number; code?: string };
/** The reply as it is shown now. `status` says what Luno is doing while no text is arriving. */
export type RunView = { text: string; status: string | null; activity: Activity[] };
export type RunEnd = Extract<RunEventBody, { type: "end" }>["data"];

/** The part of the browser's EventSource that is used. */
export type EventStream = {
  readonly readyState: number;
  onopen: ((event: any) => void) | null;
  onmessage: ((event: any) => void) | null;
  onerror: ((event: any) => void) | null;
  close(): void;
};

export type FollowerDeps = {
  open(url: string): EventStream;
  /** The HTTP status an address answers with, or 0 when it cannot be reached. EventSource does not tell. */
  check(url: string): Promise<number>;
  refreshSignIn(): Promise<unknown>;
  /** Reveal the text at an even speed instead of in the groups it arrives in. */
  steady: boolean;
  onView(view: RunView): void;
  onEnd(end: RunEnd): void;
  /** Nothing more can be read here: the reply ended or was deleted. The chat has to be loaded again to know. */
  onGone(): void;
};

export const THINKING = "Luno is thinking…";

// 204: ended, and everything was sent. 400: it has no event with this number. 404: deleted.
const FINAL_ANSWERS = [204, 400, 404];
const CLOSED = 2; // EventSource.CLOSED
const LONGEST_WAIT_MS = 15_000;
// Re-rendering the markdown for every word makes the screen flicker.
const TICK_MS = 60;
// Text arrives in groups a few hundred milliseconds apart; each group is spread over about that time.
const REVEAL_MS = 400;
// Text that stops for this long looks finished, for example while another server takes over.
const QUIET_MS = 2500;

/** Follows one reply from its first event until it ends, across lost connections and expired sign-ins. */
export class RunFollower {
  private events: RunEventBody[] = [];
  private runningTools = new Map<number, string>();
  private activity: Activity[] = [];
  private lastSeq = 0;
  private stream!: EventStream;
  private failures = 0;
  private reconnecting = false;
  private closed = false;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private quiet = false;
  private quietTimer?: ReturnType<typeof setTimeout>;

  private target = "";
  private shown = "";
  /** Characters to reveal per millisecond. */
  private speed = 0;
  private tick?: ReturnType<typeof setTimeout>;
  private tickSetAt = 0;

  constructor(private runId: string, private deps: FollowerDeps) {
    this.connect();
  }

  close() {
    this.closed = true;
    this.stream.close();
    clearTimeout(this.retryTimer);
    clearTimeout(this.quietTimer);
    clearTimeout(this.tick);
  }

  private get url() {
    return `/api/runs/${this.runId}/events?after=${this.lastSeq}`;
  }

  private connect() {
    const stream = (this.stream = this.deps.open(this.url));
    stream.onopen = () => this.setReconnecting(false);
    stream.onmessage = (event: MessageEvent<string>) => {
      this.failures = 0;
      this.receive(Number(event.lastEventId), JSON.parse(event.data));
    };
    stream.onerror = () => {
      if (this.closed) return;
      this.setReconnecting(true);
      // After a dropped connection the browser reconnects by itself; after an error response it never does.
      if (stream.readyState === CLOSED) this.retry();
    };
  }

  private retry() {
    this.stream.close();
    const wait = Math.min(1000 * 2 ** this.failures++, LONGEST_WAIT_MS);
    this.retryTimer = setTimeout(async () => {
      await this.deps.refreshSignIn().catch(() => {}); // the check below shows whether it was needed
      if (this.closed) return;
      const status = await this.deps.check(this.url);
      if (this.closed) return;
      if (status === 200) this.connect();
      else if (FINAL_ANSWERS.includes(status)) {
        this.close();
        this.deps.onGone();
      } else this.retry();
    }, wait);
  }

  private setReconnecting(value: boolean) {
    if (this.reconnecting === value) return;
    this.reconnecting = value;
    this.scheduleTick();
  }

  private receive(seq: number, event: RunEventBody) {
    if (this.closed || seq <= this.lastSeq) return;
    this.lastSeq = seq;
    if (event.type === "end") {
      this.close();
      this.deps.onEnd(event.data);
      return;
    }
    if (event.type === "step" && event.data.kind === "tool") {
      const { step, label, state, input } = event.data;
      if (state === "started" || state === "waiting") this.runningTools.set(step, label);
      else this.runningTools.delete(step);
      const known = this.activity.find((a) => a.step === step);
      const now: Activity = { key: `step-${step}`, step, label, state, code: input?.code ?? known?.code };
      this.activity = known ? this.activity.map((a) => (a === known ? now : a)) : [...this.activity, now];
    } else if (event.type === "takeover") {
      this.runningTools.clear();
      this.activity = [...this.activity, { key: `takeover-${event.data.epoch}`, label: "Server stopped. Continued on another one", state: "finished" }];
    }
    this.events.push(event);
    this.quiet = false;
    clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => {
      this.quiet = true;
      this.scheduleTick();
    }, QUIET_MS);
    this.scheduleTick();
  }

  private scheduleTick() {
    if (this.tick !== undefined) return;
    this.tickSetAt = Date.now();
    this.tick = setTimeout(() => {
      this.tick = undefined;
      this.reveal(Date.now() - this.tickSetAt);
      this.deps.onView({ text: this.shown, status: this.status(), activity: this.activity });
      if (!this.shown.startsWith(this.target)) this.scheduleTick();
    }, TICK_MS);
  }

  private reveal(elapsedMs: number) {
    const target = textOf(this.events);
    if (target !== this.target) {
      this.target = target;
      this.speed = (target.length - this.shown.length) / REVEAL_MS;
    }
    // After a reset the old text stays until the new text says something else, so the screen never goes blank.
    if (this.shown.startsWith(target)) return;
    if (!this.deps.steady || !target.startsWith(this.shown)) {
      this.shown = target;
      return;
    }
    let length = this.shown.length + Math.max(1, Math.ceil(this.speed * elapsedMs));
    if (/[\ud800-\udbff]/.test(target.charAt(length - 1))) length++; // not half an emoji
    this.shown = target.slice(0, length);
  }

  private status(): string | null {
    if (this.reconnecting) return "Reconnecting…";
    const tool = [...this.runningTools.values()].at(-1);
    if (tool) return `${tool}…`;
    const last = this.events.at(-1);
    if (this.events.findLast((event) => event.type !== "step")?.type === "takeover") return "Picking up where it left off…";
    const writing = last?.type === "text" || (last?.type === "step" && last.data.kind === "model" && last.data.state === "finished");
    return writing && !this.quiet && this.shown.trim() ? null : THINKING;
  }
}
