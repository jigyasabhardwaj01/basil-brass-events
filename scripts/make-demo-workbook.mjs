/**
 * Writes fixtures/EV-01.xlsx — a small event whose capacity is deliberately
 * tight, so a demo run exercises seating, the waitlist and a silent VIP.
 *
 *   node scripts/make-demo-workbook.mjs [EVENT_ID] [OUT_PATH]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import * as XLSX from 'xlsx';

const eventId = process.argv[2] ?? 'EV-01';
const out = process.argv[3] ?? 'fixtures/EV-01.xlsx';

const guests = [
  ['G001', 'Ada Mehta', 'ada@example.com', 'yes'],
  ['G002', 'Bruno Sen', 'bruno@example.com', 'no'],
  ['G003', 'Chitra Rao', 'chitra@example.com', 'no'],
  ['G004', 'Dev Kapoor', 'dev@example.com', 'yes'],
  ['G005', 'Elif Nair', 'elif@example.com', 'no'],
  ['G006', 'Farhan Das', 'farhan@example.com', 'no'],
  ['G007', 'Gita Bose', 'gita@example.com', 'yes'],
  ['G008', 'Hari Iyer', 'hari@example.com', 'no'],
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
    [eventId, 'Basil & Brass Autumn Dinner', 6, 'host@example.com', 30, 90],
  ]),
  'Event',
);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
console.log(`wrote ${out} (${guests.length} guests, capacity 6)`);
