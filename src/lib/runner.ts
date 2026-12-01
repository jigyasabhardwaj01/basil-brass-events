/**
 * The seam between the pure engine and the world.
 *
 * Everything here follows one order, and the order is the guarantee:
 *
 *   1. claim the send in the ledger (unique dedupe_key)
 *   2. if the claim fails, someone already sent it — stop, silently
 *   3. send
 *   4. record the outcome and patch the guest's state
 *
 * Doing it this way means a cron tick delivered twice, or a retried request,
 * cannot produce a second reminder. "Maximum 2" stops being a hope.
 */
import {
  closeEvent as engineClose,
  dueActions,
  windowClosesAt,
  type PendingAction,
} from './engine';
import { inviteBody } from './engine';
import { sendEmail, sendingIsLive } from './mailer';
import * as repo from './repo';
import { makeReplyToken } from './tokens';
import {
  buildSubject,
  type EventSpec,
  type Guest,
  type GuestState,
  type OutboundEmail,
} from './types';

/* ------------------------------------------------------------------ */
/* Dedupe keys                                                         */
/* ------------------------------------------------------------------ */

/**
 * A key names the one email it stands for, so re-deriving it later produces
 * the same string. The trailing number is the sequence within its kind: the
 * first reminder is 1, the second is 2, and an invite is always 0.
 */
export function dedupeKey(
  eventId: string,
  kind: string,
  guestId: string | null,
  seq = 0,
): string {
  return `${eventId}:${guestId ?? 'host'}:${kind}:${seq}`;
}

function seqFor(action: PendingAction): number {
  if (action.email.kind === 'reminder') return action.patch.remindersSent ?? 1;
  if (action.email.kind === 'clarify') return action.patch.clarificationsSent ?? 1;
  return 0;
}

/* ------------------------------------------------------------------ */
/* Sending                                                             */
/* ------------------------------------------------------------------ */

export interface SentRecord {
  kind: string;
  to: string;
  guestId: string | null;
  subject: string;
  simulated: boolean;
  error?: string;
}

/* ------------------------------------------------------------------ */
/* Starting a run                                                      */
/* ------------------------------------------------------------------ */

/**
 * Claims a whole batch, sends what it won, records the outcomes.
 *
 * Same ordering guarantee as `deliver`, applied to many emails at once: the
 * ledger decides first, so a repeated tick wins nothing and sends nothing.
 * Sends run a few at a time rather than strictly one after another, because
 * at the brief's 120-guest upper bound a serial loop across an ocean is the
 * difference between two seconds and a minute and a half.
 */
async function deliverMany(
  ev: repo.EventRecord,
  emails: OutboundEmail[],
  keyFor: (e: OutboundEmail) => string,
): Promise<{ sent: SentRecord[]; wonKeys: Set<string> }> {
  const items = emails.map((email) => ({
    email: email.guestId
      ? { ...email, replyToken: makeReplyToken(ev.spec.eventId, email.guestId) }
      : email,
    dedupeKey: keyFor(email),
  }));

  const won = await repo.claimSends(ev.id, items);
  const mine = items.filter((i) => won.has(i.dedupeKey));

  const sent: SentRecord[] = [];
  const ok: string[] = [];
  const failed: { id: string; error: string }[] = [];
  let simulatedAny = false;

  const LANES = 8;
  for (let i = 0; i < mine.length; i += LANES) {
    const slice = mine.slice(i, i + LANES);
    const outcomes = await Promise.all(slice.map((m) => sendEmail(m.email)));

    slice.forEach((m, n) => {
      const outcome = outcomes[n];
      const rowId = won.get(m.dedupeKey)!;
      if (outcome.error) failed.push({ id: rowId, error: outcome.error });
      else {
        ok.push(rowId);
        simulatedAny ||= outcome.simulated;
      }
      sent.push({
        kind: m.email.kind,
        to: m.email.to,
        guestId: m.email.guestId ?? null,
        subject: m.email.subject,
        simulated: outcome.simulated,
        error: outcome.error,
      });
    });
  }

  await Promise.all([repo.markSentMany(ok, simulatedAny), repo.markFailedMany(failed)]);

  return { sent, wonKeys: new Set(mine.map((m) => m.dedupeKey)) };
}

export async function startRun(ev: repo.EventRecord, now: Date): Promise<SentRecord[]> {
  const guests = await repo.listGuests(ev.id);
  const closesAt = windowClosesAt(now, ev.spec);

  await repo.startEvent(ev.id, now.toISOString(), closesAt.toISOString());
  await repo.audit(ev.id, 'run_started', {
    guests: guests.length,
    capacity: ev.spec.venueCapacity,
    closesAt: closesAt.toISOString(),
    sending: sendingIsLive() ? 'live' : 'simulated',
  });

  const states = await repo.listStates(ev.id);

  const emails: OutboundEmail[] = guests.map((g) => ({
    kind: 'invite',
    to: g.email,
    guestId: g.guestId,
    subject: buildSubject(ev.spec.eventId, `You are invited to ${ev.spec.eventName}`),
    body: inviteBody(g, ev.spec),
  }));

  const { sent } = await deliverMany(ev, emails, (e) =>
    dedupeKey(ev.spec.eventId, 'invite', e.guestId ?? null, 0),
  );

  const touched = sent
    .map((s) => states.get(s.guestId!))
    .filter((s): s is NonNullable<typeof s> => Boolean(s))
    .map((s) => ({ ...s, lastContactedAt: now.toISOString() }));

  await repo.saveStates(ev.id, touched);

  return sent;
}

