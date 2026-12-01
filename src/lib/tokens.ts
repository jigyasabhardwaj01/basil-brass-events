/**
 * Per-guest reply tokens.
 *
 * Guest identity is resolved, never guessed. The token goes in the reply link
 * and in the Reply-To plus-address; a reply that carries one is attributed
 * with certainty. A reply that carries none falls back to a From-address
 * match, and if that fails too it goes to the unresolved tray for the host
 * rather than being attached to whoever seems likeliest.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

function secret(): string {
  // A dev fallback keeps the app runnable with no .env; production sets it.
  return process.env.REPLY_TOKEN_SECRET || 'basil-brass-development-secret';
}

function sign(payload: string): string {
  return createHmac('sha256', secret()).update(payload).digest('base64url').slice(0, 24);
}

/** "<eventUuid>.<guestId>.<sig>" — safe in a URL and in an email address. */
export function makeReplyToken(eventUuid: string, guestId: string): string {
  const payload = `${eventUuid}.${guestId}`;
  return `${payload}.${sign(payload)}`;
}

export function verifyReplyToken(
  token: string,
): { eventUuid: string; guestId: string } | null {
  const parts = (token ?? '').split('.');
  if (parts.length !== 3) return null;

  const [eventUuid, guestId, sig] = parts;
  const expected = sign(`${eventUuid}.${guestId}`);

  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  return { eventUuid, guestId };
}
