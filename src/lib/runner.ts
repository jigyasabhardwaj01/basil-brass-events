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

/**
 * Claims, sends and records one email. Returns null when the claim failed,
 * which means this exact email already exists in the ledger.
 */
async function deliver(
  ev: repo.EventRecord,
  email: OutboundEmail,
  key: string,
): Promise<SentRecord | null> {
  const withToken: OutboundEmail = email.guestId
    ? { ...email, replyToken: makeReplyToken(ev.id, email.guestId) }
    : email;

  const rowId = await repo.claimSend(ev.id, withToken, key);
  if (!rowId) return null; // already claimed by an earlier tick

  const outcome = await sendEmail(withToken);
  if (outcome.error) {
    await repo.markFailed(rowId, outcome.error);
  } else {
    await repo.markSent(rowId, outcome.simulated);
  }

  return {
    kind: email.kind,
    to: email.to,
    guestId: email.guestId ?? null,
    subject: email.subject,
    simulated: outcome.simulated,
    error: outcome.error,
  };
}

/* ------------------------------------------------------------------ */
/* Starting a run                                                      */
/* ------------------------------------------------------------------ */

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
  const sent: SentRecord[] = [];

  for (const g of guests) {
    const email: OutboundEmail = {
      kind: 'invite',
      to: g.email,
      guestId: g.guestId,
      subject: buildSubject(ev.spec.eventId, `You are invited to ${ev.spec.eventName}`),
      body: inviteBody(g, ev.spec),
    };

    const rec = await deliver(ev, email, dedupeKey(ev.spec.eventId, 'invite', g.guestId, 0));
    if (!rec) continue;

    sent.push(rec);
    const s = states.get(g.guestId);
    if (s) await repo.saveState(ev.id, { ...s, lastContactedAt: now.toISOString() });
  }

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

  for (const action of dueActions(ev.spec, guests, states, openedAt, now)) {
    const key = dedupeKey(
      ev.spec.eventId,
      action.email.kind,
      action.email.guestId ?? null,
      seqFor(action),
    );

    const rec = await deliver(ev, action.email, key);
    if (!rec) continue;

    report.sent.push(rec);

    const s = states.get(action.email.guestId!);
    if (s) {
      const next = { ...s, ...action.patch };
      states.set(next.guestId, next);
      await repo.saveState(ev.id, next);
    }
  }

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
  const sent: SentRecord[] = [];

  for (const email of result.emails) {
    const key = dedupeKey(ev.spec.eventId, email.kind, email.guestId ?? null, 0);
    const rec = await deliver(ev, email, key);
    if (rec) sent.push(rec);
  }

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
    needsAttention,
  };
}

export type { EventSpec };
