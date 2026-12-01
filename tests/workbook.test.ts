/**
 * The front door.
 *
 * "If the file is incomplete or doesn't make sense, the host should be told
 * clearly what's wrong, and nothing should go out to guests."
 *
 * Two things are therefore tested here above all: that a bad file is refused,
 * and that it is refused with *every* problem listed at once. A drip of
 * single-problem emails would be its own kind of failure.
 */
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { parseWorkbook, validationEmailBody, looksLikeEmail } from '../src/lib/workbook';

type Row = (string | number | boolean)[];

const GOOD_GUESTS: Row[] = [
  ['guest_id', 'name', 'email', 'vip'],
  ['G001', 'Ada Mehta', 'ada@example.com', 'yes'],
  ['G002', 'Bruno Sen', 'bruno@example.com', 'no'],
];

const GOOD_EVENT: Row[] = [
  ['event_id', 'event_name', 'venue_capacity', 'host_email', 'reminder_gap_minutes', 'rsvp_window_minutes'],
  ['EV-01', 'Autumn Dinner', 60, 'host@example.com', 30, 90],
];

function book(sheets: Record<string, Row[]>): Buffer {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

const good = () => book({ Guests: GOOD_GUESTS, Event: GOOD_EVENT });

describe('a good file', () => {
  it('is accepted, with the event and guests read back', () => {
    const r = parseWorkbook(good());
    expect(r.ok).toBe(true);
    expect(r.problems).toEqual([]);
    expect(r.event).toMatchObject({
      eventId: 'EV-01',
      eventName: 'Autumn Dinner',
      venueCapacity: 60,
      hostEmail: 'host@example.com',
      reminderGapMinutes: 30,
      rsvpWindowMinutes: 90,
    });
    expect(r.guests).toHaveLength(2);
  });

  it('reads the VIP flag however it is written', () => {
    const rows: Row[] = [
      ['guest_id', 'name', 'email', 'vip'],
      ['G001', 'A', 'a@example.com', 'yes'],
      ['G002', 'B', 'b@example.com', 'TRUE'],
      ['G003', 'C', 'c@example.com', 1],
      ['G004', 'D', 'd@example.com', 'Y'],
      ['G005', 'E', 'e@example.com', 'no'],
      ['G006', 'F', 'f@example.com', ''],
    ];
    const r = parseWorkbook(book({ Guests: rows, Event: GOOD_EVENT }));
    expect(r.ok).toBe(true);
    expect(r.guests!.filter((g) => g.vip).map((g) => g.guestId)).toEqual(['G001', 'G002', 'G003', 'G004']);
  });

  it('does not care about sheet name casing or stray spaces', () => {
    const r = parseWorkbook(book({ '  guests ': GOOD_GUESTS, EVENT: GOOD_EVENT }));
    expect(r.ok).toBe(true);
  });
});

describe('the four failures the brief names', () => {
  it('a missing sheet', () => {
    const r = parseWorkbook(book({ Event: GOOD_EVENT }));
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/Guests.*sheet/i);
  });

  it('an empty guest list', () => {
    const r = parseWorkbook(book({ Guests: [GOOD_GUESTS[0]], Event: GOOD_EVENT }));
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/guest list is empty/i);
  });

  it('a guest with no email', () => {
    const rows: Row[] = [GOOD_GUESTS[0], ['G001', 'Ada', '', 'no'], ['G002', 'Bruno', 'b@example.com', 'no']];
    const r = parseWorkbook(book({ Guests: rows, Event: GOOD_EVENT }));
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/G001 has no email/i);
  });

  it('an event with no host email', () => {
    const ev: Row[] = [GOOD_EVENT[0], ['EV-01', 'Autumn Dinner', 60, '', 30, 90]];
    const r = parseWorkbook(book({ Guests: GOOD_GUESTS, Event: ev }));
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/no host_email/i);
  });
});

