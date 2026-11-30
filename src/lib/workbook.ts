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

export function parseWorkbook(buf: ArrayBuffer | Buffer): ParsedWorkbook {
  const problems: string[] = [];

  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(buf, { type: 'buffer' });
  } catch {
    return { ok: false, problems: ['The file could not be read as an Excel workbook.'] };
  }

  const names = wb.SheetNames;
  const guestsName = names.find((n) => n.trim().toLowerCase() === GUESTS_SHEET.toLowerCase());
  const eventName = names.find((n) => n.trim().toLowerCase() === EVENT_SHEET.toLowerCase());

  if (!guestsName) problems.push(`The workbook has no "${GUESTS_SHEET}" sheet.`);
  if (!eventName) problems.push(`The workbook has no "${EVENT_SHEET}" sheet.`);
  // Without both sheets there is nothing further worth checking.
  if (!guestsName || !eventName) return { ok: false, problems };

  // ---- Event sheet: exactly one row of event details ----
  const eventRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[eventName], { defval: '' });
  let event: EventSpec | undefined;

  if (eventRows.length === 0) {
    problems.push(`The "${EVENT_SHEET}" sheet has no rows.`);
  } else {
    const r = eventRows[0];
    const eventId = str(r.event_id);
    const hostEmail = str(r.host_email);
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
        eventName: str(r.event_name) || eventId,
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

  guestRows.forEach((r, i) => {
    const row = i + 2; // +1 for the header, +1 for 1-based rows
    const guestId = str(r.guest_id);
    const email = str(r.email);
    const name = str(r.name);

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

    guests.push({ guestId, name: name || guestId, email, vip: truthy(r.vip) });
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
