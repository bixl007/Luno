import { getAuth } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';
import { ReadableStream, TextEncoderStream } from 'node:stream/web'; // the browser type lacks `from`
import { db } from '@/lib/db/sql';
import { route } from '@/lib/http/route';
import { exportData } from '@/lib/runs/exportData';

export const maxDuration = 300;

export const GET = route(async (req) => {
  const { userId } = getAuth(req);
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = ReadableStream.from(exportData(db, userId)).pipeThrough(new TextEncoderStream());
  return new Response(body as BodyInit, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="luno-data-${new Date().toISOString().slice(0, 10)}.json"`,
      'Cache-Control': 'private, no-store',
    },
  });
});
