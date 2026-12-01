/**
 * The delivery layer: identity, dedupe keys, and the simulated-send rule.
 *
 * These are the parts that stand between a correct decision and a wrong
 * email. The engine can be perfect and the agency still gets a bad number if
 * a reply is attributed to the wrong guest or a reminder goes out twice.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeReplyToken, verifyReplyToken, MAX_LOCAL_PART } from '../src/lib/tokens';
import { replyAddressFor, sendingIsLive } from '../src/lib/mailer';
import { dedupeKey } from '../src/lib/runner';
import type { OutboundEmail } from '../src/lib/types';

const env = { ...process.env };
afterEach(() => {
  process.env = { ...env };
});

describe('guest identity is resolved, never guessed', () => {
  beforeEach(() => {
    process.env.REPLY_TOKEN_SECRET = 'test-secret';
  });

  it('round-trips the event and guest it was made for', () => {
    const t = makeReplyToken('EV-01', 'G007');
    expect(verifyReplyToken(t)).toEqual({ eventKey: 'EV-01', guestId: 'G007' });
  });

  it('refuses a token whose signature was altered', () => {
    const t = makeReplyToken('EV-01', 'G007');
    const forged = t.slice(0, -1) + (t.at(-1) === 'A' ? 'B' : 'A');
    expect(verifyReplyToken(forged)).toBeNull();
  });

  it('refuses a token pointed at a different guest', () => {
    const t = makeReplyToken('EV-01', 'G007');
    const [ev, , sig] = t.split('.');
    expect(verifyReplyToken(`${ev}.G008.${sig}`), 'must not let G008 answer for G007').toBeNull();
  });

  it('refuses a token pointed at a different event', () => {
    const t = makeReplyToken('EV-01', 'G007');
    const [, guest, sig] = t.split('.');
    expect(verifyReplyToken(`EV-02.${guest}.${sig}`)).toBeNull();
  });

  it('refuses malformed tokens rather than throwing', () => {
    for (const bad of ['', 'nonsense', 'a.b', 'a.b.c.d', '..']) {
      expect(verifyReplyToken(bad), bad).toBeNull();
    }
  });

  it('will not verify under a different secret', () => {
    const t = makeReplyToken('EV-01', 'G007');
    process.env.REPLY_TOKEN_SECRET = 'a-different-secret';
    expect(verifyReplyToken(t)).toBeNull();
  });

  it('gives different guests different tokens', () => {
    const a = makeReplyToken('EV-01', 'G001');
    const b = makeReplyToken('EV-01', 'G002');
    expect(a).not.toBe(b);
  });
});

describe('the reply address must be a legal address', () => {
  // A real bug: the token once held a UUID, the local part ran past 64
  // characters, and the provider refused every send in the run.
  beforeEach(() => {
    process.env.REPLY_TOKEN_SECRET = 'test-secret';
    process.env.MAIL_FROM = 'onboarding@resend.dev';
  });

  const mail = (token?: string): OutboundEmail => ({
    kind: 'invite',
    to: 'guest@example.com',
    guestId: 'G001',
    subject: '[EV-01] You are invited',
    body: 'hello',
    replyToken: token,
  });

  it('stays within the 64-character limit for a normal event id', () => {
    const addr = replyAddressFor(mail(makeReplyToken('EV-01', 'G001')))!;
    expect(addr).toBeDefined();
    expect(addr.split('@')[0].length).toBeLessThanOrEqual(MAX_LOCAL_PART);
    expect(addr).toMatch(/^onboarding\+EV-01\.G001\./);
  });

  it('is omitted rather than invalid when the id is very long', () => {
    const long = 'EV-' + 'X'.repeat(80);
    expect(replyAddressFor(mail(makeReplyToken(long, 'G001')))).toBeUndefined();
  });

  it('is omitted when there is no token to carry', () => {
    expect(replyAddressFor(mail(undefined))).toBeUndefined();
  });

  it('handles a From written as "Name <addr>"', () => {
    process.env.MAIL_FROM = 'Basil & Brass <onboarding@resend.dev>';
    const addr = replyAddressFor(mail(makeReplyToken('EV-01', 'G001')))!;
    expect(addr.endsWith('@resend.dev')).toBe(true);
    expect(addr.startsWith('onboarding+')).toBe(true);
  });
});

describe('sending is simulated unless fully configured', () => {
  it('is not live with neither value set', () => {
    delete process.env.RESEND_API_KEY;
    delete process.env.MAIL_FROM;
    expect(sendingIsLive()).toBe(false);
  });

  it('is not live with only a key', () => {
    process.env.RESEND_API_KEY = 'x';
    delete process.env.MAIL_FROM;
    expect(sendingIsLive(), 'a key without a From address must not arm sending').toBe(false);
  });

  it('is not live with only a From address', () => {
    delete process.env.RESEND_API_KEY;
    process.env.MAIL_FROM = 'a@b.com';
    expect(sendingIsLive()).toBe(false);
  });

  it('is live only when both are present', () => {
    process.env.RESEND_API_KEY = 'x';
    process.env.MAIL_FROM = 'a@b.com';
    expect(sendingIsLive()).toBe(true);
  });
});

describe('dedupe keys, which are what makes "at most two" a guarantee', () => {
  it('names the same email the same way every time', () => {
    expect(dedupeKey('EV-01', 'reminder', 'G001', 2)).toBe(dedupeKey('EV-01', 'reminder', 'G001', 2));
  });

  it('separates the first reminder from the second', () => {
    expect(dedupeKey('EV-01', 'reminder', 'G001', 1)).not.toBe(dedupeKey('EV-01', 'reminder', 'G001', 2));
  });

  it('separates guests, events and kinds', () => {
    const base = dedupeKey('EV-01', 'reminder', 'G001', 1);
    expect(dedupeKey('EV-01', 'reminder', 'G002', 1)).not.toBe(base);
    expect(dedupeKey('EV-02', 'reminder', 'G001', 1)).not.toBe(base);
    expect(dedupeKey('EV-01', 'clarify', 'G001', 1)).not.toBe(base);
  });

  it('gives host-only mail a stable key of its own', () => {
    expect(dedupeKey('EV-01', 'final_headcount', null, 0)).toBe('EV-01:host:final_headcount:0');
  });

  it('produces a unique key for every email in a realistic run', () => {
    const keys = new Set<string>();
    for (let i = 1; i <= 120; i++) {
      const g = `G${String(i).padStart(3, '0')}`;
      keys.add(dedupeKey('EV-01', 'invite', g, 0));
      keys.add(dedupeKey('EV-01', 'reminder', g, 1));
      keys.add(dedupeKey('EV-01', 'reminder', g, 2));
      keys.add(dedupeKey('EV-01', 'clarify', g, 1));
      keys.add(dedupeKey('EV-01', 'waitlist', g, 0));
      keys.add(dedupeKey('EV-01', 'escalation', g, 0));
    }
    keys.add(dedupeKey('EV-01', 'final_headcount', null, 0));
    expect(keys.size, 'every distinct email needs its own key').toBe(120 * 6 + 1);
  });
});
