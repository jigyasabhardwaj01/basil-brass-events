/**
 * Can this address receive mail at all?
 *
 * A free check with no API behind it: ask DNS whether the domain publishes a
 * mail server. It is the difference between a host learning at upload that
 * eight addresses are dead, and learning it from a report that quietly
 * omitted those guests.
 *
 * Three rules keep it honest:
 *   - It never blocks a run. Everything it finds is a warning to the host.
 *   - A DNS failure counts as "probably fine", so a flaky lookup never
 *     accuses a real guest of having a bad address.
 *   - Reserved domains (example.com and friends) can never receive mail, and
 *     saying so early is how we avoid a provider refusing the whole batch.
 */
import { resolve4, resolveMx } from 'node:dns/promises';

export type Deliverability = { ok: true } | { ok: false; reason: string };

/** Domains the standards reserve for documentation and tests. */
export function isReservedDomain(email: string): boolean {
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  return (
    /^example\.(com|org|net)$/.test(domain) ||
    /\.example\.(com|org|net)$/.test(domain) ||
    /\.(test|invalid|localhost|example|local)$/.test(domain) ||
    domain === 'localhost'
  );
}

const cache = new Map<string, Promise<Deliverability>>();

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | 'timeout'> {
  return Promise.race([p, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms))]);
}

async function checkDomain(domain: string): Promise<Deliverability> {
  try {
    const mx = await withTimeout(resolveMx(domain), 3000);
    if (mx === 'timeout') return { ok: true };
    // A single empty exchange is the "null MX" record: this domain has
    // declared, deliberately, that it accepts no mail.
    if (mx.length > 0 && !(mx.length === 1 && mx[0].exchange === '')) return { ok: true };
    return { ok: false, reason: `${domain} has told the internet it accepts no email` };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTFOUND' || code === 'ENODATA') {
      // No MX record: mail falls back to the A record, if the domain exists.
      try {
        const a = await withTimeout(resolve4(domain), 3000);
        if (a === 'timeout' || a.length) return { ok: true };
      } catch {
        /* fall through to the verdict below */
      }
      return { ok: false, reason: `${domain} does not exist or cannot receive email` };
    }
    return { ok: true };
  }
}

export async function checkDeliverable(email: string): Promise<Deliverability> {
  if (isReservedDomain(email)) {
    return {
      ok: false,
      reason: `${email.split('@')[1]} is a reserved test domain and can never receive email`,
    };
  }
  if (process.env.SKIP_MX_CHECK === '1') return { ok: true };

  const domain = email.split('@')[1]?.toLowerCase();
  if (!domain) return { ok: false, reason: 'the address has no domain' };

  let pending = cache.get(domain);
  if (!pending) {
    pending = checkDomain(domain);
    cache.set(domain, pending);
  }
  return pending;
}

/**
 * Checks a whole guest list and returns one warning line per dead domain,
 * grouped so a host with sixty guests at a defunct company reads one
 * sentence rather than sixty.
 */
export async function deliverabilityWarnings(
  guests: { guestId: string; email: string }[],
): Promise<string[]> {
  const results = await Promise.all(
    guests.map(async (g) => ({ guestId: g.guestId, verdict: await checkDeliverable(g.email) })),
  );

  const byReason = new Map<string, string[]>();
  for (const { guestId, verdict } of results) {
    if (verdict.ok) continue;
    const list = byReason.get(verdict.reason) ?? [];
    list.push(guestId);
    byReason.set(verdict.reason, list);
  }

  return [...byReason.entries()].map(([reason, ids]) => {
    const who = ids.length > 6 ? `${ids.slice(0, 6).join(', ')} and ${ids.length - 6} more` : ids.join(', ');
    return `${ids.length === 1 ? 'Guest' : 'Guests'} ${who}: ${reason}. They will not receive an invitation.`;
  });
}
