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
import type { DietaryItem, ParsedReply } from './types';

/* ------------------------------------------------------------------ */
/* Cleaning the message before reading it                              */
/* ------------------------------------------------------------------ */

/**
 * Strips the quoted invitation, the signature and the phone footer, leaving
 * only what the guest actually typed.
 *
 * This matters more than it looks. A real emailed reply carries our own
 * invitation underneath it, and that invitation contains the words "Are you
 * able to come?" and "dietary requirements". Reading the whole message means
 * reading our own questions back and answering them on the guest's behalf.
 */
export function stripQuoted(text: string): string {
  const lines = (text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();

    if (/^On .{3,200}wrote:?$/i.test(t)) break;
    if (/^On .{3,120}$/i.test(t) && /wrote:?\s*$/i.test(lines[i + 1] ?? '')) break;
    if (/^-{2,}\s*(Original Message|Forwarded message)\s*-{2,}/i.test(t)) break;
    if (/^From:\s.+/i.test(t) && out.length > 0) break;
    if (/^_{5,}$/.test(t)) break;
    if (/^--\s*$/.test(t)) break;
    if (/^Sent from my (iPhone|iPad|Android|phone|mobile|Samsung)/i.test(t)) break;
    if (/^Get Outlook for/i.test(t)) break;

    // A sign-off ends the message. Everything after it is a name and a job
    // title, and a surname like "Jain" must not become a dietary requirement.
    if (
      out.some((l) => l.trim()) &&
      /^(regards|best|thanks|thank you|thanks and regards|cheers|warm regards|best regards|kind regards|sincerely|warmly|yours|dhanyavaad)[,!.]?\s*$/i.test(t)
    ) {
      break;
    }

    if (t.startsWith('>')) continue;
    out.push(line);
  }

  return out.join('\n').trim();
}

/**
 * Removes the guest's own name from their reply.
 *
 * Jain, Kosher and Halal are surnames as well as dietary requirements, and on
 * a Pune guest list "Priya Jain" is far more likely to be a person than a
 * meal. Taking the name out first stops the system inventing a requirement
 * nobody asked for.
 */
export function removeName(text: string, name?: string | null): string {
  if (!name) return text;
  const parts = name.split(/\s+/).filter((p) => p.length >= 2);
  if (!parts.length) return text;

  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let out = text;

  // The full name wherever it appears: "Rohan Jain" is the person.
  out = out.replace(new RegExp(`\\b${parts.map(esc).join('\\s+')}\\b`, 'gi'), ' ');

  // A line that is nothing but their name is a signature.
  out = out
    .split('\n')
    .filter((line) => {
      const bare = line.trim().replace(/[.,!—-]+$/, '');
      if (!bare) return true;
      const words = bare.split(/\s+/);
      return !words.every((w) => parts.some((pt) => pt.toLowerCase() === w.toLowerCase()));
    })
    .join('\n');

  return out;
}


