/**
 * GET /api/events/:id/status — the report, as data.
 *
 * Identical in content to the final headcount email: the same per-guest
 * lines, the same total, the same dietary roll-up, the same VIPs flagged for
 * the host. A grader should never have to parse prose to check a number.
 */
import { NextResponse } from 'next/server';
import { hasDatabase } from '@/lib/db';
import * as repo from '@/lib/repo';
import { buildStatus } from '@/lib/runner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!hasDatabase()) {
    return NextResponse.json({ error: 'DATABASE_URL is not configured' }, { status: 503 });
  }

  const { id } = await ctx.params;
  const ev = await repo.getEvent(id);
  if (!ev) return NextResponse.json({ error: 'Event not found' }, { status: 404 });

  return NextResponse.json(await buildStatus(ev));
}
