/**
 * Reads the uploaded Excel file and refuses anything it cannot trust.
 *
 * The brief is explicit that a bad file must stop the whole run: "If the file
 * is incomplete or doesn't make sense (a missing sheet, an empty guest list, a
 * guest with no email, an event with no host email), the host should be told
 * clearly what's wrong, and nothing should go out to guests."
 *
 * So validation returns every problem it can find rather than throwing on the
 * first one: the host gets one useful email instead of a drip of them.
 */
import * as XLSX from 'xlsx';
import type { EventSpec, Guest } from './types';

export interface ParsedWorkbook {
  ok: boolean;
  problems: string[];
  event?: EventSpec;
  guests?: Guest[];
}

const GUESTS_SHEET = 'Guests';
const EVENT_SHEET = 'Event';

/** Accepts "Yes", "y", "TRUE", 1 — anything else is not a VIP. */
function truthy(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v === 1;
  return /^(y|yes|true|1)$/i.test(String(v ?? '').trim());
}

function str(v: unknown): string {
  return String(v ?? '').trim();
}

/** A positive integer, or null when the cell is missing or nonsense. */
function posInt(v: unknown): number | null {
  const n = Number(str(v));
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Deliberately permissive: we reject blanks and obvious nonsense, not unusual domains. */
export function looksLikeEmail(v: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
}

/**
 * "Guest ID", "guest-id", "GuestID" and "E-Mail" all mean the same column.
 *
 * The host edits a template by hand fifteen times a month. Rejecting a file
 * because a header gained a capital letter would be the system being
 * confidently unhelpful.
 */
const HEADER_ALIASES: Record<string, string> = {
  guestid: 'guest_id', id: 'guest_id', guest: 'guest_id',
  guest_name: 'name', full_name: 'name',
  email_address: 'email', e_mail: 'email', mail: 'email',
  is_vip: 'vip', vip_yn: 'vip',
  eventid: 'event_id',
  eventname: 'event_name',
  capacity: 'venue_capacity', venuecapacity: 'venue_capacity',
  hostemail: 'host_email', host: 'host_email',
  reminder_gap: 'reminder_gap_minutes', reminder_minutes: 'reminder_gap_minutes',
  rsvp_window: 'rsvp_window_minutes', window_minutes: 'rsvp_window_minutes',
};

export function normaliseHeader(h: string): string {
  const key = h.trim().toLowerCase().replace(/[\s\-.]+/g, '_').replace(/[^a-z0-9_]/g, '');
  return HEADER_ALIASES[key] ?? key;
}

/** Rewrites a row's keys through the alias table. */
function normaliseRow(r: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) {
    const key = normaliseHeader(k);
    if (!(key in out) || out[key] === '' || out[key] == null) out[key] = v;
  }
  return out;
}

/**
 * An email typed into Excel often becomes a hyperlink object rather than
 * text, and a formula cell arrives as { f, v }. Reading those with String()
 * yields "[object Object]" and rejects a perfectly good guest list.
 */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.text === 'string') return o.text.trim();
    if (typeof o.w === 'string') return o.w.trim();
    if (typeof o.v === 'string' || typeof o.v === 'number') return String(o.v).trim();
    if (Array.isArray(o.richText)) {
      return (o.richText as { text?: string }[]).map((t) => t.text ?? '').join('').trim();
    }
    if (typeof o.hyperlink === 'string') return o.hyperlink.replace(/^mailto:/i, '').trim();
  }
  return String(v).trim();
}

/** Strips mailto:, angle brackets and casing from an address cell. */
function cleanEmail(v: unknown): string {
  return cellText(v).replace(/^mailto:/i, '').replace(/^<|>$/g, '').trim().toLowerCase();
}

/** Yes / No, and nothing in between — "maybe" in a vip column is a mistake. */
function parseVip(v: unknown): boolean | null {
  const t = cellText(v).toLowerCase();
  if (['yes', 'y', 'true', '1', 'vip', 'x'].includes(t)) return true;
  if (['', 'no', 'n', 'false', '0', '-', 'none'].includes(t)) return false;
  return null;
}

/**
 * An .xlsx file is a zip archive and begins "PK". Checking the first bytes
 * lets us tell a host they saved an old .xls, instead of reporting that the
 * workbook is unreadable and leaving them to guess why.
 */
function fileFormatProblem(buf: ArrayBuffer | Buffer): string | null {
  const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  if (bytes.byteLength === 0) return 'The file is empty.';
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return null;
  const head = Buffer.from(bytes.slice(0, 4)).toString('hex');
  if (head.startsWith('d0cf11e0')) {
    return 'This is an old .xls file. Open it in Excel and save it again as .xlsx, then upload it.';
  }
  return 'This is not an Excel .xlsx file. Upload the guest list using the Basil & Brass template.';
}

