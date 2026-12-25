import { getAuth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { route } from "@/lib/http/route";
import { isUuid } from "@/lib/runs/chats";
import { readTimeline } from "@/lib/runs/steps";

/** How an answer was made: its steps, with what they asked, ran and read. */
export const GET = route(async (req, { params }: { params: Promise<{ id: string }> }) => {
  const { userId } = getAuth(req);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const timeline = isUuid(id) ? await readTimeline(id, userId) : null;
  return timeline ? NextResponse.json(timeline) : NextResponse.json({ error: "Not found" }, { status: 404 });
});
