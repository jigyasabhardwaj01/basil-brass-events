/**
 * Per-guest reply tokens.
 *
 * Guest identity is resolved, never guessed. The token goes in the reply link
 * and in the Reply-To plus-address; a reply that carries one is attributed
 * with certainty. A reply that carries none falls back to a From-address
 * match, and if that fails too it goes to the unresolved tray for the host
 * rather than being attached to whoever seems likeliest.
 *
 * The token is built from the event's short id ("EV-01"), not its UUID. An
 * email address may hold at most 64 characters before the "@", and a UUID
 * plus a signature overran that — Resend rejected every send outright. The
 * short id is unique in the events table, so nothing is lost by using it.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Longest local part an address may have, per RFC 5321. */
export const MAX_LOCAL_PART = 64;

function secret(): string {
  // A dev fallback keeps the app runnable with no .env; production sets it.
  return process.env.REPLY_TOKEN_SECRET || 'basil-brass-development-secret';
}

function sign(payload: string): string {
  return createHmac('sha256', secret()).update(payload).digest('base64url').slice(0, 16);
}

/** "<eventId>.<guestId>.<sig>" — safe in a URL and in an email address. */
export function makeReplyToken(eventKey: string, guestId: string): string {
  const payload = `${eventKey}.${guestId}`;
  return `${payload}.${sign(payload)}`;
}

export function verifyReplyToken(token: string): { eventKey: string; guestId: string } | null {
  const parts = (token ?? '').split('.');
  if (parts.length !== 3) return null;

  const [eventKey, guestId, sig] = parts;
  const expected = sign(`${eventKey}.${guestId}`);

  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  return { eventKey, guestId };
}
