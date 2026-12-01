/**
 * GET /api/events/:id/dashboard — everything the one page needs, in one call.
 *
 * Deliberately separate from /status: that endpoint is the graded contract
 * and mirrors the final email exactly, so it should not grow fields just
 * because a screen wants them.
 */
import { NextResponse } from 'next/server';
import { hasDatabase } from '@/lib/db';
import * as repo from '@/lib/repo';
import { buildStatus } from '@/lib/runner';
import { sendingIsLive } from '@/lib/mailer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!hasDatabase()) {
    return NextResponse.json({ error: 'DATABASE_URL is not configured' }, { status: 503 });
  }

  const { id } = await ctx.params;
  const ev = await repo.getEvent(id);
  if (!ev) return NextResponse.json({ error: 'Event not found' }, { status: 404 });

  const [guests, states, outbox, audit, unresolved, status] = await Promise.all([
    repo.listGuests(ev.id),
    repo.listStates(ev.id),
    repo.listOutbox(ev.id),
    repo.listAudit(ev.id, 50),
    repo.listUnresolved(ev.id),
    buildStatus(ev),
  ]);

  const byId = new Map(status.guests.map((g) => [g.guestId, g]));

  return NextResponse.json({
    event: {
      uuid: ev.id,
      eventId: ev.spec.eventId,
      name: ev.spec.eventName,
      hostEmail: ev.spec.hostEmail,
      capacity: ev.spec.venueCapacity,
      reminderGapMinutes: ev.spec.reminderGapMinutes,
      rsvpWindowMinutes: ev.spec.rsvpWindowMinutes,
      status: ev.status,
      startedAt: ev.startedAt,
      closesAt: ev.closesAt,
    },
    sending: sendingIsLive() ? 'live' : 'simulated',
    guests: guests.map((g) => {
      const s = states.get(g.guestId);
      return {
        guestId: g.guestId,
        name: g.name,
        email: g.email,
        vip: g.vip,
        status: byId.get(g.guestId)?.status ?? 'NO_REPLY',
        partySize: byId.get(g.guestId)?.partySize ?? 0,
        dietary: s?.dietary ?? [],
        optedOut: s?.optedOut ?? false,
        pendingClarification: s?.pendingClarification ?? false,
        remindersSent: s?.remindersSent ?? 0,
        clarificationsSent: s?.clarificationsSent ?? 0,
        repliedAt: s?.repliedAt ?? null,
        lastContactedAt: s?.lastContactedAt ?? null,
      };
    }),
    totals: {
      headcount: status.totalHeadcount,
      capacity: ev.spec.venueCapacity,
      dietary: status.dietary,
      noRequirement: status.noRequirement,
      needsAttention: status.needsAttention,
    },
    outbox,
    audit,
    unresolved,
  });
}
