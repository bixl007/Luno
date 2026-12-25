import { NextResponse } from "next/server";
import { labRoute } from "@/lib/lab/route";
import { recording } from "@/lib/lab/runs";

export const GET = labRoute(async () => NextResponse.json({ recording: await recording() }));
