import { getAuth } from '@clerk/nextjs/server';
import prisma from '@/lib/db/prisma';
import { NextResponse } from 'next/server';
import { readId, route } from '@/lib/http/route';
import { listChats } from '@/lib/runs/chats';

export const GET = route(async (req) => {
  const { userId } = getAuth(req);
  if (!userId) return NextResponse.json([], { status: 401 });
  return NextResponse.json(await listChats(userId));
});

export const DELETE = route(async (req) => {
  const { userId } = getAuth(req);
  const chatId = req.nextUrl.searchParams.get('chatId');
  if (!userId || !chatId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = readId(chatId);
  if (!id) return NextResponse.json({ error: 'Invalid chat id' }, { status: 400 });
  const chat = await prisma.chat.findUnique({ where: { id } });
  if (!chat || chat.userId !== userId) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  await prisma.chat.delete({ where: { id } });
  return NextResponse.json({ success: true });
});
