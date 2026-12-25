import { getAuth } from '@clerk/nextjs/server';
import { ensureUser } from '@/lib/db/ensureUser';
import prisma from '@/lib/db/prisma';
import { NextResponse } from 'next/server';
import { generateGeminiResponse, withoutSources } from '@/lib/ai/reply';
import { ndjsonResponse } from '@/lib/http/ndjson';
import { fallbackTitle, generateChatTitle } from '@/lib/ai/title';
import { attachmentNote } from '@/lib/ai/prompt';
import { attachmentMeta, parseAttachments } from '@/lib/attachments';
import { readPreferences } from '@/lib/preferences';
import { readBody, readId, route } from '@/lib/http/route';
import { listChats } from '@/lib/runs/chats';

// Replies that run a web search take several sequential model calls.
export const maxDuration = 60;

const ensureAiUser = () =>
  prisma.user.upsert({
    where: { id: 'luno-ai' },
    update: {},
    create: { id: 'luno-ai', email: 'luno-ai@local', username: 'Luno' },
  });

export const GET = route(async (req) => {
  const { userId } = getAuth(req);
  if (!userId) return NextResponse.json([], { status: 401 });
  const search = req.nextUrl.searchParams.get('q')?.trim() ?? '';
  // Postgres cannot take a null character, and no message has one.
  return NextResponse.json(search.includes('\0') ? [] : await listChats(userId, search.toWellFormed().slice(0, 200).toWellFormed()));
});

export const POST = route(async (req) => {
  const { userId } = getAuth(req);
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await readBody(req);
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  const { title, firstMessage, model, attachments: rawAttachments } = body;
  if (title != null && typeof title !== 'string') return NextResponse.json({ error: 'The title must be text' }, { status: 400 });
  const parsed = parseAttachments(rawAttachments);
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { attachments } = parsed;

  const found = await ensureUser(userId);
  if ('error' in found) return NextResponse.json({ error: found.error }, { status: found.status });

  if (!firstMessage && attachments.length === 0) {
    const chat = await prisma.chat.create({
      data: { userId, title },
      include: { messages: true }
    });
    return NextResponse.json(chat);
  }

  const text: string = typeof firstMessage === 'string' ? firstMessage : '';
  const topic = text.trim() || attachments.map((a) => a.name).join(', ');
  const chat = await prisma.chat.create({
    data: {
      userId,
      // Replaced by a generated title once the reply is done; this is what shows if that fails.
      title: fallbackTitle(topic),
      messages: {
        create: [{ content: text, userId, role: 'user', ...(attachments.length ? { attachments: attachments.map(attachmentMeta) } : {}) }]
      }
    },
    include: { messages: true }
  });

  return ndjsonResponse(async (send) => {
    // Both run alongside the reply, so they add no waiting.
    const titlePromise = generateChatTitle(topic);
    const aiUser = ensureAiUser();
    aiUser.catch(() => {}); // awaited below only when there is a reply to save
    if (attachments.length) send({ type: 'status', text: 'Reading your files…' });
    const aiContent = await generateGeminiResponse(text, null, send, {
      model,
      attachments,
      preferences: readPreferences(found.user.preferences)
    });
    // The database is a network round trip away, so the saves run together and the chat is assembled from what they
    // return instead of being read back: one wait instead of four.
    const title = await titlePromise;
    let assistantMessage = null;
    let saved;
    if (aiContent) {
      await aiUser;
      const newContext = `User: ${text}${attachmentNote(attachments)}\nAI: ${withoutSources(aiContent)}`;
      [assistantMessage, saved] = await Promise.all([
        prisma.message.create({ data: { chatId: chat.id, userId: 'luno-ai', content: aiContent, role: 'assistant' } }),
        prisma.chat.update({ where: { id: chat.id }, data: { title, context: newContext } })
      ]);
    } else {
      saved = await prisma.chat.update({ where: { id: chat.id }, data: { title } });
    }
    send({ type: 'done', data: { ...saved, messages: [...chat.messages, ...(assistantMessage ? [assistantMessage] : [])] } });
  });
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
