import { after, NextResponse } from "next/server";
import { readBody } from "@/lib/http/route";
import { QUESTIONS } from "@/lib/lab/questions";
import { labRoute } from "@/lib/lab/route";
import { activeRun, recording, startRun } from "@/lib/lab/runs";
import { newVisitor, VISITOR_COOKIE } from "@/lib/lab/visitor";
import { workOnLabRun } from "@/lib/lab/worker";

// The answer is written after the response, in the same function.
export const maxDuration = 300;

export const POST = labRoute(async (req, visitor) => {
  const startedAt = Date.now();
  const question = (await readBody(req))?.question;
  if (!Number.isInteger(question) || !(question in QUESTIONS)) return NextResponse.json({ error: "Choose one of the questions" }, { status: 400 });

  const active = visitor && (await activeRun(visitor));
  if (active) return NextResponse.json({ run: active });

  const { id, cookie } = visitor ? { id: visitor, cookie: null } : newVisitor();
  const run = await startRun(id, question);
  if (!run) return NextResponse.json({ error: "Today's live runs are used up. The count starts again at midnight UTC.", recording: await recording(question) }, { status: 429 });
  after(() => workOnLabRun(run.id, startedAt));

  const res = NextResponse.json({ run }, { status: 201 });
  if (cookie) res.cookies.set(VISITOR_COOKIE, cookie, { httpOnly: true, sameSite: "strict", secure: req.nextUrl.protocol === "https:", path: "/", maxAge: 24 * 3600 });
  return res;
});
