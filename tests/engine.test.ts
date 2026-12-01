import { describe, expect, it } from 'vitest';
import {
  allocateSeats,
  applyReply,
  closeEvent,
  dueActions,
  isSilenced,
  MAX_CLARIFICATIONS,
  MAX_REMINDERS,
} from '../src/lib/engine';
import { parseReplyRules, extractPlusOnes, extractDietary } from '../src/lib/replyParser';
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

function guest(id: string, vip = false): Guest {
  return { guestId: id, name: `Guest ${id}`, email: `${id.toLowerCase()}@example.com`, vip };
}
function states(...gs: GuestState[]) {
  return new Map(gs.map((s) => [s.guestId, s]));
}
function reply(state: GuestState, text: string, now: Date) {
  return applyReply(state, parseReplyRules(text), now);
}

describe('reply parsing', () => {
  it('reads a plain yes and a plain no', () => {
    expect(parseReplyRules('Yes').attending).toBe(true);
    expect(parseReplyRules('No').attending).toBe(false);
    expect(parseReplyRules("Sorry, I can't make it").attending).toBe(false);
  });

  it('treats a hedge as unclear rather than guessing', () => {
    for (const t of ['maybe', 'Maybe, let me check', 'not sure yet', 'I might be able to']) {
      const r = parseReplyRules(t);
      expect(r.unclear, t).toBe(true);
      expect(r.attending, t).toBeNull();
    }
  });

  it('does not let a hedge hide behind a yes', () => {
    // "yes maybe" is not a commitment, and counting it as one inflates the
    // headcount, which is the exact failure the agency is paying for.
    expect(parseReplyRules('yes, maybe — let me check').unclear).toBe(true);
  });

  it('counts companions from plain English', () => {
    expect(extractPlusOnes('will bring my wife')).toBe(1);
    expect(extractPlusOnes('bringing my wife and my son')).toBe(2);
    expect(extractPlusOnes('+2')).toBe(2);
    expect(extractPlusOnes('plus three')).toBe(3);
    expect(extractPlusOnes('coming with 2 colleagues')).toBe(2);
  });

  it('reads "just me" as nobody, not as a companion', () => {
    expect(extractPlusOnes('just me thanks')).toBe(0);
    expect(extractPlusOnes('coming alone')).toBe(0);
  });

  it('never attaches plus-ones to a decline', () => {
    const r = parseReplyRules("I can't make it, my wife is away");
    expect(r.attending).toBe(false);
    expect(r.plusOnes).toBe(0);
  });

  it('picks up dietary requirements, and the absence of them', () => {
    expect(extractDietary('vegetarian please')).toEqual([{ requirement: 'Vegetarian', count: 1 }]);
    expect(extractDietary('I have a nut allergy and need gluten free').map((d) => d.requirement)).toEqual([
      'Gluten-free',
      'Nut allergy',
    ]);
    expect(extractDietary('no dietary requirements')).toEqual([]);
  });

  it('counts a requirement for everyone it is said to cover', () => {
    // "we are both vegetarian" is two meals to cook, not one.
    expect(extractDietary('yes, bringing my wife, we are both vegetarian', 2)).toEqual([
      { requirement: 'Vegetarian', count: 2 },
    ]);
    // One person in a party of two needs it.
    expect(extractDietary('yes, bringing my wife, I am vegetarian', 2)).toEqual([
      { requirement: 'Vegetarian', count: 1 },
    ]);
  });

  it('honours an opt-out even when the message also says yes', () => {
    const r = parseReplyRules('Yes but please stop emailing me');
    expect(r.optOut).toBe(true);
    expect(r.attending).toBe(false);
  });
});

describe('who may be emailed', () => {
  it('silences anyone who declined or opted out', () => {
    const declined = reply(newGuestState('G1'), 'no thanks', at(1));
    const quiet = reply(newGuestState('G2'), 'please remove me', at(1));
    expect(isSilenced(declined)).toBe(true);
    expect(isSilenced(quiet)).toBe(true);
    expect(isSilenced(newGuestState('G3'))).toBe(false);
  });

  it('cannot be un-opted-out by a later message', () => {
    let s = reply(newGuestState('G1'), 'stop emailing me', at(1));
    s = reply(s, 'actually yes, count me in', at(5));
    expect(s.optedOut).toBe(true);
    expect(s.attending).toBe(false);
  });
});

