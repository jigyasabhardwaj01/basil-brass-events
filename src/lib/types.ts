/**
 * Domain types for the Basil & Brass headcount system.
 *
 * The statuses are exactly the four the brief prints in the final headcount
 * email, and nothing else is ever reported to the host:
 *
 *   G001 | ATTENDING | 2
 *   G002 | DECLINED | 0
 *   G003 | WAITLISTED | 0
 *   G004 | NO_REPLY | 0
 */
export type GuestStatus = 'ATTENDING' | 'DECLINED' | 'WAITLISTED' | 'NO_REPLY';

/**
 * A dietary need and how many people in the party have it.
 *
 * The caterer cooks per person, not per reply. "Yes, bringing my wife, we're
 * both vegetarian" is two vegetarian meals, and counting it as one is exactly
 * the sort of quiet error the agency is paying to remove.
 */
export interface DietaryItem {
  requirement: string;
  count: number;
}

export interface EventSpec {
  eventId: string; // "EV-01"
  eventName: string;
  venueCapacity: number;
  hostEmail: string;
  reminderGapMinutes: number;
  rsvpWindowMinutes: number;
}

export interface Guest {
  guestId: string; // "G001"
  name: string;
  email: string;
  vip: boolean;
}

/** What a guest has told us so far. Starts empty for everyone. */
export interface GuestState {
  guestId: string;
  /** Null until they say yes or no. Unclear replies leave it null. */
  attending: boolean | null;
  plusOnes: number;
  dietary: DietaryItem[];
  /** They asked to be left alone. Overrides everything; never email again. */
  optedOut: boolean;
  repliedAt: string | null; // ISO; first substantive reply, used for seat order
  remindersSent: number;
  clarificationsSent: number;
  /** Their last reply could not be understood. */
  pendingClarification: boolean;
  lastContactedAt: string | null;
}

export function newGuestState(guestId: string): GuestState {
  return {
    guestId,
    attending: null,
    plusOnes: 0,
    dietary: [],
    optedOut: false,
    repliedAt: null,
    remindersSent: 0,
    clarificationsSent: 0,
    pendingClarification: false,
    lastContactedAt: null,
  };
}

export type EmailKind =
  | 'invite'
  | 'reminder'
  | 'clarify'
  | 'waitlist'
  | 'escalation'
  | 'final_headcount'
  | 'validation_error';

export interface OutboundEmail {
  kind: EmailKind;
  to: string;
  /** Always already prefixed with "[EV-01] " by buildSubject. */
  subject: string;
  body: string;
  guestId?: string;
  /**
   * Set by the delivery layer, never by the engine: the signed token that
   * lets an inbound reply be attributed to this guest with certainty.
   */
  replyToken?: string;
}

/** The parsed meaning of one free-text reply. */
export interface ParsedReply {
  attending: boolean | null;
  plusOnes: number;
  dietary: DietaryItem[];
  optOut: boolean;
  /** True when we could not tell whether they are coming. */
  unclear: boolean;
  source: 'rules' | 'llm';
  note?: string;
}

/** Every email subject starts with the event ID so host and guests can thread. */
export function buildSubject(eventId: string, rest: string): string {
  return `[${eventId}] ${rest}`;
}
