import { getAuth } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';
import { readId, route } from '@/lib/http/route';
import { openChat } from '@/lib/runs/chats';

export const GET = route(async (req) => {
  const { searchParams } = req.nextUrl;
  const chatId = searchParams.get('chatId');
  const { userId } = getAuth(req);
  if (!userId || !chatId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = readId(chatId);
  if (!id) return NextResponse.json({ error: 'Invalid chat id' }, { status: 400 });
  const opened = await openChat(id, userId);
  return opened ? NextResponse.json(opened) : NextResponse.json({ error: 'Chat not found' }, { status: 404 });
});