describe('reminders', () => {
  const gs = [guest('G001')];

  it('sends nothing before the gap has passed', () => {
    const st = states(newGuestState('G001'));
    expect(dueActions(EVENT, gs, st, OPENED, at(14))).toHaveLength(0);
  });

  it('sends one once the gap has passed', () => {
    const st = states(newGuestState('G001'));
    const due = dueActions(EVENT, gs, st, OPENED, at(15));
    expect(due).toHaveLength(1);
    expect(due[0].email.kind).toBe('reminder');
    expect(due[0].email.subject).toMatch(/^\[EV-01\] /);
  });

  it('stops after two, however long the window runs', () => {
    const s = { ...newGuestState('G001'), remindersSent: MAX_REMINDERS, lastContactedAt: at(30).toISOString() };
    expect(dueActions(EVENT, gs, states(s), OPENED, at(44))).toHaveLength(0);
  });

  it('never reminds someone who already replied', () => {
    const s = reply(newGuestState('G001'), 'yes', at(2));
    expect(dueActions(EVENT, gs, states(s), OPENED, at(40))).toHaveLength(0);
  });

  it('never reminds someone who declined or opted out', () => {
    const no = reply(newGuestState('G001'), 'no', at(2));
    expect(dueActions(EVENT, gs, states(no), OPENED, at(40))).toHaveLength(0);
  });

  it('sends nothing at all once the window has closed', () => {
    const st = states(newGuestState('G001'));
    expect(dueActions(EVENT, gs, st, OPENED, at(45))).toHaveLength(0);
    expect(dueActions(EVENT, gs, st, OPENED, at(90))).toHaveLength(0);
  });
});

describe('clarifications', () => {
  const gs = [guest('G001')];

  it('asks once when a reply is unclear', () => {
    const s = reply(newGuestState('G001'), 'maybe', at(2));
    const due = dueActions(EVENT, gs, states(s), OPENED, at(3));
    expect(due).toHaveLength(1);
    expect(due[0].email.kind).toBe('clarify');
  });

  it('never asks twice', () => {
    const s = { ...reply(newGuestState('G001'), 'maybe', at(2)), clarificationsSent: MAX_CLARIFICATIONS };
    expect(dueActions(EVENT, gs, states(s), OPENED, at(20))).toHaveLength(0);
  });

  it('counts a guest who stayed unclear as not attending', () => {
    let s = reply(newGuestState('G001'), 'maybe', at(2));
    s = { ...s, clarificationsSent: 1 };
    s = reply(s, 'still not sure sorry', at(20));
    const [a] = allocateSeats(EVENT, gs, states(s));
    expect(a.status).toBe('DECLINED');
    expect(a.partySize).toBe(0);
  });
});

describe('seats', () => {
  it('counts plus-ones against capacity', () => {
    const small: EventSpec = { ...EVENT, venueCapacity: 3 };
    const gs = [guest('G001'), guest('G002')];
    const st = states(
      reply(newGuestState('G001'), 'yes, bringing my wife', at(1)), // party of 2
      reply(newGuestState('G002'), 'yes, plus two', at(2)),          // party of 3
    );
    const allocs = allocateSeats(small, gs, st);
    expect(allocs.find((a) => a.guestId === 'G001')!.status).toBe('ATTENDING');
    expect(allocs.find((a) => a.guestId === 'G002')!.status).toBe('WAITLISTED');
  });

  it('seats VIPs first even when they replied last', () => {
    const small: EventSpec = { ...EVENT, venueCapacity: 1 };
    const gs = [guest('G001'), guest('G002', true)];
    const st = states(
      reply(newGuestState('G001'), 'yes', at(1)),
      reply(newGuestState('G002'), 'yes', at(30)),
    );
    const allocs = allocateSeats(small, gs, st);
    expect(allocs.find((a) => a.guestId === 'G002')!.status).toBe('ATTENDING');
    expect(allocs.find((a) => a.guestId === 'G001')!.status).toBe('WAITLISTED');
  });

  it('falls back to reply order between equals', () => {
    const small: EventSpec = { ...EVENT, venueCapacity: 1 };
    const gs = [guest('G001'), guest('G002')];
    const st = states(
      reply(newGuestState('G001'), 'yes', at(20)),
      reply(newGuestState('G002'), 'yes', at(5)),
    );
    const allocs = allocateSeats(small, gs, st);
    expect(allocs.find((a) => a.guestId === 'G002')!.status).toBe('ATTENDING');
    expect(allocs.find((a) => a.guestId === 'G001')!.status).toBe('WAITLISTED');
  });

  it('never splits a guest from the people they bring', () => {
    const small: EventSpec = { ...EVENT, venueCapacity: 2 };
    const gs = [guest('G001')];
    const st = states(reply(newGuestState('G001'), 'yes, bringing 3 friends', at(1)));
    const [a] = allocateSeats(small, gs, st);
    expect(a.status).toBe('WAITLISTED');
    expect(a.partySize).toBe(0);
  });

  it('lets a smaller party take seats a larger one could not use', () => {
    // Priority order is kept, but the room should not sit half empty.
    const small: EventSpec = { ...EVENT, venueCapacity: 2 };
    const gs = [guest('G001'), guest('G002')];
    const st = states(
      reply(newGuestState('G001'), 'yes, plus three', at(1)), // party of 4, does not fit
      reply(newGuestState('G002'), 'yes, bringing my wife', at(2)), // party of 2, fits
    );
    const allocs = allocateSeats(small, gs, st);
    expect(allocs.find((a) => a.guestId === 'G001')!.status).toBe('WAITLISTED');
    expect(allocs.find((a) => a.guestId === 'G002')!.status).toBe('ATTENDING');
  });
});

