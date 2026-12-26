import { ReadableStream } from "node:stream/web";
import { after, NextResponse } from "next/server";
import { errorSummary } from "@/lib/errorSummary";
import { labRoute, notFound } from "@/lib/lab/route";
import { findRun, writerOf } from "@/lib/lab/runs";
import { workOnLabRun } from "@/lib/lab/worker";
import { follow } from "@/lib/runs/deps";

export const maxDuration = 300;

/** Before a worker in this function hands its run over (270 s), so that the browser is already reading elsewhere by then. */
const OPEN_MS = 260_000;

/** The log of a visitor's run as Server-Sent Events, from after the last one the browser saw, with who wrote each and when. */
export const GET = labRoute(async (req, visitor, { params }: { params: Promise<{ id: string }> }) => {
  const startedAt = Date.now();
  const { id } = await params;
  const run = visitor && (await findRun(id, visitor));
  if (!run) return notFound();
  // The header is newer: a browser that reconnects by itself repeats the address it began with.
  const seen = req.headers.get("last-event-id") || req.nextUrl.searchParams.get("after") || "0";
  const last = Number(seen);
  if (!/^\d+$/.test(seen) || last > run.seq) return NextResponse.json({ error: "Unknown event number" }, { status: 400 });
  // This status keeps EventSource from connecting again.
  if (last === run.seq && ["done", "failed", "stopped"].includes(run.status)) return new Response(null, { status: 204 });

  let working: Promise<void> | undefined;
  const onClaimable = () => {
    working ??= workOnLabRun(id, startedAt).finally(() => (working = undefined));
  };
  after(() => working); // keeps the server until the work is done, even if the browser leaves
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(OPEN_MS)]);

  const encoder = new TextEncoder();
  async function* lines() {
    yield encoder.encode("retry: 1000\n\n");
    try {
      for await (const event of follow(id, last, { signal, onClaimable })) {
        const { type, data } = event;
        yield encoder.encode(`id: ${event.seq}\ndata: ${JSON.stringify({ type, data, ...(await writerOf(id, event.seq)) })}\n\n`);
      }
    } catch (error) {
      console.error(`Reading Lab run ${id} failed:`, errorSummary(error)); // the browser connects again
    }
  }
  return new Response(ReadableStream.from(lines()) as BodyInit, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
  });
});
