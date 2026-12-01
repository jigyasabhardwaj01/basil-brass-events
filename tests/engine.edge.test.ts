/**
 * Edge cases — the places where a headcount quietly goes wrong.
 *
 * The main suite covers the happy path of each rule. This one covers the
 * boundaries, the orderings and the contradictions: a party that exactly
 * fills the room, a guest who changes their mind, a VIP who opts out, the
 * tick that lands on the very second the window shuts.
 */
import { describe, expect, it } from 'vitest';
import {
  allocateSeats,
  applyReply,
  closeEvent,
  dueActions,
  printStatus,
  windowClosesAt,
  MAX_REMINDERS,
} from '../src/lib/engine';
import { parseReplyRules } from '../src/lib/replyParser';
import { newGuestState, type EventSpec, type Guest, type GuestState } from '../src/lib/types';

const EVENT: EventSpec = {
  eventId: 'EV-01',
  eventName: 'Annual Client Dinner',
  venueCapacity: 60,
  hostEmail: 'host@example.com',
  reminderGapMinutes: 15,
  rsvpWindowMinutes: 45,
};

const OPENED = new Date('2026-12-01T10:00:00.000Z');
const at = (min: number) => new Date(OPENED.getTime() + min * 60_000);

const guest = (id: string, vip = false): Guest => ({
  guestId: id,
  name: `Guest ${id}`,
  email: `${id.toLowerCase()}@example.com`,
  vip,
});
const states = (...gs: GuestState[]) => new Map(gs.map((s) => [s.guestId, s]));
const reply = (s: GuestState, text: string, now: Date) => applyReply(s, parseReplyRules(text), now);
const find = <T extends { guestId: string }>(as: T[], id: string): T =>
  as.find((a) => a.guestId === id)!;
/** Dietary is stored with per-person counts; most assertions only want labels. */
const labels = (ds: { requirement: string }[]) => ds.map((d) => d.requirement);

/* ------------------------------------------------------------------ */

describe('nobody replies at all', () => {
  const gs = [guest('G001'), guest('G002'), guest('G003')];
  const silent = () => states(newGuestState('G001'), newGuestState('G002'), newGuestState('G003'));

  it('still sends the report, with a total of zero', () => {
    const { totalHeadcount, emails, allocations } = closeEvent(EVENT, gs, silent());
    expect(totalHeadcount).toBe(0);
    expect(allocations.every((a) => a.status === 'NO_REPLY')).toBe(true);
    expect(emails.filter((e) => e.kind === 'final_headcount')).toHaveLength(1);
  });

  it('prints every guest anyway, so none is silently dropped', () => {
    const body = closeEvent(EVENT, gs, silent()).emails.find((e) => e.kind === 'final_headcount')!.body;
    for (const g of gs) expect(body).toContain(`${g.guestId} | NO REPLY | 0`);
  });

  it('records no dietary requirements', () => {
    expect(closeEvent(EVENT, gs, silent()).dietaryCounts).toEqual({});
  });
});

describe('an empty room', () => {
  it('copes with an event that has no guests left to seat', () => {
    const { allocations, totalHeadcount, emails } = closeEvent(EVENT, [], new Map());
    expect(allocations).toEqual([]);
    expect(totalHeadcount).toBe(0);
    expect(emails.filter((e) => e.kind === 'final_headcount')).toHaveLength(1);
  });
});