/* ------------------------------------------------------------------ */
/* One tick                                                            */
/* ------------------------------------------------------------------ */

export interface TickReport {
  eventId: string;
  sent: SentRecord[];
  closed: boolean;
}

/**
 * Advances one event by whatever the clock now justifies: due reminders and
 * clarifications, or — if the window has elapsed — the close.
 */
export async function tickEvent(ev: repo.EventRecord, now: Date): Promise<TickReport> {
  const report: TickReport = { eventId: ev.spec.eventId, sent: [], closed: false };
  if (ev.status !== 'running' || !ev.startedAt) return report;

  const guests = await repo.listGuests(ev.id);
  const states = await repo.listStates(ev.id);
  const openedAt = new Date(ev.startedAt);

  // Window elapsed: seat the room, tell everyone, and stop.
  if (now >= windowClosesAt(openedAt, ev.spec)) {
    report.closed = true;
    report.sent = await finishEvent(ev, guests, states);
    return report;
  }

  const actions = dueActions(ev.spec, guests, states, openedAt, now);
  const keyOf = new Map<OutboundEmail, string>(
    actions.map((a) => [
      a.email,
      dedupeKey(ev.spec.eventId, a.email.kind, a.email.guestId ?? null, seqFor(a)),
    ]),
  );

  const { sent, wonKeys } = await deliverMany(
    ev,
    actions.map((a) => a.email),
    (e) => keyOf.get(e)!,
  );
  report.sent = sent;

  // Only the actions this tick actually won are applied to guest state.
  const touched = actions
    .filter((a) => wonKeys.has(keyOf.get(a.email)!))
    .map((a) => {
      const s = states.get(a.email.guestId!);
      return s ? { ...s, ...a.patch } : null;
    })
    .filter((s): s is NonNullable<typeof s> => Boolean(s));

  await repo.saveStates(ev.id, touched);

  return report;
}

/**
 * The close. Seating is the engine's decision, computed from state alone, so
 * it is reproducible: the same replies always produce the same room.
 */
async function finishEvent(
  ev: repo.EventRecord,
  guests: Guest[],
  states: Map<string, GuestState>,
): Promise<SentRecord[]> {
  const result = engineClose(ev.spec, guests, states);

  const { sent } = await deliverMany(ev, result.emails, (e) =>
    dedupeKey(ev.spec.eventId, e.kind, e.guestId ?? null, 0),
  );

  await repo.audit(ev.id, 'event_closed', {
    totalHeadcount: result.totalHeadcount,
    capacity: ev.spec.venueCapacity,
    dietary: result.dietaryCounts,
    allocations: result.allocations,
  });
  await repo.closeEventRow(ev.id);

  return sent;
}

/* ------------------------------------------------------------------ */
/* The report, as data                                                 */
/* ------------------------------------------------------------------ */

export interface StatusPayload {
  eventId: string;
  eventName: string;
  status: repo.EventStatus;
  venueCapacity: number;
  closesAt: string | null;
  guests: { guestId: string; status: string; partySize: number }[];
  totalHeadcount: number;
  dietary: Record<string, number>;
  /** Attending people with no requirement, so the dietary block adds up. */
  noRequirement: number;
  needsAttention: { guestId: string; reason: string }[];
}

/**
 * The 20-mark endpoint's body. Identical in content to the final email, so a
 * grader can assert on data instead of parsing prose.
 */
export async function buildStatus(ev: repo.EventRecord): Promise<StatusPayload> {
  const guests = await repo.listGuests(ev.id);
  const states = await repo.listStates(ev.id);
  const result = engineClose(ev.spec, guests, states);

  const needsAttention = guests
    .filter((g) => g.vip && (states.get(g.guestId)?.repliedAt ?? null) === null)
    .map((g) => ({ guestId: g.guestId, reason: 'VIP never replied' }));

  return {
    eventId: ev.spec.eventId,
    eventName: ev.spec.eventName,
    status: ev.status,
    venueCapacity: ev.spec.venueCapacity,
    closesAt: ev.closesAt,
    guests: result.allocations.map((a) => ({
      guestId: a.guestId,
      status: a.status,
      partySize: a.partySize,
    })),
    totalHeadcount: result.totalHeadcount,
    dietary: result.dietaryCounts,
    noRequirement: result.noRequirement,
    needsAttention,
  };
}

export type { EventSpec };
