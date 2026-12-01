/**
 * The golden set: real-shaped replies and the verdict each must produce.
 *
 * Guests answer in their own words, and the whole headcount rests on reading
 * those words correctly. Every case here runs through the deterministic rules
 * with no API key, so this file is also the proof that the system does not
 * need a model to be right.
 *
 * The rule the set enforces throughout: when in doubt, `unclear`. An unclear
 * reply has a defined path — one clarifying email, then not attending — so
 * guessing has no upside and a wrong guess costs the agency money.
 */
import { describe, expect, it } from 'vitest';
import { parseReplyRules } from '../src/lib/replyParser';

interface Expectation {
  attending?: boolean | null;
  plusOnes?: number;
  dietary?: string[];
  optOut?: boolean;
  unclear?: boolean;
}

function check(text: string, want: Expectation) {
  const got = parseReplyRules(text);
  if ('attending' in want) expect(got.attending, `attending for "${text}"`).toBe(want.attending);
  if ('plusOnes' in want) expect(got.plusOnes, `plusOnes for "${text}"`).toBe(want.plusOnes);
  if ('optOut' in want) expect(got.optOut, `optOut for "${text}"`).toBe(want.optOut);
  if ('unclear' in want) expect(got.unclear, `unclear for "${text}"`).toBe(want.unclear);
  if (want.dietary)
    expect(got.dietary.map((d) => d.requirement).sort(), `dietary for "${text}"`).toEqual(
      [...want.dietary].sort(),
    );
  expect(got.source, 'must be answerable without a model').toBe('rules');
}

describe('golden replies — acceptances', () => {
  const cases: [string, Expectation][] = [
    ['Yes', { attending: true, plusOnes: 0, unclear: false }],
    ['yes please', { attending: true, plusOnes: 0 }],
    ['Yes!', { attending: true }],
    ["I'll be there", { attending: true }],
    ['Count me in', { attending: true }],
    ['Wouldn\'t miss it', { attending: true }],
    ['Happy to attend, thank you', { attending: true }],
    ['See you there', { attending: true }],
    ['Of course', { attending: true }],
    ['Yes, looking forward to it', { attending: true }],
  ];
  for (const [text, want] of cases) it(`reads "${text}"`, () => check(text, want));
});

describe('golden replies — refusals', () => {
  const cases: [string, Expectation][] = [
    ['No', { attending: false, plusOnes: 0 }],
    ['no thanks', { attending: false }],
    ["Sorry, can't make it", { attending: false }],
    ['Unfortunately I have a clash that evening', { attending: false }],
    ['I have to decline', { attending: false }],
    ['Count me out', { attending: false }],
    ['I will not be able to attend', { attending: false }],
    ['Sitting this one out', { attending: false }],
  ];
  for (const [text, want] of cases) it(`reads "${text}"`, () => check(text, want));
});

describe('golden replies — the "no" that is not a refusal', () => {
  // A leading "no" usually declines, but these are acceptances or neutral
  // statements. Reading them as refusals would quietly shrink the headcount.
  it('"No dietary requirements, see you there" is an acceptance', () =>
    check('No dietary requirements, see you there', { attending: true, dietary: [] }));

  it('"No worries, I\'ll be there" is an acceptance', () =>
    check("No worries, I'll be there", { attending: true }));

  it('"No nut allergy issues here, count me in" is an acceptance', () =>
    check('No nut allergy issues here, count me in', { attending: true }));
});

describe('golden replies — companions', () => {
  const cases: [string, Expectation][] = [
    ['Yes, bringing my wife', { attending: true, plusOnes: 1 }],
    ['Yes, +1', { attending: true, plusOnes: 1 }],
    ['Yes, plus two', { attending: true, plusOnes: 2 }],
    ['Yes, bringing 3 friends', { attending: true, plusOnes: 3 }],
    ['Coming with my husband and daughter', { attending: true, plusOnes: 2 }],
    ['Yes — just me', { attending: true, plusOnes: 0 }],
    ['I will be there alone', { attending: true, plusOnes: 0 }],
    ['Yes, no plus ones', { attending: true, plusOnes: 0 }],
  ];
  for (const [text, want] of cases) it(`reads "${text}"`, () => check(text, want));

  it('never attaches companions to a refusal', () =>
    check("Can't make it, and my wife can't either", { attending: false, plusOnes: 0 }));
});

describe('golden replies — dietary requirements', () => {
  const cases: [string, Expectation][] = [
    ['Yes, vegetarian please', { attending: true, dietary: ['Vegetarian'] }],
    ['Coming. I am vegan.', { attending: true, dietary: ['Vegan'] }],
    ['Yes — jain food if possible', { attending: true, dietary: ['Jain'] }],
    ['Yes, I have a nut allergy', { attending: true, dietary: ['Nut allergy'] }],
    ['Yes, no dietary requirements', { attending: true, dietary: [] }],
    ['Yes, I eat anything', { attending: true, dietary: [] }],
  ];
  for (const [text, want] of cases) it(`reads "${text}"`, () => check(text, want));

  it('picks up more than one requirement from a single reply', () => {
    const got = parseReplyRules('Yes, bringing my wife — she is vegetarian and I have a nut allergy');
    expect(got.attending).toBe(true);
    expect(got.plusOnes).toBe(1);
    expect(got.dietary.length).toBeGreaterThanOrEqual(2);
  });
});

