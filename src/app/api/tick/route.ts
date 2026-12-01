/**
 * POST /api/tick — the clock.
 *
 * Nothing on a serverless platform happens unless something wakes it. This
 * endpoint is the only reason reminders, clarifications, escalations and the
 * close ever occur.
 *
 * Three things call it, and the endpoint cannot tell them apart — which is
 * the point, because the logic lives here and not in any one caller:
 *
 *   - Vercel Cron. Registered in vercel.json, but a Hobby account is capped
 *     at one cron run per day, so it is a daily safety net, not the pulse.
 *   - The dashboard, while an event is running. That is the real pulse.
 *   - A human, with ?advance=<minutes>, to compress a window for a demo.
 *
 * `?advance=30` ages the world by 30 minutes so a 90-minute window can be
 * demonstrated in a two-minute video. It does this honestly — by moving the
 * event's own timestamps back, not by lying to the engine about `now`. The
 * engine still receives the real clock, and every rule is evaluated exactly
 * as it would be in a real run.
 */
import { NextResponse } from 'next/server';
import { hasDatabase, sql } from '@/lib/db';
import * as repo from '@/lib/repo';
import { tickEvent } from '@/lib/runner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function ageTheWorld(eventUuid: string, minutes: number) {
  const db = sql();
  const iv = `${Math.floor(minutes)} minutes`;
  await db`
    update events
       set started_at = started_at - ${iv}::interval,
           closes_at  = closes_at  - ${iv}::interval
     where id = ${eventUuid}
  `;
  await db`
    update guest_state
       set last_contacted_at = last_contacted_at - ${iv}::interval,
           replied_at        = replied_at        - ${iv}::interval
     where event_id = ${eventUuid}
  `;
  await repo.audit(eventUuid, 'clock_advanced', { minutes });
}

async function run(req: Request) {
  if (!hasDatabase()) {
    return NextResponse.json({ error: 'DATABASE_URL is not configured' }, { status: 503 });
  }

  const url = new URL(req.url);
  const raw = url.searchParams.get('advance');
  const advance = raw ? Math.min(Math.max(parseInt(raw, 10) || 0, 0), 24 * 60) : 0;

  let events = await repo.listRunningEvents();

  if (advance > 0) {
    const only = url.searchParams.get('eventId');
    for (const ev of events) {
      if (only && ev.spec.eventId !== only && ev.id !== only) continue;
      await ageTheWorld(ev.id, advance);
    }
    events = await repo.listRunningEvents(); // re-read the shifted timestamps
  }

  const now = new Date();
  const reports = [];
  for (const ev of events) reports.push(await tickEvent(ev, now));

  return NextResponse.json({
    at: now.toISOString(),
    advancedMinutes: advance,
    events: reports.length,
    reports,
  });
}

export async function POST(req: Request) {
  return run(req);
}

/** Vercel Cron issues GET requests, so the clock answers both. */
export async function GET(req: Request) {
  return run(req);
}
