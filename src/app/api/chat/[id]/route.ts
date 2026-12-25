import { getAuth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { readBody, readId, route } from "@/lib/http/route";
import { changeChat } from "@/lib/runs/chats";

const MAX_TITLE_CHARS = 100;

/** Renames or pins a chat, or moves it to another branch. */
export const PATCH = route(async (req, { params }: { params: Promise<{ id: string }> }) => {
  const { userId } = getAuth(req);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const id = readId((await params).id);
  const body = await readBody(req);
  if (!id || !body) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const { pinned } = body;
  const title = typeof body.title === "string" ? body.title.replace(/\s+/g, " ").trim() : body.title;
  const leafId = body.leafId === undefined ? undefined : readId(body.leafId);
  if (title === undefined && pinned === undefined && leafId === undefined) return NextResponse.json({ error: "Nothing to change" }, { status: 400 });
  if (title !== undefined && (typeof title !== "string" || !title || title.length > MAX_TITLE_CHARS)) {
    return NextResponse.json({ error: `A title has 1 to ${MAX_TITLE_CHARS} characters.` }, { status: 400 });
  }
  if ((pinned !== undefined && typeof pinned !== "boolean") || leafId === null) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  return (await changeChat(id, userId, { title, pinned, leafId })) ? NextResponse.json({ success: true }) : NextResponse.json({ error: "Not found" }, { status: 404 });
});