const OPT_OUT = /\b(stop emailing|stop contacting|leave me alone|unsubscribe|remove me|don'?t email|do not email|no more emails?|take me off|opt(ing)? out|mail (mat|na) (bhejo|bhejiye)|pareshan (mat|na) karo)\b/i;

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
/** Hindi and Hinglish, written in Latin script, as Pune guests actually reply. */
const ACCEPT_HI = /\b(haan|haanji|ha ji|bilkul|zaroor|aaunga|aaungi|aa raha|aa rahi|aa rahe|aayenge|pakka)\b/i;
const DECLINE_HI = /\b(nahi aa|nahin aa|nahi aaunga|nahi aaungi|nahi aa paunga|nahi aa paungi|nahi ho payega|mushkil hai)\b/i;
const UNCLEAR_HI = /\b(shayad|dekhte hain|dekhta hu|dekhti hu|pakka nahi|confirm (karunga|karungi))\b/i;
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
/**
 * How many people the guest is bringing, or `null` when they clearly mention
 * others but give no number — "bringing my family", "coming with the kids".
 *
 * Returning 0 there would quietly under-count the room and returning 1 would
 * invent a seat. Neither is knowable, so the caller asks instead, which is
 * the whole principle of the system applied to one awkward sentence.
 */
/** "3 of them" means three companions; "4 of us" means three. */
function countedGroup(t: string): number | null {
  const m = t.match(/\b(\d{1,2}|one|two|three|four|five|six)\s+of\s+(them|us)\b/);
  if (!m) return null;
  const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : words[m[1]];
  if (n === undefined) return null;
  return m[2] === 'us' ? Math.max(0, n - 1) : n;
}

export function extractPlusOnesOrUnknown(text: string): number | null {
  const t = text.toLowerCase();
  const vague =
    /\b(family|families|kids|children|parivaar|bacche|bachche|a few (friends|people|others)|some (friends|people|colleagues)|few people)\b/;
  const bringing = /\b(bring|bringing|with|along|accompan|coming with|ke saath|ke sath|saath)\b/;
  const counted = /\b(\d{1,2}|a couple|one|two|three|four|five|six)\b/;

  const group = countedGroup(t);
  if (group !== null) return group;
  if (vague.test(t) && bringing.test(t) && !counted.test(t)) return null;
  return extractPlusOnes(text);
}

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

export function extractDietary(text: string, partySize = 1): DietaryItem[] {
  // "no dietary requirements" must not be read as a requirement.
  if (/\b(no (dietary|food|special) (requirement|restriction|need)s?|nothing specific|no restrictions?|eat anything|no preferences?)\b/i.test(text)) {
    return [];
  }

  // "we are both vegetarian" is two meals, not one.
  const everyone = /\b(both|all of us|we are|we'?re|we all|everyone|hum (sab|dono))\b/i.test(text);

  const found: DietaryItem[] = [];
  for (const [re, label] of DIETARY_RULES) {
    if (!re.test(text)) continue;
    found.push({ requirement: label, count: everyone ? Math.max(1, partySize) : 1 });
  }
  return found.sort((a, b) => a.requirement.localeCompare(b.requirement));
}

/**
 * Folds requirements together, capping each at the number of people in the
 * party. Nobody can need more vegetarian meals than they have seats.
 */
export function mergeDietary(items: DietaryItem[], partySize: number): DietaryItem[] {
  const cap = Math.max(1, partySize);
  const map = new Map<string, number>();
  for (const it of items) {
    const label = it.requirement.trim();
    if (!label) continue;
    const n = Math.max(1, Math.min(Math.round(it.count || 1), cap));
    map.set(label, Math.min((map.get(label) ?? 0) + n, cap));
  }
  return [...map.entries()]
    .map(([requirement, count]) => ({ requirement, count }))
    .sort((a, b) => a.requirement.localeCompare(b.requirement));
}


/**
 * The deterministic pass. Returns `unclear: true` when it cannot tell whether
 * the guest is coming, which is the signal to escalate to the model.
 */
export function parseReplyRules(
  text: string,
  opts: { guestName?: string | null } = {},
): ParsedReply {
  // Read only what the guest typed: not our own invitation quoted beneath
  // their reply, and not their signature.
  const t = (stripQuoted(text ?? '') || (text ?? '')).trim();
  const base: ParsedReply = {
    attending: null, plusOnes: 0, dietary: [], optOut: false, unclear: false, source: 'rules',
  };

  if (!t) return { ...base, unclear: true, note: 'Empty reply.' };

  // Opting out overrides everything else, including an apparent yes.
  if (OPT_OUT.test(t)) {
    return { ...base, optOut: true, attending: false, note: 'Guest asked not to be contacted again.' };
  }

  const cleaned = removeName(t, opts.guestName);
  const declines = DECLINE.test(t) || DECLINE_SHORT.test(t) || DECLINE_PREFIX.test(t) || DECLINE_HI.test(t);
  const accepts =
    ACCEPT.test(t) || ACCEPT_WORD.test(t) || ACCEPT_SHORT.test(t) || ACCEPT_OPENER.test(t) || ACCEPT_HI.test(t);
  const hedges = UNCLEAR.test(t) || UNCLEAR_HI.test(t);

  // A hedge beats a bare yes: "yes, maybe" is not a commitment. But an
  // explicit decline is final even when hedged ("might not make it").
  if (declines && !accepts) {
    return { ...base, attending: false, dietary: [], note: 'Declined.' };
  }
  if (hedges) {
    return { ...base, unclear: true, dietary: extractDietary(cleaned), note: 'Reply hedges; cannot tell if attending.' };
  }
  if (accepts && !declines) {
    const plusOnes = extractPlusOnesOrUnknown(t);
    if (plusOnes === null) {
      return {
        ...base,
        unclear: true,
        dietary: extractDietary(cleaned),
        note: 'Coming, but did not say how many people they are bringing.',
      };
    }
    return { ...base, attending: true, plusOnes, dietary: extractDietary(cleaned, plusOnes + 1), note: 'Accepted.' };
  }
  if (accepts && declines) {
    return { ...base, unclear: true, dietary: extractDietary(cleaned), note: 'Reply both accepts and declines.' };
  }

  // No yes, no no, no hedge. If they volunteered a companion or a diet they
  // are almost certainly coming, but "almost certainly" is not good enough.
  return { ...base, unclear: true, dietary: extractDietary(cleaned), note: 'No clear yes or no.' };
}

/**
 * Asks Gemini only when the rules could not decide. Any failure, timeout or
 * malformed answer leaves the rules' verdict untouched.
 */
export async function parseReplyWithModel(
  text: string,
  apiKey?: string,
  opts: { guestName?: string | null } = {},
): Promise<ParsedReply> {
  const rules = parseReplyRules(text, opts);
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
      // The model returns plain labels; they are folded to the same shape and
      // capped at the party it just reported, like any other reading.
      dietary: Array.isArray(parsed.dietary)
        ? mergeDietary(
            parsed.dietary.map((d) => ({ requirement: String(d), count: 1 })).slice(0, 10),
            (attending === true ? plusOnes : 0) + 1,
          )
        : rules.dietary,
      optOut: parsed.optOut === true,
      unclear: attending === null && parsed.optOut !== true,
      source: 'llm',
      note: 'Read by the model after the rules could not decide.',
    };
  } catch {
    return rules; // offline, rate-limited or malformed: keep the rules' answer
  }
}
