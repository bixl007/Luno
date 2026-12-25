import { getAuth } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';
import { db } from '@/lib/db/sql';
import { route } from '@/lib/http/route';

export const GET = route(async (req) => {
  const { userId } = getAuth(req);
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json(await db.query(`SELECT id, text, "createdAt" FROM "Memory" WHERE "userId" = $1::text ORDER BY id DESC`, [userId]));
});
