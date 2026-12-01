/**
 * POST /api/events — upload a workbook.
 *
 * A bad file stops here. Every problem is returned at once, the host is told
 * in one email, and not a single guest is contacted. That is the brief's
 * bad-input rule, enforced at the only door into the system.
 */
import { NextResponse } from 'next/server';
import { parseWorkbook, validationEmailBody } from '@/lib/workbook';
import { hasDatabase } from '@/lib/db';
import * as repo from '@/lib/repo';
import { sendEmail } from '@/lib/mailer';
import { buildSubject } from '@/lib/types';
import { deliverabilityWarnings } from '@/lib/deliverability';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/events — what is in the system, newest first. */
export async function GET() {
  if (!hasDatabase()) {
    return NextResponse.json({ error: 'DATABASE_URL is not configured' }, { status: 503 });
  }
  const events = await repo.listEvents();
  return NextResponse.json({
    events: events.map((e) => ({
      uuid: e.id,
      eventId: e.spec.eventId,
      name: e.spec.eventName,
      status: e.status,
      capacity: e.spec.venueCapacity,
      closesAt: e.closesAt,
    })),
  });
}

export async function POST(req: Request) {
  if (!hasDatabase()) {
    return NextResponse.json({ error: 'DATABASE_URL is not configured' }, { status: 503 });
  }

  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json(
      { problems: ['No file was uploaded. Attach the event workbook as "file".'] },
      { status: 422 },
    );
  }

  const parsed = parseWorkbook(Buffer.from(await file.arrayBuffer()));

  /**
   * An optional override for the workbook's own event_id.
   *
   * One template is uploaded over and over while rehearsing, and the id
   * inside it never changes, so the second attempt always collided. The
   * override is validated to the same shape as a real id and changes
   * nothing else about the file.
   */
  const override = String(form?.get('eventId') ?? '').trim();
  if (override && parsed.event) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_\-.]{0,39}$/.test(override)) {
      return NextResponse.json(
        { problems: [`The event id "${override}" is not usable. Use letters, numbers and dashes.`] },
        { status: 422 },
      );
    }
    parsed.event = { ...parsed.event, eventId: override };
  }

  if (!parsed.ok || !parsed.event || !parsed.guests) {
    // The host hears about it; the guest list does not.
    const hostEmail = parsed.event?.hostEmail;
    if (hostEmail) {
      await sendEmail({
        kind: 'validation_error',
        to: hostEmail,
        subject: buildSubject(parsed.event!.eventId, 'We could not start this event'),
        body: validationEmailBody(parsed.problems, file.name),
      });
    }
    return NextResponse.json({ problems: parsed.problems }, { status: 422 });
  }

  const existing = await repo.getEvent(parsed.event.eventId);
  if (existing) {
    return NextResponse.json(
      {
        problems: [
          `An event with id ${parsed.event.eventId} already exists. Rename it or use the existing one.`,
        ],
        eventUuid: existing.id,
      },
      { status: 409 },
    );
  }

  const ev = await repo.createEvent(parsed.event, parsed.guests);
  await repo.audit(ev.id, 'event_created', {
    guests: parsed.guests.length,
    capacity: parsed.event.venueCapacity,
    file: file.name,
  });

  // Not validation failures, but things the host should know before they
  // start, while a bad row is still cheap to fix.
  const warnings: string[] = [];
  if (parsed.guests.length > parsed.event.venueCapacity) {
    warnings.push(
      `${parsed.guests.length} guests for ${parsed.event.venueCapacity} seats, ` +
        `at least ${parsed.guests.length - parsed.event.venueCapacity} will be waitlisted.`,
    );
  }
  if (parsed.event.reminderGapMinutes >= parsed.event.rsvpWindowMinutes) {
    warnings.push(
      `The reminder gap (${parsed.event.reminderGapMinutes} min) is not shorter than the window ` +
        `(${parsed.event.rsvpWindowMinutes} min), so no reminder will go out.`,
    );
  }
  if (parsed.guests.some((g) => g.email.toLowerCase() === parsed.event!.hostEmail.toLowerCase())) {
    warnings.push("The host's address is also on the guest list, so they will receive guest emails too.");
  }
  // A DNS check, not a send: nothing leaves the system here.
  try {
    warnings.push(...(await deliverabilityWarnings(parsed.guests)));
  } catch {
    // Deliverability is advice. If the lookup fails, the run still goes ahead.
  }

  return NextResponse.json(
    {
      eventUuid: ev.id,
      eventId: ev.spec.eventId,
      eventName: ev.spec.eventName,
      guests: parsed.guests.length,
      capacity: ev.spec.venueCapacity,
      reminderGapMinutes: ev.spec.reminderGapMinutes,
      rsvpWindowMinutes: ev.spec.rsvpWindowMinutes,
      warnings,
    },
    { status: 201 },
  );
}
