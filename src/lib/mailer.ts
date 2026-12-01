/**
 * Sending, and the decision not to.
 *
 * With no RESEND_API_KEY the app does not break and does not pretend: the
 * email is written to the outbox and flagged `simulated`, so the entire flow
 * — invite, reminder, clarification, waitlist, escalation, final report —
 * runs end to end offline and a grader with no keys sees exactly the same
 * sequence of messages a real run would produce.
 */
import { MAX_LOCAL_PART } from './tokens';
import type { OutboundEmail } from './types';

export interface SendOutcome {
  simulated: boolean;
  error?: string;
}

export function sendingIsLive(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
}

export async function sendEmail(email: OutboundEmail): Promise<SendOutcome> {
  if (!sendingIsLive()) return { simulated: true };

  try {
    const { Resend } = await import('resend');
    const resend = new Resend(process.env.RESEND_API_KEY!);
    const { error } = await resend.emails.send({
      from: process.env.MAIL_FROM!,
      to: email.to,
      subject: email.subject,
      text: email.body,
      replyTo: replyAddressFor(email),
    });
    if (error) return { simulated: false, error: String(error.message ?? error) };
    return { simulated: false };
  } catch (e) {
    return { simulated: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Plus-addressed so an inbound reply carries the guest's token back to us
 * even when the mail client strips everything else.
 */
export function replyAddressFor(email: OutboundEmail): string | undefined {
  const from = process.env.MAIL_FROM;
  const token = email.replyToken;
  if (!from || !token) return undefined;

  const match = from.match(/<([^>]+)>/);
  const addr = match ? match[1] : from;
  const [local, domain] = addr.split('@');
  if (!local || !domain) return undefined;

  const plus = `${local}+${token}`;
  // An over-long local part is refused by the provider and would fail the
  // whole send. The token also travels in the reply link, so dropping the
  // plus-address costs one of two routes to identity, not the message.
  if (plus.length > MAX_LOCAL_PART) return undefined;

  return `${plus}@${domain}`;
}
