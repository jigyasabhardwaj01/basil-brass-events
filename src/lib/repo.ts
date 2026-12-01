/**
 * Repository layer: rows in, domain types out.
 *
 * Every function here is the translation between the snake_case database and
 * the camelCase domain in `types.ts`. The engine never sees a row and never
 * sees a connection; that is the whole point of this file existing.
 */
import { sql } from './db';
import type {
  EmailKind,
  EventSpec,
  Guest,
  GuestState,
  OutboundEmail,
  ParsedReply,
} from './types';

export type EventStatus = 'draft' | 'running' | 'closed';

export interface EventRecord {
  id: string; // uuid primary key
  spec: EventSpec;
  status: EventStatus;
  startedAt: string | null;
  closesAt: string | null;
}

/* ------------------------------------------------------------------ */
/* Mapping                                                             */
/* ------------------------------------------------------------------ */

const iso = (v: unknown): string | null =>
  v == null ? null : new Date(v as string).toISOString();

function toEventRecord(r: Record<string, any>): EventRecord {
  return {
    id: r.id,
    spec: {
      eventId: r.event_id,
      eventName: r.name,
      venueCapacity: r.venue_capacity,
      hostEmail: r.host_email,
      reminderGapMinutes: r.reminder_gap_minutes,
      rsvpWindowMinutes: r.rsvp_window_minutes,
    },
    status: r.status,
    startedAt: iso(r.started_at),
    closesAt: iso(r.closes_at),
  };
}

function toGuest(r: Record<string, any>): Guest {
  return { guestId: r.guest_id, name: r.name, email: r.email, vip: r.vip };
}

