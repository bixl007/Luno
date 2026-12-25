import { setTimeout as wait } from "node:timers/promises";
import { NextResponse } from "next/server";
import { labRoute, notFound } from "@/lib/lab/route";
import { askForCrash } from "@/lib/lab/runs";

/** A worker writes at least every 2 seconds, and crashes instead of its next write. */
const WAIT_MS = 4000;

/**
 * Crashes the worker of the visitor's run and answers when it happened. This server may be the one that ends, and then
 * there is no answer: asking again is safe and finds the time.
 */
export const POST = labRoute(async (_req, visitor, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  for (const until = Date.now() + WAIT_MS; ; await wait(100)) {
    const run = visitor && (await askForCrash(id, visitor));
    if (!run) return notFound();
    if (run.crashedAt) return NextResponse.json({ crashedAt: run.crashedAt });
    if (run.status !== "running" || Date.now() > until) return NextResponse.json({ error: "Nobody is writing this answer right now." }, { status: 409 });
  }
});
