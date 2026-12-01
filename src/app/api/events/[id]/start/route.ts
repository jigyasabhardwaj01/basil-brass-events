/**
 * POST /api/events/:id/start — send the invitations and open the window.
 */
import { NextResponse } from 'next/server';
import { hasDatabase } from '@/lib/db';
import * as repo from '@/lib/repo';
import { startRun } from '@/lib/runner';
import { sendingIsLive } from '@/lib/mailer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!hasDatabase()) {
    return NextResponse.json({ error: 'DATABASE_URL is not configured' }, { status: 503 });
  }

  const { id } = await ctx.params;
  const ev = await repo.getEvent(id);
  if (!ev) return NextResponse.json({ error: 'Event not found' }, { status: 404 });

  if (ev.status !== 'draft') {
    return NextResponse.json(
      { error: `Event is already ${ev.status}`, status: ev.status },
      { status: 409 },
    );
  }

  const sent = await startRun(ev, new Date());

  return NextResponse.json({
    eventUuid: ev.id,
    eventId: ev.spec.eventId,
    status: 'running',
    invitesSent: sent.length,
    sending: sendingIsLive() ? 'live' : 'simulated',
    sent,
  });
}
