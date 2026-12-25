import { getAuth } from "@clerk/nextjs/server";
import { after, NextResponse } from "next/server";
import { errorSummary } from "@/lib/errorSummary";
import { route } from "@/lib/http/route";
import { findRun } from "@/lib/runs/chats";
import { follow, work } from "@/lib/runs/deps";

export const maxDuration = 300;

/** Before a worker in this function hands its run over (270 s), so that the browser is already reading elsewhere by then. */
const OPEN_MS = 260_000;
const HEARTBEAT_MS = 15_000;

/** A run's events as Server-Sent Events, from after the last one the browser saw. */
export const GET = route(async (req, { params }: { params: Promise<{ id: string }> }) => {
  const startedAt = Date.now();
  const { userId } = getAuth(req);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const run = await findRun(id, userId);
  if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // The header is newer: a browser that reconnects by itself repeats the address it began with.
  const seen = req.headers.get("last-event-id") || req.nextUrl.searchParams.get("after") || "0";
  const last = Number(seen);
  if (!/^\d+$/.test(seen) || last > run.seq) return NextResponse.json({ error: "Unknown event number" }, { status: 400 });
  // This status keeps EventSource from connecting again.
  if (last === run.seq && ["done", "failed", "stopped"].includes(run.status)) return new Response(null, { status: 204 });

  const encoder = new TextEncoder();
  const closing = new AbortController();
  let controller: ReadableStreamDefaultController;
  let heartbeat: NodeJS.Timeout, limit: NodeJS.Timeout;
  /** Closes the stream at once, without waiting for the reader, whose query may never be answered. */
  const stop = () => {
    if (closing.signal.aborted) return;
    clearInterval(heartbeat);
    clearTimeout(limit);
    closing.abort();
    try {
      controller.close();
    } catch {
      // The browser closed it first.
    }
  };
  let working = false;
  const onClaimable = () => {
    if (working) return;
    working = true;
    // Started at once, not after the answer, and the server is kept until it is done even if the browser leaves.
    after(work(id, startedAt).finally(() => (working = false)));
  };

  const stream = new ReadableStream({
    async start(own) {
      controller = own;
      const write = (text: string) => controller.enqueue(encoder.encode(text));
      write("retry: 1000\n\n");
      heartbeat = setInterval(() => write(": still here\n\n"), HEARTBEAT_MS);
      limit = setTimeout(stop, OPEN_MS - (Date.now() - startedAt));
      try {
        for await (const { seq, type, data } of follow(id, last, { signal: closing.signal, onClaimable })) {
          if (closing.signal.aborted) break;
          write(`id: ${seq}\ndata: ${JSON.stringify({ type, data })}\n\n`);
        }
      } catch (error) {
        if (!closing.signal.aborted) console.error(`Reading run ${id} failed:`, errorSummary(error));
      }
      stop();
    },
    cancel: stop,
  });

  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
  });
});