describe('every problem at once, never just the first', () => {
  it('reports all of them together', () => {
    const guests: Row[] = [
      GOOD_GUESTS[0],
      ['G001', 'Ada', '', 'no'], // no email
      ['G001', 'Dup', 'dup@example.com', 'no'], // duplicate id
      ['', 'Nameless', 'x@example.com', 'no'], // no id
      ['G004', 'Bad', 'not-an-email', 'no'], // invalid email
    ];
    const ev: Row[] = [GOOD_EVENT[0], ['EV-01', 'Autumn Dinner', 0, 'nope', 0, -5]];

    const r = parseWorkbook(book({ Guests: guests, Event: ev }));
    expect(r.ok).toBe(false);

    const all = r.problems.join('\n');
    expect(all).toMatch(/host_email/i);
    expect(all).toMatch(/venue_capacity/i);
    expect(all).toMatch(/reminder_gap_minutes/i);
    expect(all).toMatch(/rsvp_window_minutes/i);
    expect(all).toMatch(/no email address/i);
    expect(all).toMatch(/appears more than once/i);
    expect(all).toMatch(/no guest_id/i);
    expect(all).toMatch(/invalid email/i);
    expect(r.problems.length).toBeGreaterThanOrEqual(8);
  });

  it('puts every problem into the host email too', () => {
    const r = parseWorkbook(book({ Guests: [GOOD_GUESTS[0]], Event: GOOD_EVENT }));
    const body = validationEmailBody(r.problems, 'EV-01.xlsx');
    for (const p of r.problems) expect(body).toContain(p);
  });
});

describe('edge cases in the numbers', () => {
  const bad: [string, unknown][] = [
    ['zero capacity', 0],
    ['negative capacity', -10],
    ['fractional capacity', 2.5],
    ['text capacity', 'sixty'],
    ['blank capacity', ''],
  ];
  for (const [label, value] of bad) {
    it(`rejects ${label}`, () => {
      const ev: Row[] = [GOOD_EVENT[0], ['EV-01', 'X', value as never, 'host@example.com', 30, 90]];
      const r = parseWorkbook(book({ Guests: GOOD_GUESTS, Event: ev }));
      expect(r.ok).toBe(false);
      expect(r.problems.join(' ')).toMatch(/venue_capacity/i);
    });
  }

  it('accepts a capacity of 1', () => {
    const ev: Row[] = [GOOD_EVENT[0], ['EV-01', 'X', 1, 'host@example.com', 30, 90]];
    expect(parseWorkbook(book({ Guests: GOOD_GUESTS, Event: ev })).ok).toBe(true);
  });

  it('accepts a guest list far larger than the venue', () => {
    const rows: Row[] = [GOOD_GUESTS[0]];
    for (let i = 1; i <= 120; i++) rows.push([`G${String(i).padStart(3, '0')}`, `Guest ${i}`, `g${i}@example.com`, 'no']);
    const ev: Row[] = [GOOD_EVENT[0], ['EV-01', 'X', 10, 'host@example.com', 30, 90]];
    const r = parseWorkbook(book({ Guests: rows, Event: ev }));
    expect(r.ok, 'over-subscription is a waitlist, not a validation error').toBe(true);
    expect(r.guests).toHaveLength(120);
  });
});

describe('files that are not really files', () => {
  it('refuses something that is not a workbook at all', () => {
    const r = parseWorkbook(Buffer.from('this is not a spreadsheet'));
    expect(r.ok).toBe(false);
    expect(r.problems.length).toBeGreaterThan(0);
  });

  it('refuses an empty Event sheet', () => {
    const r = parseWorkbook(book({ Guests: GOOD_GUESTS, Event: [GOOD_EVENT[0]] }));
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/no rows/i);
  });

  it('never returns guests alongside a refusal', () => {
    const r = parseWorkbook(book({ Event: GOOD_EVENT }));
    expect(r.ok).toBe(false);
    expect(r.guests ?? []).toHaveLength(0);
  });
});