describe('capacity boundaries', () => {
  it('seats a party that exactly fills the room', () => {
    const ev = { ...EVENT, venueCapacity: 4 };
    const gs = [guest('G001')];
    const st = states(reply(newGuestState('G001'), 'yes, bringing 3 friends', at(1)));
    const [a] = allocateSeats(ev, gs, st);
    expect(a.status).toBe('ATTENDING');
    expect(a.partySize).toBe(4);
  });

  it('waitlists the party that is one seat too large', () => {
    const ev = { ...EVENT, venueCapacity: 3 };
    const gs = [guest('G001')];
    const st = states(reply(newGuestState('G001'), 'yes, bringing 3 friends', at(1)));
    expect(allocateSeats(ev, gs, st)[0].status).toBe('WAITLISTED');
  });

  it('fills the last seat with a later, smaller party', () => {
    const ev = { ...EVENT, venueCapacity: 3 };
    const gs = [guest('G001'), guest('G002'), guest('G003')];
    const st = states(
      reply(newGuestState('G001'), 'yes, bringing my wife', at(1)), // 2, fits
      reply(newGuestState('G002'), 'yes, plus three', at(2)), // 4, does not
      reply(newGuestState('G003'), 'yes, just me', at(3)), // 1, fills the gap
    );
    const a = allocateSeats(ev, gs, st);
    expect(find(a, 'G001').status).toBe('ATTENDING');
    expect(find(a, 'G002').status).toBe('WAITLISTED');
    expect(find(a, 'G003').status).toBe('ATTENDING');
    expect(a.reduce((n, x) => n + x.partySize, 0)).toBe(3);
  });

  it('never seats more people than the venue holds, however many say yes', () => {
    const ev = { ...EVENT, venueCapacity: 10 };
    const gs = Array.from({ length: 30 }, (_, i) => guest(`G${String(i + 1).padStart(3, '0')}`));
    const st = states(
      ...gs.map((g, i) => reply(newGuestState(g.guestId), 'yes, bringing my wife', at(i + 1))),
    );
    const total = allocateSeats(ev, gs, st).reduce((n, a) => n + a.partySize, 0);
    expect(total).toBeLessThanOrEqual(10);
  });

  it('waitlists a VIP too, once the VIPs alone have filled the room', () => {
    const ev = { ...EVENT, venueCapacity: 2 };
    const gs = [guest('G001', true), guest('G002', true)];
    const st = states(
      reply(newGuestState('G001'), 'yes, bringing my wife', at(1)), // 2 seats, fills it
      reply(newGuestState('G002'), 'yes', at(2)),
    );
    const a = allocateSeats(ev, gs, st);
    expect(find(a, 'G001').status).toBe('ATTENDING');
    expect(find(a, 'G002').status, 'being a VIP does not conjure a seat').toBe('WAITLISTED');
  });
});

describe('ordering is reproducible', () => {
  it('breaks an exact tie in reply time by guest id', () => {
    const ev = { ...EVENT, venueCapacity: 1 };
    const gs = [guest('G002'), guest('G001')];
    const same = at(5);
    const st = states(
      reply(newGuestState('G002'), 'yes', same),
      reply(newGuestState('G001'), 'yes', same),
    );
    expect(find(allocateSeats(ev, gs, st), 'G001').status).toBe('ATTENDING');
  });

  it('gives the same answer however the guest list is ordered', () => {
    const ev = { ...EVENT, venueCapacity: 3 };
    const gs = [guest('G001'), guest('G002', true), guest('G003')];
    const st = states(
      reply(newGuestState('G001'), 'yes, bringing my wife', at(1)),
      reply(newGuestState('G002'), 'yes', at(9)),
      reply(newGuestState('G003'), 'yes', at(2)),
    );
    const forwards = allocateSeats(ev, gs, st);
    const backwards = allocateSeats(ev, [...gs].reverse(), st);
    expect(backwards).toEqual(forwards);
  });

  it('keeps queue position from the first substantive reply, not the clarified one', () => {
    const ev = { ...EVENT, venueCapacity: 1 };
    const gs = [guest('G001'), guest('G002')];

    // G001 answers early but unclearly, then clarifies late.
    let a = reply(newGuestState('G001'), 'maybe', at(1));
    a = { ...a, clarificationsSent: 1 };
    a = reply(a, 'yes, just me', at(40));

    const st = states(a, reply(newGuestState('G002'), 'yes', at(10)));
    expect(
      find(allocateSeats(ev, gs, st), 'G001').status,
      'being asked to clarify must not cost a seat',
    ).toBe('ATTENDING');
  });
});

describe('a guest who changes their mind', () => {
  it('takes the later answer on attendance', () => {
    let s = reply(newGuestState('G001'), 'yes', at(1));
    s = reply(s, "actually I can't make it", at(10));
    expect(s.attending).toBe(false);
  });

  it('takes the later answer on party size', () => {
    let s = reply(newGuestState('G001'), 'yes, plus three', at(1));
    s = reply(s, 'yes, just me now', at(10));
    expect(s.plusOnes).toBe(0);
  });

  it('accumulates dietary requirements rather than replacing them', () => {
    let s = reply(newGuestState('G001'), 'yes, vegetarian', at(1));
    s = reply(s, 'also a nut allergy please', at(10));
    expect(labels(s.dietary)).toContain('Vegetarian');
    expect(labels(s.dietary)).toContain('Nut allergy');
  });

  it('does not record the same requirement twice', () => {
    let s = reply(newGuestState('G001'), 'yes, vegetarian', at(1));
    s = reply(s, 'reminder: vegetarian please', at(10));
    expect(labels(s.dietary).filter((d) => d === 'Vegetarian')).toHaveLength(1);
  });

  it('drops companions when they switch to declining', () => {
    let s = reply(newGuestState('G001'), 'yes, bringing 2', at(1));
    s = reply(s, 'sorry, I have to decline', at(10));
    expect(s.plusOnes).toBe(0);
    expect(s.attending).toBe(false);
  });

  it('keeps the first reply time through all of it', () => {
    let s = reply(newGuestState('G001'), 'yes', at(1));
    const first = s.repliedAt;
    s = reply(s, 'actually no', at(30));
    expect(s.repliedAt).toBe(first);
  });
});

