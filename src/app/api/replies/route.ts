/**
 * POST /api/replies — a guest answers.
 *
 * Accepts the simulator's {eventId, guestId, text} and a Resend inbound
 * webhook alike. Identity is resolved in a fixed order — signed token, then
 * explicit ids, then From-address — and a reply that matches none of those
 * is filed unresolved for the host rather than attached to a guess.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { hasDatabase } from '@/lib/db';
import * as repo from '@/lib/repo';
import { applyReply } from '@/lib/engine';
import { parseReplyWithModel } from '@/lib/replyParser';
import { verifyReplyToken } from '@/lib/tokens';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({
  eventId: z.string().optional(),
  guestId: z.string().optional(),
  token: z.string().optional(),
  text: z.string().optional(),
  // Resend inbound shapes
  from: z.union([z.string(), z.object({ address: z.string() }).passthrough()]).optional(),
  to: z.union([z.string(), z.array(z.string())]).optional(),
  subject: z.string().optional(),
  html: z.string().optional(),
});

function addressOf(v: unknown): string | null {
  if (!v) return null;
  if (typeof v === 'string') {
    const m = v.match(/<([^>]+)>/);
    return (m ? m[1] : v).trim().toLowerCase();
  }
  if (typeof v === 'object' && 'address' in (v as any)) {
    return String((v as any).address).trim().toLowerCase();
  }
  return null;
}

/** A plus-address carries the token back: "mail+<token>@domain". */
function tokenFromRecipient(to: unknown): string | null {
  const list = Array.isArray(to) ? to : [to];
  for (const entry of list) {
    const addr = addressOf(entry);
    const m = addr?.match(/\+([^@]+)@/);
    if (m) return m[1];
  }
  return null;
}

export async function POST(req: Request) {
  if (!hasDatabase()) {
    return NextResponse.json({ error: 'DATABASE_URL is not configured' }, { status: 503 });
  }

  const json = await req.json().catch(() => null);
  const parsedBody = Body.safeParse(json ?? {});
  if (!parsedBody.success) {
    return NextResponse.json({ error: 'Malformed reply payload' }, { status: 400 });
  }
  const b = parsedBody.data;

  const text = (b.text ?? b.html ?? '').toString();
  if (!text.trim()) {
    return NextResponse.json({ error: 'Reply had no text' }, { status: 400 });
  }

  /* ---- who is this? ------------------------------------------------ */

  let ev: repo.EventRecord | null = null;
  let guestId: string | null = null;
  let how = 'unresolved';

  const token = b.token ?? tokenFromRecipient(b.to);
  const claim = token ? verifyReplyToken(token) : null;
  if (claim) {
    ev = await repo.getEvent(claim.eventUuid);
    if (ev) {
      guestId = claim.guestId;
      how = 'token';
    }
  }

  if (!ev && b.eventId) {
    ev = await repo.getEvent(b.eventId);
    if (ev && b.guestId) {
      guestId = b.guestId;
      how = 'explicit';
    }
  }

  if (ev && !guestId) {
    const from = addressOf(b.from);
    if (from) {
      const match = (await repo.listGuests(ev.id)).find((g) => g.email.toLowerCase() === from);
      if (match) {
        guestId = match.guestId;
        how = 'from_address';
      }
    }
  }

  if (!ev) {
    return NextResponse.json(
      { error: 'Could not identify the event this reply belongs to' },
      { status: 404 },
    );
  }

  /* ---- what did they say? ------------------------------------------ */

  const verdict = await parseReplyWithModel(text, process.env.GEMINI_API_KEY);

  if (!guestId) {
    // Never guessed. The host sees it in the unresolved tray.
    await repo.recordReply(ev.id, null, text, verdict);
    await repo.audit(ev.id, 'reply_unresolved', { source: verdict.source });
    return NextResponse.json({ resolved: false, reason: 'Guest could not be identified' }, { status: 202 });
  }

  const states = await repo.listStates(ev.id);
  const before = states.get(guestId);
  if (!before) {
    return NextResponse.json({ error: 'Guest not found on this event' }, { status: 404 });
  }

  const now = new Date();
  const after = applyReply(before, verdict, now);

  // A late reply is recorded, and changes nothing. The number is already out.
  const frozen = ev.status === 'closed';
  if (!frozen) await repo.saveState(ev.id, after);

  await repo.recordReply(ev.id, guestId, text, verdict);
  await repo.audit(ev.id, frozen ? 'reply_after_close' : 'reply_applied', {
    guestId,
    identifiedBy: how,
    source: verdict.source,
    attending: verdict.attending,
    plusOnes: verdict.plusOnes,
    dietary: verdict.dietary,
    unclear: verdict.unclear,
    optOut: verdict.optOut,
  });

  return NextResponse.json({
    resolved: true,
    guestId,
    identifiedBy: how,
    frozen,
    verdict,
    state: frozen ? before : after,
  });
}
