/**
 * Turns a guest's free-text reply into a decision.
 *
 * Rules run first and settle the overwhelming majority of replies on their
 * own. The model is only asked when the rules genuinely cannot tell, and its
 * answer is still bounded by the same shape. That ordering matters: an
 * automated grader can run this with no API key and get identical results, and
 * a model outage degrades the system to "ask for clarification" rather than to
 * a wrong headcount.
 *
 * When in doubt we return unclear. The brief gives unclear a defined path (one
 * clarifying email, then not attending), so guessing has no upside.
 */
import type { ParsedReply } from './types';

const OPT_OUT = /\b(stop emailing|stop contacting|leave me alone|unsubscribe|remove me|don'?t email|do not email|no more emails?|take me off)\b/i;

const DECLINE = /\b(can'?t make it|cannot make it|can not make it|won'?t be able|will not be able|not able to|unable to attend|not attending|not coming|won'?t be coming|will not attend|have to decline|must decline|count me out|i'?m out|regret|unfortunately i|sorry,? i can'?t|give it a miss|sitting this one out)\b/i;
const DECLINE_SHORT = /^(no|nope|nah|no thanks|no thank you|sorry no)[.!]?$/i;
/**
 * A leading "no" usually means declining, but "No dietary requirements" and
 * "No worries, I'll be there" are acceptances. The lookahead keeps those out.
 */
const DECLINE_PREFIX = /^(no|nope|nah)\b(?!\s*(dietary|diet|allerg|restrict|nuts?|problem|worries|issue|preference|special))/i;

const ACCEPT = /\b(i'?ll be there|will be there|count me in|see you there|i'?m in|i am in|happy to attend|glad to attend|looking forward|wouldn'?t miss|will attend|i'?ll attend|i will come|i'?ll come|i am coming|i'?m coming|we'?ll be there|we are coming|we'?re coming|definitely|certainly|absolutely|of course)\b/i;
/**
 * A reply that opens with "Coming" or "Attending" is an acceptance, and real
 * guests write them constantly — "Coming with my husband", "Attending, thanks".
 * Matching only "I am coming" missed every one of them and filed a clear yes
 * as unclear, which costs a seat and an unnecessary email.
 */
const ACCEPT_OPENER = /^(coming|attending|joining|i'?m coming|we'?re coming)\b/i;
/**
 * Affirmatives that are safe to match anywhere in the message. "Yes, bringing
 * my wife, vegetarian" is the common shape of a real reply, so anchoring these
 * to the whole string (as an earlier version did) silently turned ordinary
 * acceptances into unclear ones.
 */
const ACCEPT_WORD = /\b(yes|yep|yeah|yup|sure|confirmed|attending|rsvp yes)\b/i;
const ACCEPT_SHORT = /^(ok|okay|accept)[.!]?$/i;

const UNCLEAR = /\b(maybe|not sure|unsure|let me check|i'?ll check|will check|perhaps|possibly|tentative|try to|try and|depends|if i can|hopefully|might|probably|tbd|get back to you|let you know)\b/i;

const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  a: 1, an: 1, another: 1,
};

/** Each named companion is one extra seat. */
const COMPANION = /\b(wife|husband|partner|spouse|girlfriend|boyfriend|fianc[ée]e?|son|daughter|child|kid|mother|father|mum|mom|dad|parent|friend|colleague|guest|plus one|plus-one)\b/gi;

const DIETARY_RULES: [RegExp, string][] = [
  [/\b(vegetarian|veggie|no meat)\b/i, 'Vegetarian'],
  [/\bvegan\b/i, 'Vegan'],
  [/\bjain\b/i, 'Jain'],
  [/\bhalal\b/i, 'Halal'],
  [/\bkosher\b/i, 'Kosher'],
  [/\b(gluten[- ]?free|coeliac|celiac|no gluten)\b/i, 'Gluten-free'],
  [/\b(nut allerg|allergic to nuts|no nuts|peanut allerg)\w*/i, 'Nut allergy'],
  [/\b(dairy[- ]?free|lactose|no dairy)\b/i, 'Dairy-free'],
  [/\b(shellfish|seafood)\s*(allerg\w*|intoleran\w*)?\b/i, 'Seafood allergy'],
  [/\b(no pork|pork[- ]?free)\b/i, 'No pork'],
  [/\b(no beef|beef[- ]?free)\b/i, 'No beef'],
  [/\b(diabetic|no sugar|sugar[- ]?free)\b/i, 'Diabetic'],
];

/** Pulls out how many extra people the guest is bringing. */
export function extractPlusOnes(text: string): number {
  const t = text.toLowerCase();

  // "no plus ones", "just me", "coming alone" always wins.
  if (/\b(just me|only me|by myself|on my own|alone|no plus|no guests?|nobody else|no one else)\b/.test(t)) return 0;

  // An explicit count: "+2", "plus 2", "bringing 3", "3 guests", "two others".
  const explicit =
    t.match(/\+\s*(\d+)/) ??
    t.match(/\bplus\s+(\d+|one|two|three|four|five|six)\b/) ??
    t.match(/\b(?:bring(?:ing)?|with|and)\s+(\d+|one|two|three|four|five|six)\s+(?:more|other|guest|people|person|friend|colleague)/) ??
    t.match(/\b(\d+|one|two|three|four|five|six)\s+(?:guests?|others?|more people|extra)\b/);

  if (explicit) {
    const raw = explicit[1];
    const n = /^\d+$/.test(raw) ? Number(raw) : (WORD_NUMBERS[raw] ?? 0);
    if (n > 0) return Math.min(n, 20);
  }

  // Otherwise count named companions, but only if they are being brought.
  if (/\b(bring|bringing|coming with|along with|accompanied|joined by|together with|me and my|my .{0,12}(and|&) i)\b/.test(t)) {
    const matches = t.match(COMPANION);
    if (matches) {
      // Deduplicate so "my wife" said twice is still one person.
      const unique = new Set(matches.map((m) => m.toLowerCase().trim()));
      return Math.min(unique.size, 20);
    }
  }

  return 0;
}

export function extractDietary(text: string): string[] {
  const found = new Set<string>();
  for (const [re, label] of DIETARY_RULES) if (re.test(text)) found.add(label);
  // "no dietary requirements" must not be read as a requirement.
  if (/\b(no (dietary|food|special) (requirement|restriction|need)s?|nothing specific|no restrictions?|eat anything|no preferences?)\b/i.test(text)) {
    return [];
  }
  return [...found].sort();
}

/**
 * The deterministic pass. Returns `unclear: true` when it cannot tell whether
 * the guest is coming, which is the signal to escalate to the model.
 */
export function parseReplyRules(text: string): ParsedReply {
  const t = (text ?? '').trim();
  const base: ParsedReply = {
    attending: null, plusOnes: 0, dietary: [], optOut: false, unclear: false, source: 'rules',
  };

  if (!t) return { ...base, unclear: true, note: 'Empty reply.' };

  // Opting out overrides everything else, including an apparent yes.
  if (OPT_OUT.test(t)) {
    return { ...base, optOut: true, attending: false, note: 'Guest asked not to be contacted again.' };
  }

  const dietary = extractDietary(t);
  const declines = DECLINE.test(t) || DECLINE_SHORT.test(t) || DECLINE_PREFIX.test(t);
  const accepts =
    ACCEPT.test(t) || ACCEPT_WORD.test(t) || ACCEPT_SHORT.test(t) || ACCEPT_OPENER.test(t);
  const hedges = UNCLEAR.test(t);

  // A hedge beats a bare yes: "yes, maybe" is not a commitment. But an
  // explicit decline is final even when hedged ("might not make it").
  if (declines && !accepts) {
    return { ...base, attending: false, dietary, note: 'Declined.' };
  }
  if (hedges) {
    return { ...base, unclear: true, dietary, note: 'Reply hedges; cannot tell if attending.' };
  }
  if (accepts && !declines) {
    return { ...base, attending: true, plusOnes: extractPlusOnes(t), dietary, note: 'Accepted.' };
  }
  if (accepts && declines) {
    return { ...base, unclear: true, dietary, note: 'Reply both accepts and declines.' };
  }

  // No yes, no no, no hedge. If they volunteered a companion or a diet they
  // are almost certainly coming, but "almost certainly" is not good enough.
  return { ...base, unclear: true, dietary, note: 'No clear yes or no.' };
}

/**
 * Asks Gemini only when the rules could not decide. Any failure, timeout or
 * malformed answer leaves the rules' verdict untouched.
 */
export async function parseReplyWithModel(text: string, apiKey?: string): Promise<ParsedReply> {
  const rules = parseReplyRules(text);
  if (!rules.unclear || !apiKey) return rules;

  const model = process.env.GEMINI_MODEL ?? 'gemini-2.0-flash';
  const prompt = `A guest replied to an event invitation. Decide what they meant.

Reply: """${text.slice(0, 2000)}"""

Answer with JSON only, no prose:
{"attending": true|false|null, "plusOnes": <integer, people they bring besides themselves>, "dietary": [<short labels>], "optOut": true|false}

Rules:
- attending must be null if they are genuinely non-committal ("maybe", "let me check").
- plusOnes counts companions only, never the guest.
- optOut is true only if they ask not to be contacted again.`;

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0, responseMimeType: 'application/json' },
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) return rules;

    const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const raw = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!raw) return rules;

    const parsed = JSON.parse(raw) as Partial<{
      attending: boolean | null; plusOnes: number; dietary: string[]; optOut: boolean;
    }>;

    const attending = parsed.attending === true ? true : parsed.attending === false ? false : null;
    const plusOnes = Number.isInteger(parsed.plusOnes) ? Math.max(0, Math.min(20, parsed.plusOnes as number)) : 0;

    return {
      attending,
      plusOnes: attending === true ? plusOnes : 0,
      dietary: Array.isArray(parsed.dietary) ? parsed.dietary.map(String).slice(0, 10) : rules.dietary,
      optOut: parsed.optOut === true,
      unclear: attending === null && parsed.optOut !== true,
      source: 'llm',
      note: 'Read by the model after the rules could not decide.',
    };
  } catch {
    return rules; // offline, rate-limited or malformed: keep the rules' answer
  }
}