describe('opting out beats everything', () => {
  it('wins even when the same message accepts', () => {
    const s = reply(newGuestState('G001'), "yes I'll come, but stop emailing me", at(1));
    expect(s.optedOut).toBe(true);
    expect(s.attending).toBe(false);
  });

  it('cannot be undone by a later acceptance', () => {
    let s = reply(newGuestState('G001'), 'please stop emailing me', at(1));
    s = reply(s, 'actually yes, bringing my wife', at(10));
    expect(s.optedOut).toBe(true);
    expect(s.attending).toBe(false);
    expect(s.plusOnes).toBe(0);
  });

  it('takes the guest out of the seating entirely', () => {
    const gs = [guest('G001')];
    const st = states(reply(newGuestState('G001'), 'yes but unsubscribe me', at(1)));
    expect(allocateSeats(EVENT, gs, st)[0].status).toBe('DECLINED');
  });

  it('stops a VIP being escalated, because they did answer', () => {
    const gs = [guest('G001', true)];
    const st = states(reply(newGuestState('G001'), 'stop emailing me', at(1)));
    const esc = closeEvent(EVENT, gs, st).emails.filter((e) => e.kind === 'escalation');
    expect(esc).toHaveLength(0);
  });

  it('stops every further email, including the waitlist notice', () => {
    const ev = { ...EVENT, venueCapacity: 1 };
    const gs = [guest('G001'), guest('G002')];
    const st = states(
      reply(newGuestState('G001'), 'yes', at(1)),
      { ...reply(newGuestState('G002'), 'yes', at(2)), optedOut: true },
    );
    const to = closeEvent(ev, gs, st).emails.map((e) => e.to);
    expect(to).not.toContain('g002@example.com');
  });
});

describe('VIP escalation', () => {
  it('goes out for a VIP who never replied', () => {
    const gs = [guest('G001', true)];
    const { emails } = closeEvent(EVENT, gs, states(newGuestState('G001')));
    const esc = emails.filter((e) => e.kind === 'escalation');
    expect(esc).toHaveLength(1);
    expect(esc[0].subject).toBe('[EV-01] ESCALATION [G001]');
    expect(esc[0].to).toBe(EVENT.hostEmail);
  });

  it('does not go out for a VIP who replied, even unclearly', () => {
    const gs = [guest('G001', true)];
    const st = states(reply(newGuestState('G001'), 'maybe', at(1)));
    expect(closeEvent(EVENT, gs, st).emails.filter((e) => e.kind === 'escalation')).toHaveLength(0);
  });

  it('leaves the silent VIP out of the headcount', () => {
    const gs = [guest('G001', true), guest('G002')];
    const st = states(newGuestState('G001'), reply(newGuestState('G002'), 'yes', at(1)));
    const { totalHeadcount, allocations } = closeEvent(EVENT, gs, st);
    expect(find(allocations, 'G001').status).toBe('NO_REPLY');
    expect(totalHeadcount).toBe(1);
  });

  it('raises one escalation per silent VIP, each on its own thread', () => {
    const gs = [guest('G001', true), guest('G002', true), guest('G003', true)];
    const { emails } = closeEvent(EVENT, gs, states(...gs.map((g) => newGuestState(g.guestId))));
    const esc = emails.filter((e) => e.kind === 'escalation');
    expect(esc).toHaveLength(3);
    expect(new Set(esc.map((e) => e.subject)).size).toBe(3);
  });
});

