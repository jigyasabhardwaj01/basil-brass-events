/**
 * Writes a demo workbook: a small event whose capacity is deliberately tight,
 * so a run exercises seating, the waitlist and a silent VIP.
 *
 *   node scripts/make-demo-workbook.mjs [EVENT_ID] [OUT_PATH]
 *
 * By default every address is on example.com, which is reserved and cannot
 * receive mail — safe for a simulated run.
 *
 * For a genuinely live run, override the addresses from the environment. No
 * real address is committed to this repository:
 *
 *   HOST_EMAIL=you@yours.com \
 *   GUEST_EMAIL=delivered@resend.dev \
 *   BOUNCE_EMAIL=bounced@resend.dev \
 *   node scripts/make-demo-workbook.mjs EV-LIVE fixtures/live-demo.xlsx
 *
 * delivered@resend.dev and bounced@resend.dev are Resend's own test
 * addresses: the first always succeeds, the second always hard-bounces, and
 * neither belongs to a person. That makes a live demo real without putting
 * mail in anyone's inbox except the host's.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import * as XLSX from 'xlsx';

const eventId = process.argv[2] ?? 'EV-01';
const out = process.argv[3] ?? 'fixtures/EV-01.xlsx';

const HOST = process.env.HOST_EMAIL ?? 'host@example.com';
const live = Boolean(process.env.GUEST_EMAIL);
const g = (local) => process.env.GUEST_EMAIL ?? `${local}@example.com`;
const bounce = () => process.env.BOUNCE_EMAIL ?? process.env.GUEST_EMAIL ?? 'gita@example.com';

// G001 is the host's own address in a live run, so you can watch an invite
// arrive and reply to it for real. G007 is the address that bounces, and is
// also a VIP — so one run shows both a failed send and an escalation.
const guests = [
  ['G001', 'Ada Mehta', process.env.HOST_EMAIL ?? 'ada@example.com', 'yes'],
  ['G002', 'Bruno Sen', g('bruno'), 'no'],
  ['G003', 'Chitra Rao', g('chitra'), 'no'],
  ['G004', 'Dev Kapoor', g('dev'), 'yes'],
  ['G005', 'Elif Nair', g('elif'), 'no'],
  ['G006', 'Farhan Das', g('farhan'), 'no'],
  ['G007', 'Gita Bose', bounce(), 'yes'],
  ['G008', 'Hari Iyer', g('hari'), 'no'],
];

const wb = XLSX.utils.book_new();

XLSX.utils.book_append_sheet(
  wb,
  XLSX.utils.aoa_to_sheet([['guest_id', 'name', 'email', 'vip'], ...guests]),
  'Guests',
);

XLSX.utils.book_append_sheet(
  wb,
  XLSX.utils.aoa_to_sheet([
    ['event_id', 'event_name', 'venue_capacity', 'host_email', 'reminder_gap_minutes', 'rsvp_window_minutes'],
    [eventId, 'Basil & Brass Autumn Dinner', 6, HOST, 30, 90],
  ]),
  'Event',
);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
console.log(`wrote ${out} (${guests.length} guests, capacity 6, ${live ? 'live addresses' : 'example.com — safe'})`);