describe('email shapes', () => {
  it('accepts ordinary and unusual-but-real addresses', () => {
    for (const e of ['a@b.co', 'first.last@sub.domain.org', 'guest+tag@example.co.uk']) {
      expect(looksLikeEmail(e), e).toBe(true);
    }
  });

  it('rejects blanks and obvious nonsense', () => {
    for (const e of ['', ' ', 'nope', 'a@b', 'a b@c.com', '@example.com', 'a@@b.com']) {
      expect(looksLikeEmail(e), e).toBe(false);
    }
  });
});

/* ================================================================== */
/* Files as hosts actually save them                                   */
/* ================================================================== */

describe('a template a human has edited', () => {
  it('accepts headers with different casing, spaces and dashes', () => {
    const guests: Row[] = [
      ['Guest ID', 'Full Name', 'E-Mail', 'VIP'],
      ['G001', 'Ada Mehta', 'ada@example.com', 'Yes'],
    ];
    const ev: Row[] = [
      ['Event ID', 'Event Name', 'Venue Capacity', 'Host Email', 'Reminder Gap Minutes', 'RSVP Window Minutes'],
      ['EV-01', 'Autumn Dinner', 60, 'host@example.com', 30, 90],
    ];
    const r = parseWorkbook(book({ Guests: guests, Event: ev }));
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.guests![0]).toMatchObject({ guestId: 'G001', name: 'Ada Mehta', vip: true });
  });

  it('finds sheets that were renamed to something sensible', () => {
    const r = parseWorkbook(book({ 'Guest List': GOOD_GUESTS, 'Event Details': GOOD_EVENT }));
    expect(r.ok).toBe(true);
  });

  it('reads an address Excel turned into a mailto link', () => {
    const r = parseWorkbook(
      book({
        Guests: [GOOD_GUESTS[0], ['G001', 'Ada', 'mailto:Ada@Example.com ', 'no']],
        Event: GOOD_EVENT,
      }),
    );
    expect(r.ok).toBe(true);
    expect(r.guests![0].email, 'cleaned and lowercased').toBe('ada@example.com');
  });
});

describe('data errors a spreadsheet hides well', () => {
  it('refuses two guests sharing one email address', () => {
    const rows: Row[] = [
      GOOD_GUESTS[0],
      ['G001', 'Ada', 'shared@example.com', 'no'],
      ['G002', 'Bruno', 'shared@example.com', 'no'],
    ];
    const r = parseWorkbook(book({ Guests: rows, Event: GOOD_EVENT }));
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/share the email address/i);
  });

  it('refuses a vip column that says something other than yes or no', () => {
    const rows: Row[] = [GOOD_GUESTS[0], ['G001', 'Ada', 'ada@example.com', 'maybe']];
    const r = parseWorkbook(book({ Guests: rows, Event: GOOD_EVENT }));
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/vip value/i);
  });

  it('refuses an Event sheet holding two events', () => {
    const ev: Row[] = [
      GOOD_EVENT[0],
      ['EV-01', 'First', 60, 'host@example.com', 30, 90],
      ['EV-02', 'Second', 60, 'host@example.com', 30, 90],
    ];
    const r = parseWorkbook(book({ Guests: GOOD_GUESTS, Event: ev }));
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/one file per event/i);
  });
});

describe('files that are not .xlsx', () => {
  it('names the old Excel format rather than saying "unreadable"', () => {
    const xls = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(64)]);
    const r = parseWorkbook(xls);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/old \.xls file/i);
  });

  it('says plainly when the upload is not a spreadsheet at all', () => {
    const r = parseWorkbook(Buffer.from('guest_id,name\nG001,Ada\n'));
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/not an Excel/i);
  });

  it('refuses an empty upload', () => {
    expect(parseWorkbook(Buffer.alloc(0)).problems[0]).toMatch(/empty/i);
  });
});