describe('the window boundary', () => {
  const gs = [guest('G001')];
  const silent = () => states(newGuestState('G001'));

  it('still acts one minute before the close', () => {
    expect(dueActions(EVENT, gs, silent(), OPENED, at(44)).length).toBeGreaterThan(0);
  });

  it('acts on nothing at the exact closing moment', () => {
    expect(dueActions(EVENT, gs, silent(), OPENED, at(45))).toHaveLength(0);
  });

  it('acts on nothing afterwards', () => {
    expect(dueActions(EVENT, gs, silent(), OPENED, at(46))).toHaveLength(0);
  });

  it('reports the closing time as the window says', () => {
    expect(windowClosesAt(OPENED, EVENT).toISOString()).toBe(at(45).toISOString());
  });

  it('sends a reminder exactly on the gap, not a second early', () => {
    const s = { ...newGuestState('G001'), lastContactedAt: OPENED.toISOString() };
    expect(dueActions(EVENT, gs, states(s), OPENED, at(14))).toHaveLength(0);
    expect(dueActions(EVENT, gs, states(s), OPENED, at(15))).toHaveLength(1);
  });
});

describe('chasing stops when it should', () => {
  const gs = [guest('G001')];

  it('never exceeds the reminder cap however many ticks run', () => {
    let s = newGuestState('G001');
    let sent = 0;
    for (let m = 1; m <= 44; m++) {
      const due = dueActions(EVENT, gs, states(s), OPENED, at(m));
      for (const a of due) {
        sent++;
        s = { ...s, ...a.patch };
      }
    }
    expect(sent).toBe(MAX_REMINDERS);
  });

  it('asks for clarification once and then leaves them alone', () => {
    let s = reply(newGuestState('G001'), 'maybe', at(1));
    let clarifications = 0;
    for (let m = 2; m <= 44; m++) {
      const due = dueActions(EVENT, gs, states(s), OPENED, at(m));
      for (const a of due) {
        if (a.email.kind === 'clarify') clarifications++;
        s = { ...s, ...a.patch };
      }
    }
    expect(clarifications).toBe(1);
  });

  it('counts a guest who clarified clearly, rather than dropping them', () => {
    let s = reply(newGuestState('G001'), 'maybe', at(1));
    s = { ...s, clarificationsSent: 1 };
    s = reply(s, 'yes, bringing my wife', at(20));
    const [a] = allocateSeats(EVENT, gs, states(s));
    expect(a.status).toBe('ATTENDING');
    expect(a.partySize).toBe(2);
  });

  it('stops chasing the moment a guest declines', () => {
    const s = reply(newGuestState('G001'), "can't make it", at(1));
    expect(dueActions(EVENT, gs, states(s), OPENED, at(40))).toHaveLength(0);
  });
});

describe('the report itself', () => {
  it('prints the statuses the brief prints, with a space', () => {
    expect(printStatus('NO_REPLY')).toBe('NO REPLY');
    expect(printStatus('ATTENDING')).toBe('ATTENDING');
    expect(printStatus('DECLINED')).toBe('DECLINED');
    expect(printStatus('WAITLISTED')).toBe('WAITLISTED');
  });

  it('reconciles at a realistic size', () => {
    const ev = { ...EVENT, venueCapacity: 60 };
    const gs = Array.from({ length: 120 }, (_, i) => guest(`G${String(i + 1).padStart(3, '0')}`, i % 12 === 0));
    const st = states(
      ...gs.map((g, i) => {
        const base = newGuestState(g.guestId);
        if (i % 4 === 0) return base; // silent
        if (i % 4 === 1) return reply(base, "sorry, can't make it", at(i % 30));
        if (i % 4 === 2) return reply(base, 'yes, bringing my wife', at(i % 30));
        return reply(base, 'yes, vegetarian', at(i % 30));
      }),
    );

    const { allocations, totalHeadcount, emails } = closeEvent(ev, gs, st);
    expect(allocations).toHaveLength(120);
    expect(allocations.reduce((n, a) => n + a.partySize, 0)).toBe(totalHeadcount);
    expect(totalHeadcount).toBeLessThanOrEqual(60);

    const body = emails.find((e) => e.kind === 'final_headcount')!.body;
    const printed = [...body.matchAll(/^G\d+ \| [A-Z ]+ \| (\d+)$/gm)];
    expect(printed).toHaveLength(120);
    expect(printed.reduce((n, m) => n + Number(m[1]), 0)).toBe(totalHeadcount);
  });

  it('sends to nobody but guests and the host, at that size too', () => {
    const ev = { ...EVENT, venueCapacity: 5 };
    const gs = Array.from({ length: 40 }, (_, i) => guest(`G${String(i + 1).padStart(3, '0')}`, i % 7 === 0));
    const st = states(...gs.map((g, i) => reply(newGuestState(g.guestId), 'yes, bringing my wife', at(i + 1))));
    const allowed = new Set([...gs.map((g) => g.email), ev.hostEmail]);
    for (const e of closeEvent(ev, gs, st).emails) expect(allowed.has(e.to), e.to).toBe(true);
  });
});

