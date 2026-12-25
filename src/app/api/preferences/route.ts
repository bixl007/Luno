import { getAuth } from '@clerk/nextjs/server';
import { ensureUser } from '@/lib/db/ensureUser';
import prisma from '@/lib/db/prisma';
import { NextResponse } from 'next/server';
import { parsePreferences, readPreferences } from '@/lib/preferences';
import { readBody, route } from '@/lib/http/route';

export const GET = route(async (req) => {
  const { userId } = getAuth(req);
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const user = await prisma.user.findUnique({ where: { id: userId } });
  return NextResponse.json(readPreferences(user?.preferences));
});

export const PUT = route(async (req) => {
  const { userId } = getAuth(req);
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const preferences = parsePreferences(await readBody(req));
  if (!preferences) return NextResponse.json({ error: 'Invalid settings' }, { status: 400 });
  const found = await ensureUser(userId);
  if ('error' in found) return NextResponse.json({ error: found.error }, { status: found.status });
  await prisma.user.update({ where: { id: userId }, data: { preferences } });
  return NextResponse.json(preferences);
});
