import { getAuth } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';
import { db } from '@/lib/db/sql';
import { readId, route } from '@/lib/http/route';

export const DELETE = route(async (req, { params }: { params: Promise<{ id: string }> }) => {
  const { userId } = getAuth(req);
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = readId((await params).id);
  if (!id) return NextResponse.json({ error: 'Invalid memory id' }, { status: 400 });
  const deleted = await db.query(`DELETE FROM "Memory" WHERE id = $1::int AND "userId" = $2::text RETURNING id`, [id, userId]);
  return deleted.length ? NextResponse.json({ success: true }) : NextResponse.json({ error: 'Not found' }, { status: 404 });
});
