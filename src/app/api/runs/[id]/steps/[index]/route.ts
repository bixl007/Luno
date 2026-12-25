import { getAuth } from "@clerk/nextjs/server";
import { after, NextResponse } from "next/server";
import { db } from "@/lib/db/sql";
import { finishWaiting } from "@/lib/engine/store";
import { readBody, route } from "@/lib/http/route";
import { pythonOutput } from "@/lib/runs/branches";
import { findRun } from "@/lib/runs/chats";
import { work } from "@/lib/runs/deps";

export const maxDuration = 300;

const MAX_RESULT_CHARS = 1_000_000;

/** What came out of the code the browser ran for a run that waits for it. It counts once; the run then goes on. */
export const POST = route(async (req, { params }: { params: Promise<{ id: string; index: string }> }) => {
  const startedAt = Date.now();
  const { userId } = getAuth(req);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id, index } = await params;
  if (!/^\d{1,4}$/.test(index) || !(await findRun(id, userId))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = await readBody(req);
  const output = body && pythonOutput(body);
  if (!output) return NextResponse.json({ error: "Invalid result" }, { status: 400 });
  if (JSON.stringify(body).length > MAX_RESULT_CHARS) return NextResponse.json({ error: "The result is larger than 1 MB." }, { status: 413 });

  if (!(await finishWaiting(db, { runId: id, userId, index: Number(index), output }))) {
    // The page may send a result again because the first answer was lost. The step then has one, and it stays.
    const [finished] = await db.query(`SELECT 1 FROM "RunStep" WHERE "runId" = $1::text AND index = $2::int AND output IS NOT NULL`, [id, Number(index)]);
    if (!finished) return NextResponse.json({ error: "Nobody waits for this result." }, { status: 409 });
  }
  after(() => work(id, startedAt));
  return NextResponse.json({ success: true });
});