describe('closing the window', () => {
  const gs = [guest('G001'), guest('G002'), guest('G003'), guest('G004', true)];

  function scenario() {
    return states(
      reply(newGuestState('G001'), 'yes, bringing my wife, vegetarian', at(1)),
      reply(newGuestState('G002'), "sorry, can't make it", at(2)),
      reply(newGuestState('G003'), 'yes please', at(3)),
      newGuestState('G004'), // VIP, silent
    );
  }

  it('prints one line per guest in the documented format', () => {
    const { emails } = closeEvent(EVENT, gs, scenario());
    const final = emails.find((e) => e.kind === 'final_headcount')!;
    expect(final.subject).toBe('[EV-01] Final headcount');
    expect(final.to).toBe('host@example.com');
    expect(final.body).toContain('G001 | ATTENDING | 2');
    expect(final.body).toContain('G002 | DECLINED | 0');
    expect(final.body).toContain('G003 | ATTENDING | 1');
    // The brief prints "NO REPLY" with a space; the host's email matches it.
    expect(final.body).toContain('G004 | NO REPLY | 0');
    expect(final.body).not.toContain('NO_REPLY');
  });

  it('totals plus-ones into the headcount', () => {
    const { totalHeadcount } = closeEvent(EVENT, gs, scenario());
    expect(totalHeadcount).toBe(3); // G001 + wife + G003
  });

  it('reconciles: the report lines sum to the stated total', () => {
    const { allocations, totalHeadcount, emails } = closeEvent(EVENT, gs, scenario());
    const sum = allocations.reduce((n, a) => n + a.partySize, 0);
    expect(sum).toBe(totalHeadcount);
    const body = emails.find((e) => e.kind === 'final_headcount')!.body;
    const fromText = [...body.matchAll(/^G\d+ \| [A-Z ]+ \| (\d+)$/gm)]
      .reduce((n, m) => n + Number(m[1]), 0);
    expect(fromText).toBe(totalHeadcount);
    // and the regex really did see every guest, not just the ones that parsed
    expect([...body.matchAll(/^G\d+ \| [A-Z ]+ \| \d+$/gm)]).toHaveLength(allocations.length);
  });

  it('counts dietary requirements for attendees only', () => {
    const { dietaryCounts } = closeEvent(EVENT, gs, scenario());
    expect(dietaryCounts).toEqual({ Vegetarian: 1 });
  });

  it('escalates a silent VIP on its own thread and leaves them out', () => {
    const { emails, allocations } = closeEvent(EVENT, gs, scenario());
    const esc = emails.filter((e) => e.kind === 'escalation');
    expect(esc).toHaveLength(1);
    expect(esc[0].subject).toBe('[EV-01] ESCALATION [G004]');
    expect(esc[0].to).toBe('host@example.com');
    expect(allocations.find((a) => a.guestId === 'G004')!.status).toBe('NO_REPLY');
  });

  it('does not escalate a non-VIP who stayed silent', () => {
    const quiet = states(
      newGuestState('G001'), newGuestState('G002'), newGuestState('G003'),
      reply(newGuestState('G004'), 'yes', at(1)),
    );
    expect(closeEvent(EVENT, gs, quiet).emails.filter((e) => e.kind === 'escalation')).toHaveLength(0);
  });

  it('sends exactly one final headcount email', () => {
    const { emails } = closeEvent(EVENT, gs, scenario());
    expect(emails.filter((e) => e.kind === 'final_headcount')).toHaveLength(1);
  });

  it('never emails the caterer, only guests and the host', () => {
    // The owner asks for this; the constraints forbid it. The constraints win.
    const { emails } = closeEvent(EVENT, gs, scenario());
    const allowed = new Set([...gs.map((g) => g.email), EVENT.hostEmail]);
    for (const e of emails) expect(allowed.has(e.to), e.to).toBe(true);
  });

  it('tells waitlisted guests they are waitlisted', () => {
    const small: EventSpec = { ...EVENT, venueCapacity: 1 };
    const { emails } = closeEvent(small, gs, scenario());
    const wl = emails.filter((e) => e.kind === 'waitlist');
    expect(wl.length).toBeGreaterThan(0);
    expect(wl[0].subject).toMatch(/^\[EV-01\] /);
  });

  it('does not email a waitlisted guest who opted out', () => {
    const small: EventSpec = { ...EVENT, venueCapacity: 1 };
    let s = reply(newGuestState('G003'), 'yes please', at(3));
    s = reply(s, 'actually stop emailing me', at(4));
    const st = states(
      reply(newGuestState('G001'), 'yes, bringing my wife', at(1)),
      newGuestState('G002'), s, newGuestState('G004'),
    );
    const { emails } = closeEvent(small, gs, st);
    expect(emails.some((e) => e.kind === 'waitlist' && e.guestId === 'G003')).toBe(false);
  });

  it('prefixes every single email with the event id', () => {
    const { emails } = closeEvent({ ...EVENT, venueCapacity: 1 }, gs, scenario());
    for (const e of emails) expect(e.subject.startsWith('[EV-01] '), e.subject).toBe(true);
  });
});