describe('golden replies — unclear, which must never be guessed', () => {
  const cases = [
    'maybe',
    'Maybe, let me check',
    'possibly, depends on work',
    'Let me get back to you',
    "I'll try",
    'Not sure yet',
    'Depends',
    'Can I confirm next week?',
    '',
    '   ',
    '???',
  ];
  for (const text of cases) {
    it(`treats "${text || '(empty)'}" as unclear`, () => check(text, { unclear: true, attending: null }));
  }

  it('does not let a hedge hide behind a yes', () =>
    check('Yes, maybe, I need to check with work', { unclear: true }));
});

describe('golden replies — opt-out, which outranks everything', () => {
  const cases = [
    'Please stop emailing me',
    'unsubscribe',
    'Take me off this list',
    'Leave me alone',
    'Do not email me again',
  ];
  for (const text of cases) {
    it(`honours "${text}"`, () => check(text, { optOut: true }));
  }

  it('an opt-out wins even when the same message accepts', () =>
    check("Yes I'll come, but please stop emailing me", { optOut: true }));
});

describe('the parser is reproducible', () => {
  it('gives the same answer every time for the same text', () => {
    const text = 'Yes, bringing my wife, she is vegetarian';
    const runs = Array.from({ length: 25 }, () => JSON.stringify(parseReplyRules(text)));
    expect(new Set(runs).size, 'every run must agree').toBe(1);
  });

  it('labels every rules verdict as such, so provenance is visible', () => {
    for (const t of ['yes', 'no', 'maybe', 'stop emailing me']) {
      expect(parseReplyRules(t).source).toBe('rules');
    }
  });
});

/* ================================================================== */
/* Replies as they actually arrive by email                            */
/* ================================================================== */

describe('a reply with our own invitation quoted underneath it', () => {
  const quoted = `Yes, count me in.

On Mon, 1 Dec 2026 at 10:00, Basil & Brass Events <onboarding@resend.dev> wrote:
> Hello Ada,
>
> You are invited to the Autumn Dinner.
>
> Please reply and tell us:
>   1. Are you able to come?
>   2. Are you bringing anyone with you, and how many?
>   3. Do you have any dietary requirements?`;

  it('reads only what the guest typed', () => {
    const got = parseReplyRules(quoted);
    expect(got.attending, 'the quoted invitation must not be read as the reply').toBe(true);
    expect(got.unclear).toBe(false);
  });

  it('does not invent a dietary requirement from our own question', () => {
    expect(parseReplyRules(quoted).dietary).toEqual([]);
  });

  it('ignores a signature block after a sign-off', () => {
    const got = parseReplyRules('Yes, I will be there.\n\nRegards,\nPriya Jain\nHead of Catering');
    expect(got.attending).toBe(true);
    expect(got.dietary, '"Jain" here is a surname, not a meal').toEqual([]);
  });

  it('ignores a phone footer', () => {
    const got = parseReplyRules("Can't make it, sorry\n\nSent from my iPhone");
    expect(got.attending).toBe(false);
  });
});

describe("the guest's own name is not a dietary requirement", () => {
  it('does not read the surname Jain as Jain food', () => {
    const got = parseReplyRules('Yes, I will be there', { guestName: 'Rohan Jain' });
    expect(got.attending).toBe(true);
    expect(got.dietary).toEqual([]);
  });

  it('still records Jain food when they actually ask for it', () => {
    const got = parseReplyRules('Yes, jain food please', { guestName: 'Rohan Jain' });
    expect(got.dietary.map((d) => d.requirement)).toContain('Jain');
  });
});

describe('a party the guest did not count', () => {
  const vague = ['Yes, bringing my family', 'Coming with the kids', 'Yes, bringing a few friends'];
  for (const text of vague) {
    it(`asks rather than guesses for "${text}"`, () => {
      const got = parseReplyRules(text);
      expect(got.unclear, 'an uncountable party must be clarified, not assumed').toBe(true);
      expect(got.plusOnes).toBe(0);
    });
  }

  it('accepts it once they give a number', () => {
    const got = parseReplyRules('Yes, bringing my family, 3 of them');
    expect(got.attending).toBe(true);
    expect(got.plusOnes).toBe(3);
  });
});

describe('Hindi and Hinglish, as Pune guests reply', () => {
  const cases: [string, Expectation][] = [
    ['Haan, aa raha hoon', { attending: true }],
    ['Bilkul, zaroor aaunga', { attending: true }],
    ['Sorry, nahi aa paunga', { attending: false }],
    ['Shayad, dekhte hain', { unclear: true }],
    ['Pakka nahi, confirm karunga', { unclear: true }],
    ['Mujhe mail mat bhejo', { optOut: true }],
  ];
  for (const [text, want] of cases) it(`reads "${text}"`, () => check(text, want));
});
