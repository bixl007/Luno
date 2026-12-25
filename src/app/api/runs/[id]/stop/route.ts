import { getAuth } from "@clerk/nextjs/server";
import { after, NextResponse } from "next/server";
import { db } from "@/lib/db/sql";
import { requestStop } from "@/lib/engine/store";
import { route } from "@/lib/http/route";
import { findRun } from "@/lib/runs/chats";
import { work } from "@/lib/runs/deps";

export const maxDuration = 300;

export const POST = route(async (req, { params }: { params: Promise<{ id: string }> }) => {
  const startedAt = Date.now();
  const { userId } = getAuth(req);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const asked = (await findRun(id, userId)) && (await requestStop(db, id, userId));
  if (!asked) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // No worker will see the request, so this one takes the run and ends it.
  if (asked.claimable) after(() => work(id, startedAt));
  return NextResponse.json({ success: true });
});
