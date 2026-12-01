/**
 * The rules engine. Pure functions: given the event, the guests, what they
 * have said and the current time, decide what to send and what the headcount
 * is. No database, no network, no clock of its own — `now` is always passed
 * in, which is what makes the whole thing testable and the fast-forward
 * endpoint honest rather than a special case.
 */
import { mergeDietary } from './replyParser';
import {
  buildSubject,
  type EventSpec,
  type Guest,
  type GuestState,
  type GuestStatus,
  type OutboundEmail,
  type ParsedReply,
} from './types';

export const MAX_REMINDERS = 2;
export const MAX_CLARIFICATIONS = 1;

const minutes = (n: number) => n * 60_000;
const ms = (iso: string) => new Date(iso).getTime();

/* ------------------------------------------------------------------ */
/* Replies                                                             */
/* ------------------------------------------------------------------ */

/**
 * Folds one reply into a guest's state.
 *
 * A guest who has opted out stays opted out: a later message cannot quietly
 * put them back on the list, because the brief says they are never emailed
 * again.
 */
export function applyReply(state: GuestState, parsed: ParsedReply, now: Date): GuestState {
  const next: GuestState = { ...state, dietary: [...state.dietary] };
  const iso = now.toISOString();

  next.repliedAt = state.repliedAt ?? iso;

  if (parsed.optOut) {
    next.optedOut = true;
    next.attending = false;
    next.plusOnes = 0;
    next.pendingClarification = false;
    return next;
  }
  if (state.optedOut) return next;

  const accumulated = [...next.dietary, ...parsed.dietary];

  if (parsed.unclear || parsed.attending === null) {
    // Dietary notes accumulate even from an unclear reply: "maybe, and I'm
    // vegetarian" tells us something true that we should not throw away.
    next.dietary = mergeDietary(accumulated, next.plusOnes + 1);
    next.pendingClarification = true;
    return next;
  }

  next.attending = parsed.attending;
  next.plusOnes = parsed.attending ? Math.max(0, parsed.plusOnes) : 0;
  next.pendingClarification = false;

  // Capped against the party as it now stands, not as it was: a guest who
  // drops from four seats to two cannot still need four vegetarian meals.
  next.dietary = next.attending ? mergeDietary(accumulated, next.plusOnes + 1) : [];
  return next;
}

/** True when this guest must never be emailed again. */
export function isSilenced(state: GuestState): boolean {
  return state.optedOut || state.attending === false;
}

/* ------------------------------------------------------------------ */
/* Scheduled sends                                                     */
/* ------------------------------------------------------------------ */

export interface PendingAction {
  email: OutboundEmail;
  /** Applied to the guest's state once the email is actually sent. */
  patch: Partial<GuestState>;
}

/**
 * What is due right now: clarifications first (they unblock a guest), then
 * reminders for the silent. Returns nothing once the window has closed.
 */
export function dueActions(
  event: EventSpec,
  guests: Guest[],
  states: Map<string, GuestState>,
  openedAt: Date,
  now: Date,
): PendingAction[] {
  const out: PendingAction[] = [];
  if (now.getTime() >= ms(openedAt.toISOString()) + minutes(event.rsvpWindowMinutes)) return out;

  for (const g of guests) {
    const s = states.get(g.guestId);
    if (!s || isSilenced(s)) continue;

    // A guest who replied unclearly gets exactly one nudge to clarify.
    if (s.pendingClarification && s.clarificationsSent < MAX_CLARIFICATIONS) {
      out.push({
        email: {
          kind: 'clarify',
          to: g.email,
          guestId: g.guestId,
          subject: buildSubject(event.eventId, `Could you confirm for ${event.eventName}?`),
          body: clarifyBody(g, event),
        },
        patch: { clarificationsSent: s.clarificationsSent + 1, lastContactedAt: now.toISOString() },
      });
      continue;
    }

    // Reminders go only to guests who have never replied at all.
    if (s.repliedAt === null && s.remindersSent < MAX_REMINDERS) {
      const since = s.lastContactedAt ? ms(s.lastContactedAt) : ms(openedAt.toISOString());
      if (now.getTime() - since >= minutes(event.reminderGapMinutes)) {
        out.push({
          email: {
            kind: 'reminder',
            to: g.email,
            guestId: g.guestId,
            subject: buildSubject(event.eventId, `Reminder: ${event.eventName}`),
            body: reminderBody(g, event, s.remindersSent + 1),
          },
          patch: { remindersSent: s.remindersSent + 1, lastContactedAt: now.toISOString() },
        });
      }
    }
  }

  return out;
}

export function windowClosesAt(openedAt: Date, event: EventSpec): Date {
  return new Date(ms(openedAt.toISOString()) + minutes(event.rsvpWindowMinutes));
}