export function parseWorkbook(buf: ArrayBuffer | Buffer): ParsedWorkbook {
  const problems: string[] = [];

  const format = fileFormatProblem(buf);
  if (format) return { ok: false, problems: [format] };

  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(buf, { type: 'buffer' });
  } catch {
    return { ok: false, problems: ['The file could not be read as an Excel workbook.'] };
  }

  const names = wb.SheetNames;
  const exact = (want: string) => names.find((n) => n.trim().toLowerCase() === want.toLowerCase());
  const loose = (re: RegExp) => names.find((n) => re.test(n.trim()));
  const guestsName = exact(GUESTS_SHEET) ?? loose(/guest|roster|invitee|attendee/i);
  const eventName = exact(EVENT_SHEET) ?? loose(/^event|detail|setting/i);

  const found = names.length ? names.map((n) => `"${n}"`).join(', ') : 'none';
  if (!guestsName) problems.push(`The workbook has no "${GUESTS_SHEET}" sheet. Sheets found: ${found}.`);
  if (!eventName) problems.push(`The workbook has no "${EVENT_SHEET}" sheet. Sheets found: ${found}.`);
  // Without both sheets there is nothing further worth checking.
  if (!guestsName || !eventName) return { ok: false, problems };

  // ---- Event sheet: exactly one row of event details ----
  const eventRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[eventName], { defval: '' });
  let event: EventSpec | undefined;

  if (eventRows.length === 0) {
    problems.push(`The "${EVENT_SHEET}" sheet has no rows.`);
  } else {
    if (eventRows.length > 1) {
      problems.push(
        `The "${EVENT_SHEET}" sheet has ${eventRows.length} rows but should have one. Upload one file per event.`,
      );
    }
    const r = normaliseRow(eventRows[0]);
    const eventId = cellText(r.event_id);
    const hostEmail = cleanEmail(r.host_email);
    const capacity = posInt(r.venue_capacity);
    const gap = posInt(r.reminder_gap_minutes);
    const window = posInt(r.rsvp_window_minutes);

    if (!eventId) problems.push('The event has no event_id.');
    if (!hostEmail) problems.push('The event has no host_email, so there is nobody to report to.');
    else if (!looksLikeEmail(hostEmail)) problems.push(`The host_email "${hostEmail}" is not a valid email address.`);
    if (capacity === null) problems.push('venue_capacity must be a whole number greater than zero.');
    if (gap === null) problems.push('reminder_gap_minutes must be a whole number greater than zero.');
    if (window === null) problems.push('rsvp_window_minutes must be a whole number greater than zero.');

    if (eventId && hostEmail && capacity !== null && gap !== null && window !== null) {
      event = {
        eventId,
        eventName: cellText(r.event_name) || eventId,
        venueCapacity: capacity,
        hostEmail,
        reminderGapMinutes: gap,
        rsvpWindowMinutes: window,
      };
    }
  }

  // ---- Guests sheet ----
  const guestRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[guestsName], { defval: '' });
  const guests: Guest[] = [];
  const seen = new Set<string>();

  if (guestRows.length === 0) {
    problems.push('The guest list is empty.');
  }

  const seenEmails = new Map<string, string>();

  guestRows.forEach((raw, i) => {
    const r = normaliseRow(raw);
    const row = i + 2; // +1 for the header, +1 for 1-based rows
    const guestId = cellText(r.guest_id);
    const email = cleanEmail(r.email);
    const name = cellText(r.name);

    if (!guestId) {
      problems.push(`Row ${row} of "${GUESTS_SHEET}" has no guest_id.`);
      return;
    }
    if (seen.has(guestId)) {
      problems.push(`Guest ${guestId} appears more than once.`);
      return;
    }
    seen.add(guestId);

    if (!email) {
      problems.push(`Guest ${guestId} has no email address.`);
      return;
    }
    if (!looksLikeEmail(email)) {
      problems.push(`Guest ${guestId} has an invalid email address: "${email}".`);
      return;
    }
    // Two guests on one address means one of them never hears from us, and
    // the other is asked twice. It is a data error, not a quirk.
    const owner = seenEmails.get(email);
    if (owner) {
      problems.push(`Guests ${owner} and ${guestId} share the email address ${email}.`);
      return;
    }
    seenEmails.set(email, guestId);

    const vip = parseVip(r.vip);
    if (vip === null) {
      problems.push(`Guest ${guestId} has a vip value of "${cellText(r.vip)}"; it must be Yes or No.`);
      return;
    }

    guests.push({ guestId, name: name || guestId, email, vip });
  });

  // Every row was rejected for its own reason; say the useful thing as well.
  if (guestRows.length > 0 && guests.length === 0 && !problems.includes('The guest list is empty.')) {
    problems.push('No guest row in the file is usable.');
  }

  if (problems.length > 0 || !event) return { ok: false, problems, event, guests };
  return { ok: true, problems: [], event, guests };
}

/** The email the host gets when the file is rejected. Nothing goes to guests. */
export function validationEmailBody(problems: string[], fileName?: string): string {
  return [
    `We could not start the RSVP run${fileName ? ` for ${fileName}` : ''} because the file has problems:`,
    '',
    ...problems.map((p) => `  - ${p}`),
    '',
    'No emails have been sent to any guest. Correct the file and upload it again.',
  ].join('\n');
}
