import { NextResponse } from "next/server";
import { labRoute } from "@/lib/lab/route";
import { recording } from "@/lib/lab/runs";

/** Anyone can ask for it as often as they like, so whoever stands in between may answer for a moment. */
const KEEP = "public, max-age=10, s-maxage=60";

export const GET = labRoute(async () => {
  const found = await recording();
  return NextResponse.json({ recording: found }, { headers: { "Cache-Control": found ? KEEP : "no-store" } });
});