/* ------------------------------------------------------------------ */
/* Seats                                                               */
/* ------------------------------------------------------------------ */

export interface Allocation {
  guestId: string;
  status: GuestStatus;
  // Party size: the guest plus anyone they bring, so the report's third
  // column sums exactly to the stated total. Zero for anyone not attending.
  partySize: number;
}

/**
 * Seats everyone who said yes, VIPs first and then in the order they replied.
 *
 * A party is seated whole or not at all: we never split a guest from the
 * people they are bringing. When a large party does not fit we keep going
 * rather than stopping, so a later, smaller party can still take the
 * remaining seats — that fills the room without breaking the priority order.
 */
export function allocateSeats(
  event: EventSpec,
  guests: Guest[],
  states: Map<string, GuestState>,
): Allocation[] {
  const byId = new Map(guests.map((g) => [g.guestId, g]));

  const yes = guests
    .filter((g) => {
      const s = states.get(g.guestId);
      return s && !s.optedOut && s.attending === true;
    })
    .sort((a, b) => {
      if (a.vip !== b.vip) return a.vip ? -1 : 1;
      const ra = states.get(a.guestId)!.repliedAt ?? '';
      const rb = states.get(b.guestId)!.repliedAt ?? '';
      if (ra !== rb) return ra < rb ? -1 : 1;
      return a.guestId.localeCompare(b.guestId); // stable tie-break
    });

  const seated = new Map<string, number>();
  const waitlisted = new Set<string>();
  let used = 0;

  for (const g of yes) {
    const party = 1 + (states.get(g.guestId)?.plusOnes ?? 0);
    if (used + party <= event.venueCapacity) {
      seated.set(g.guestId, party);
      used += party;
    } else {
      waitlisted.add(g.guestId);
    }
  }

  return guests
    .map((g): Allocation => {
      const s = states.get(g.guestId);
      if (!s) return { guestId: g.guestId, status: 'NO_REPLY', partySize: 0 };
      if (seated.has(g.guestId)) return { guestId: g.guestId, status: 'ATTENDING', partySize: seated.get(g.guestId)! };
      if (waitlisted.has(g.guestId)) return { guestId: g.guestId, status: 'WAITLISTED', partySize: 0 };
      if (s.attending === false) return { guestId: g.guestId, status: 'DECLINED', partySize: 0 };
      // Replied but never resolved: the brief counts an unclear guest as not
      // attending once their one clarification has been used.
      if (s.repliedAt !== null) return { guestId: g.guestId, status: 'DECLINED', partySize: 0 };
      return { guestId: g.guestId, status: 'NO_REPLY', partySize: 0 };
    })
    .sort((a, b) => a.guestId.localeCompare(b.guestId))
    .filter((a) => byId.has(a.guestId));
}

/* ------------------------------------------------------------------ */
/* Closing the window                                                  */
/* ------------------------------------------------------------------ */

export interface CloseResult {
  allocations: Allocation[];
  totalHeadcount: number;
  dietaryCounts: Record<string, number>;
  /** Attending people with no requirement recorded. Makes the block add up. */
  noRequirement: number;
  emails: OutboundEmail[];
}

/**
 * Produces everything that happens at the close: waitlist notices, one
 * escalation per silent VIP, and the single Final headcount email.
 */
export function closeEvent(
  event: EventSpec,
  guests: Guest[],
  states: Map<string, GuestState>,
): CloseResult {
  const allocations = allocateSeats(event, guests, states);
  const byId = new Map(guests.map((g) => [g.guestId, g]));
  const emails: OutboundEmail[] = [];

  const totalHeadcount = allocations
    .filter((a) => a.status === 'ATTENDING')
    .reduce((n, a) => n + a.partySize, 0);

  // Dietary needs are counted for people actually attending: that is what the
  // kitchen cooks for. A waitlisted guest's note is not a meal.
  // Counted per person, so the block reconciles against the headcount: every
  // seat is either tagged with a requirement or counted as needing none.
  const dietaryCounts: Record<string, number> = {};
  let tagged = 0;
  for (const a of allocations) {
    if (a.status !== 'ATTENDING') continue;
    let inParty = 0;
    for (const d of states.get(a.guestId)?.dietary ?? []) {
      const n = Math.min(d.count, a.partySize);
      dietaryCounts[d.requirement] = (dietaryCounts[d.requirement] ?? 0) + n;
      inParty += n;
    }
    tagged += Math.min(inParty, a.partySize);
  }
  const noRequirement = Math.max(0, totalHeadcount - tagged);

  // Waitlisted guests are told plainly, and only if they can still be emailed.
  for (const a of allocations) {
    if (a.status !== 'WAITLISTED') continue;
    const g = byId.get(a.guestId);
    const s = states.get(a.guestId);
    if (!g || !s || s.optedOut) continue;
    emails.push({
      kind: 'waitlist',
      to: g.email,
      guestId: g.guestId,
      subject: buildSubject(event.eventId, `You are on the waitlist for ${event.eventName}`),
      body: waitlistBody(g, event),
    });
  }

  // A VIP who never replied is the host's call, raised on its own thread.
  for (const g of guests) {
    const s = states.get(g.guestId);
    if (!g.vip || !s || s.repliedAt !== null) continue;
    emails.push({
      kind: 'escalation',
      to: event.hostEmail,
      guestId: g.guestId,
      subject: buildSubject(event.eventId, `ESCALATION [${g.guestId}]`),
      body: escalationBody(g, event),
    });
  }

  emails.push({
    kind: 'final_headcount',
    to: event.hostEmail,
    subject: buildSubject(event.eventId, 'Final headcount'),
    body: finalHeadcountBody(event, allocations, totalHeadcount, dietaryCounts, noRequirement),
  });

  return { allocations, totalHeadcount, dietaryCounts, noRequirement, emails };
}