function toGuestState(r: Record<string, any>): GuestState {
  return {
    guestId: r.guest_id,
    attending: r.attending,
    plusOnes: r.plus_ones,
    dietary: r.dietary ?? [],
    optedOut: r.opted_out,
    repliedAt: iso(r.replied_at),
    remindersSent: r.reminders_sent,
    clarificationsSent: r.clarifications_sent,
    pendingClarification: r.pending_clarification,
    lastContactedAt: iso(r.last_contacted_at),
  };
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

export async function createEvent(spec: EventSpec, guests: Guest[]): Promise<EventRecord> {
  const db = sql();
  const [row] = (await db`
    insert into events (event_id, name, host_email, venue_capacity,
                        reminder_gap_minutes, rsvp_window_minutes, status)
    values (${spec.eventId}, ${spec.eventName}, ${spec.hostEmail}, ${spec.venueCapacity},
            ${spec.reminderGapMinutes}, ${spec.rsvpWindowMinutes}, 'draft')
    returning *
  `) as Record<string, any>[];

  const id = row.id as string;

  // One statement per table rather than two per guest. The brief's upper
  // bound is 120 guests; a round trip each was 240 of them, and the database
  // is not on the same continent as the function.
  const ids = guests.map((g) => g.guestId);

  await db`
    insert into guests (event_id, guest_id, name, email, vip)
    select ${id}, * from unnest(
      ${ids}::text[],
      ${guests.map((g) => g.name)}::text[],
      ${guests.map((g) => g.email)}::text[],
      ${guests.map((g) => g.vip)}::boolean[]
    )
    on conflict (event_id, guest_id) do nothing
  `;

  await db`
    insert into guest_state (event_id, guest_id)
    select ${id}, * from unnest(${ids}::text[])
    on conflict (event_id, guest_id) do nothing
  `;

  return toEventRecord(row);
}

export async function getEvent(id: string): Promise<EventRecord | null> {
  const rows = (await sql()`
    select * from events where id::text = ${id} or event_id = ${id} limit 1
  `) as Record<string, any>[];
  return rows.length ? toEventRecord(rows[0]) : null;
}

export async function listEvents(): Promise<EventRecord[]> {
  const rows = (await sql()`
    select * from events order by created_at desc
  `) as Record<string, any>[];
  return rows.map(toEventRecord);
}

export async function listRunningEvents(): Promise<EventRecord[]> {
  const rows = (await sql()`
    select * from events where status = 'running' order by created_at
  `) as Record<string, any>[];
  return rows.map(toEventRecord);
}

export async function startEvent(id: string, startedAt: string, closesAt: string): Promise<void> {
  await sql()`
    update events
       set status = 'running', started_at = ${startedAt}, closes_at = ${closesAt}
     where id = ${id} and status = 'draft'
  `;
}

export async function closeEventRow(id: string): Promise<void> {
  await sql()`update events set status = 'closed' where id = ${id}`;
}

/* ------------------------------------------------------------------ */
/* Guests and their state                                              */
/* ------------------------------------------------------------------ */

export async function listGuests(eventUuid: string): Promise<Guest[]> {
  const rows = (await sql()`
    select * from guests where event_id = ${eventUuid} order by guest_id
  `) as Record<string, any>[];
  return rows.map(toGuest);
}

export async function listStates(eventUuid: string): Promise<Map<string, GuestState>> {
  const rows = (await sql()`
    select * from guest_state where event_id = ${eventUuid} order by guest_id
  `) as Record<string, any>[];
  return new Map(rows.map((r) => [r.guest_id as string, toGuestState(r)]));
}

/**
 * One guest's state, with the version it was read at.
 *
 * The version is deliberately kept out of `GuestState`: the engine is pure
 * and has no business knowing that storage exists, let alone that storage
 * has opinions about concurrency.
 */
export async function readStateForUpdate(
  eventUuid: string,
  guestId: string,
): Promise<{ state: GuestState; version: number } | null> {
  const rows = (await sql()`
    select * from guest_state where event_id = ${eventUuid} and guest_id = ${guestId} limit 1
  `) as Record<string, any>[];
  if (!rows.length) return null;
  return { state: toGuestState(rows[0]), version: rows[0].version as number };
}

/**
 * Writes a guest's state only if nobody else has written it since we read.
 * Returns false when the row has moved on, which tells the caller to read
 * again and re-apply rather than clobber someone else's work.
 */
export async function saveStateIfUnchanged(
  eventUuid: string,
  s: GuestState,
  expectedVersion: number,
): Promise<boolean> {
  const rows = (await sql()`
    update guest_state
       set attending = ${s.attending},
           plus_ones = ${s.plusOnes},
           dietary = ${JSON.stringify(s.dietary)}::jsonb,
           opted_out = ${s.optedOut},
           replied_at = ${s.repliedAt},
           reminders_sent = ${s.remindersSent},
           clarifications_sent = ${s.clarificationsSent},
           pending_clarification = ${s.pendingClarification},
           last_contacted_at = ${s.lastContactedAt},
           version = version + 1
     where event_id = ${eventUuid} and guest_id = ${s.guestId} and version = ${expectedVersion}
     returning guest_id
  `) as Record<string, any>[];
  return rows.length > 0;
}

export async function saveState(eventUuid: string, s: GuestState): Promise<void> {
  await sql()`
    update guest_state
       set attending = ${s.attending},
           plus_ones = ${s.plusOnes},
           dietary = ${JSON.stringify(s.dietary)}::jsonb,
           opted_out = ${s.optedOut},
           replied_at = ${s.repliedAt},
           reminders_sent = ${s.remindersSent},
           clarifications_sent = ${s.clarificationsSent},
           pending_clarification = ${s.pendingClarification},
           last_contacted_at = ${s.lastContactedAt},
           version = version + 1
     where event_id = ${eventUuid} and guest_id = ${s.guestId}
  `;
}

/* ------------------------------------------------------------------ */
/* The outbox — where exactly-once lives                               */
/* ------------------------------------------------------------------ */

export interface OutboxRow {
  id: string;
  guestId: string | null;
  kind: EmailKind;
  to: string;
  subject: string;
  body: string;
  dedupeKey: string;
  createdAt: string;
  sentAt: string | null;
  simulated: boolean;
  error: string | null;
}

/**
 * Claims the right to send one email.
 *
 * The row goes in before the send, and the unique index on dedupe_key does
 * the rest: a second attempt with the same key inserts nothing and returns
 * null, so a cron tick delivered twice cannot produce a second reminder.
 * Returns the new row's id, or null when this email was already claimed.
 */
export async function claimSend(
  eventUuid: string,
  email: OutboundEmail,
  dedupeKey: string,
): Promise<string | null> {
  const rows = (await sql()`
    insert into outbox (event_id, guest_id, kind, "to", subject, body, dedupe_key)
    values (${eventUuid}, ${email.guestId ?? null}, ${email.kind}, ${email.to},
            ${email.subject}, ${email.body}, ${dedupeKey})
    on conflict (dedupe_key) do nothing
    returning id
  `) as Record<string, any>[];
  return rows.length ? (rows[0].id as string) : null;
}

/**
 * Claims many sends at once, with the same guarantee as claimSend: the
 * unique index decides, and only the keys that were genuinely inserted come
 * back. Anything already in the ledger is simply absent from the result.
 */
export async function claimSends(
  eventUuid: string,
  items: { email: OutboundEmail; dedupeKey: string }[],
): Promise<Map<string, string>> {
  if (items.length === 0) return new Map();

  const rows = (await sql()`
    insert into outbox (event_id, guest_id, kind, "to", subject, body, dedupe_key)
    select ${eventUuid}, * from unnest(
      ${items.map((i) => i.email.guestId ?? null)}::text[],
      ${items.map((i) => i.email.kind)}::text[],
      ${items.map((i) => i.email.to)}::text[],
      ${items.map((i) => i.email.subject)}::text[],
      ${items.map((i) => i.email.body)}::text[],
      ${items.map((i) => i.dedupeKey)}::text[]
    )
    on conflict (dedupe_key) do nothing
    returning id, dedupe_key
  `) as Record<string, any>[];

  return new Map(rows.map((r) => [r.dedupe_key as string, r.id as string]));
}

export async function markSentMany(ids: string[], simulated: boolean): Promise<void> {
  if (ids.length === 0) return;
  await sql()`
    update outbox set sent_at = now(), simulated = ${simulated}, error = null
     where id = any(${ids}::uuid[])
  `;
}

export async function markFailedMany(pairs: { id: string; error: string }[]): Promise<void> {
  if (pairs.length === 0) return;
  await sql()`
    update outbox set error = e.msg
      from unnest(${pairs.map((p) => p.id)}::uuid[], ${pairs.map((p) => p.error)}::text[])
        as e(id, msg)
     where outbox.id = e.id
  `;
}

/** One statement for every guest whose state changed on this tick. */
export async function saveStates(eventUuid: string, states: GuestState[]): Promise<void> {
  if (states.length === 0) return;

  // jsonb rather than parallel arrays, because `dietary` is itself an array
  // and unnest would flatten it into the neighbouring rows.
  const payload = JSON.stringify(
    states.map((s) => ({
      guest_id: s.guestId,
      attending: s.attending,
      plus_ones: s.plusOnes,
      dietary: s.dietary,
      opted_out: s.optedOut,
      replied_at: s.repliedAt,
      reminders_sent: s.remindersSent,
      clarifications_sent: s.clarificationsSent,
      pending_clarification: s.pendingClarification,
      last_contacted_at: s.lastContactedAt,
    })),
  );

  await sql()`
    update guest_state gs set
      attending = s.attending,
      plus_ones = s.plus_ones,
      dietary = s.dietary,
      opted_out = s.opted_out,
      replied_at = s.replied_at,
      reminders_sent = s.reminders_sent,
      clarifications_sent = s.clarifications_sent,
      pending_clarification = s.pending_clarification,
      last_contacted_at = s.last_contacted_at,
      version = gs.version + 1
    from jsonb_to_recordset(${payload}::jsonb) as s(
      guest_id text, attending boolean, plus_ones int, dietary jsonb,
      opted_out boolean, replied_at timestamptz, reminders_sent int,
      clarifications_sent int, pending_clarification boolean,
      last_contacted_at timestamptz)
    where gs.event_id = ${eventUuid} and gs.guest_id = s.guest_id
  `;
}

export async function markSent(id: string, simulated: boolean): Promise<void> {
  await sql()`
    update outbox set sent_at = now(), simulated = ${simulated}, error = null where id = ${id}
  `;
}

export async function markFailed(id: string, error: string): Promise<void> {
  await sql()`update outbox set error = ${error} where id = ${id}`;
}

export async function listOutbox(eventUuid: string, limit = 200): Promise<OutboxRow[]> {
  const rows = (await sql()`
    select * from outbox where event_id = ${eventUuid}
     order by created_at desc limit ${limit}
  `) as Record<string, any>[];
  return rows.map((r) => ({
    id: r.id,
    guestId: r.guest_id,
    kind: r.kind,
    to: r.to,
    subject: r.subject,
    body: r.body,
    dedupeKey: r.dedupe_key,
    createdAt: iso(r.created_at)!,
    sentAt: iso(r.sent_at),
    simulated: r.simulated,
    error: r.error,
  }));
}

/* ------------------------------------------------------------------ */
/* Inbox and audit                                                     */
/* ------------------------------------------------------------------ */

export async function recordReply(
  eventUuid: string,
  guestId: string | null,
  rawText: string,
  verdict: ParsedReply | null,
): Promise<void> {
  await sql()`
    insert into inbox (event_id, guest_id, raw_text, verdict, source)
    values (${eventUuid}, ${guestId}, ${rawText},
            ${verdict ? JSON.stringify(verdict) : null}, ${verdict?.source ?? null})
  `;
}

export interface UnresolvedReply {
  rawText: string;
  receivedAt: string;
}

/**
 * Replies we could not attribute to a guest with certainty.
 *
 * They are never attached to the likeliest-looking guest: a wrong
 * attribution moves the headcount silently, which is the exact failure the
 * agency is paying to avoid. They wait here for a human instead.
 */
export async function listUnresolved(eventUuid: string, limit = 50): Promise<UnresolvedReply[]> {
  const rows = (await sql()`
    select raw_text, received_at from inbox
     where event_id = ${eventUuid} and guest_id is null
     order by received_at desc limit ${limit}
  `) as Record<string, any>[];
  return rows.map((r) => ({ rawText: r.raw_text, receivedAt: iso(r.received_at)! }));
}

export async function audit(
  eventUuid: string,
  kind: string,
  detail: Record<string, unknown> = {},
): Promise<void> {
  await sql()`
    insert into audit (event_id, kind, detail)
    values (${eventUuid}, ${kind}, ${JSON.stringify(detail)})
  `;
}

export interface AuditRow {
  at: string;
  kind: string;
  detail: Record<string, unknown>;
}

export async function listAudit(eventUuid: string, limit = 200): Promise<AuditRow[]> {
  const rows = (await sql()`
    select at, kind, detail from audit where event_id = ${eventUuid}
     order by at desc limit ${limit}
  `) as Record<string, any>[];
  return rows.map((r) => ({ at: iso(r.at)!, kind: r.kind, detail: r.detail ?? {} }));
}