describe('the dietary block reconciles against the headcount', () => {
  it('every seat is either tagged or counted as needing nothing', () => {
    const ev = { ...EVENT, venueCapacity: 20 };
    const gs = [guest('G001'), guest('G002'), guest('G003'), guest('G004')];
    const st = states(
      reply(newGuestState('G001'), 'yes, bringing my wife, we are both vegetarian', at(1)),
      reply(newGuestState('G002'), 'yes, I have a nut allergy', at(2)),
      reply(newGuestState('G003'), 'yes, bringing 2 friends', at(3)), // no requirements
      reply(newGuestState('G004'), "sorry, can't make it", at(4)),
    );

    const { totalHeadcount, dietaryCounts, noRequirement } = closeEvent(ev, gs, st);

    expect(totalHeadcount).toBe(2 + 1 + 3);
    expect(dietaryCounts).toEqual({ Vegetarian: 2, 'Nut allergy': 1 });
    const tagged = Object.values(dietaryCounts).reduce((a, b) => a + b, 0);
    expect(tagged + noRequirement, 'the block must add up to the headcount').toBe(totalHeadcount);
  });

  it('counts a person needing two things once against the headcount', () => {
    // A vegan who is also gluten-free is one seat and two things to cook for.
    // The requirement lines may therefore total more than the headcount; what
    // must stay true is that every seat is either tagged or counted as
    // needing nothing, and nobody is counted as needing nothing twice.
    const gs = [guest('G001'), guest('G002')];
    const st = states(
      reply(newGuestState('G001'), 'yes, just me, I am vegan and gluten free', at(1)),
      reply(newGuestState('G002'), 'yes, just me', at(2)),
    );
    const { totalHeadcount, dietaryCounts, noRequirement } = closeEvent(EVENT, gs, st);

    expect(totalHeadcount).toBe(2);
    expect(dietaryCounts).toEqual({ Vegan: 1, 'Gluten-free': 1 });
    expect(noRequirement, 'one guest needs nothing, and only one').toBe(1);
    expect(
      Object.values(dietaryCounts).reduce((a, b) => a + b, 0),
      'two requirements for one person legitimately exceed the seat count',
    ).toBe(2);
  });

  it('prints the no-requirement line so the host can check the arithmetic', () => {
    const gs = [guest('G001')];
    const st = states(reply(newGuestState('G001'), 'yes, bringing my wife, I am vegetarian', at(1)));
    const body = closeEvent(EVENT, gs, st).emails.find((e) => e.kind === 'final_headcount')!.body;
    expect(body).toContain('Vegetarian: 1');
    expect(body).toContain('No dietary requirement: 1');
  });

  it('never counts more meals than the party has seats', () => {
    const gs = [guest('G001')];
    // Shrinks from a party of four to one, after saying everyone is vegetarian.
    let s = reply(newGuestState('G001'), 'yes, plus three, we are all vegetarian', at(1));
    expect(s.dietary).toEqual([{ requirement: 'Vegetarian', count: 4 }]);
    s = reply(s, 'yes, just me now', at(10));
    expect(s.plusOnes).toBe(0);
    for (const d of s.dietary) expect(d.count).toBeLessThanOrEqual(1);
  });

  it('asks rather than assumes when the change of party is not a clear answer', () => {
    // "actually just me now" alone is not a yes or a no, so it is clarified
    // rather than silently reinterpreted.
    let s = reply(newGuestState('G001'), 'yes, plus three', at(1));
    s = reply(s, 'actually just me now', at(10));
    expect(s.pendingClarification).toBe(true);
    expect(s.plusOnes, 'the known figure stands until they confirm').toBe(3);
  });

  it('counts a requirement for a waitlisted party as nothing to cook', () => {
    const ev = { ...EVENT, venueCapacity: 1 };
    const gs = [guest('G001'), guest('G002')];
    const st = states(
      reply(newGuestState('G001'), 'yes, just me', at(1)),
      reply(newGuestState('G002'), 'yes, vegetarian', at(2)),
    );
    const { dietaryCounts, noRequirement, totalHeadcount } = closeEvent(ev, gs, st);
    expect(dietaryCounts).toEqual({});
    expect(noRequirement).toBe(1);
    expect(totalHeadcount).toBe(1);
  });
});