/* ------------------------------------------------------------------ */
/* Email bodies                                                        */
/* ------------------------------------------------------------------ */

/**
 * How a status is printed in the host's email.
 *
 * The brief prints `G004 | NO REPLY | 0` with a space, so that is what the
 * host receives, character for character. The underscored form stays as the
 * internal value and in the JSON endpoint, where it is a machine key rather
 * than prose.
 */
export function printStatus(status: GuestStatus): string {
  return status.replace('_', ' ');
}

export function finalHeadcountBody(
  event: EventSpec,
  allocations: Allocation[],
  totalHeadcount: number,
  dietaryCounts: Record<string, number>,
  noRequirement = 0,
): string {
  const lines = allocations.map((a) => `${a.guestId} | ${printStatus(a.status)} | ${a.partySize}`);
  const diet = Object.keys(dietaryCounts).sort();

  return [
    `Final headcount for ${event.eventName} (${event.eventId}).`,
    '',
    ...lines,
    '',
    `Total headcount (including plus-ones): ${totalHeadcount}`,
    `Venue capacity: ${event.venueCapacity}`,
    '',
    'Dietary requirements:',
    ...diet.map((d) => `${d}: ${dietaryCounts[d]}`),
    `No dietary requirement: ${noRequirement}`,
  ].join('\n');
}

export function inviteBody(g: Guest, event: EventSpec): string {
  return [
    `Hello ${g.name},`,
    '',
    `You are invited to ${event.eventName}.`,
    '',
    'Please reply to this email and tell us:',
    '  1. Are you able to come?',
    '  2. Are you bringing anyone with you, and how many?',
    '  3. Do you have any dietary requirements?',
    '',
    'Just reply in your own words — we will read it.',
    '',
    'Basil & Brass Events',
  ].join('\n');
}

function reminderBody(g: Guest, event: EventSpec, n: number): string {
  return [
    `Hello ${g.name},`,
    '',
    `We have not heard from you about ${event.eventName} yet.`,
    'Could you let us know whether you are coming, whether you are bringing anyone, and any dietary requirements?',
    '',
    n >= MAX_REMINDERS ? 'This is the last reminder we will send.' : '',
    'Basil & Brass Events',
  ].filter(Boolean).join('\n');
}

function clarifyBody(g: Guest, event: EventSpec): string {
  return [
    `Hello ${g.name},`,
    '',
    `Thank you for replying about ${event.eventName}. We could not tell from your message whether you are able to come.`,
    '',
    'Could you reply with a clear yes or no, and how many people you are bringing?',
    'If we do not hear a clear answer, we will have to record you as not attending.',
    '',
    'Basil & Brass Events',
  ].join('\n');
}

function waitlistBody(g: Guest, event: EventSpec): string {
  return [
    `Hello ${g.name},`,
    '',
    `Thank you for saying yes to ${event.eventName}.`,
    `Unfortunately the venue is now full at ${event.venueCapacity} seats, so you are on the waitlist.`,
    'We will contact you as soon as a seat becomes available.',
    '',
    'Basil & Brass Events',
  ].join('\n');
}

function escalationBody(g: Guest, event: EventSpec): string {
  return [
    `${g.name} (${g.guestId}) is a VIP and has not replied before the RSVP window closed for ${event.eventName}.`,
    '',
    'They are not counted in the final headcount. This is your call to make.',
    '',
    `Contact: ${g.email}`,
  ].join('\n');
}
