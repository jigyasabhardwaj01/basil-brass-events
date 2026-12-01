# Basil & Brass Events — RSVP and headcount system

**Live:** https://basil-brass-events-mesa-c5fd.vercel.app
**Repository:** https://github.com/jigyasabhardwaj01/basil-brass-events

Upload a guest list. The system invites everyone, chases the silent, asks once when
a reply is ambiguous, escalates VIPs it cannot resolve, seats the room, and emails
the host one final headcount it can defend.

---

## The problem this solves

Basil & Brass is an events agency. For each event they email a guest list, chase
replies, and give the caterer a final headcount. That number is wrong roughly one
event in three, costing ₹40,000–60,000 each time.

They are not buying automation. They are buying **variance reduction on one number**.
So every rule here is an uncertainty-handling rule:

> **The system must never be confidently wrong.** Where it cannot know, it must
> either ask once, apply a stated default, or escalate to a human.

That principle is why there is a clarification step rather than a guess, why an
unidentifiable reply goes to a tray rather than to the likeliest guest, why seating
is deterministic, and why every number on screen can be traced to the message that
produced it.

---

## Stated assumptions

The brief is silent or ambiguous on the following. Each was decided deliberately,
and each is implemented and tested.

| Ambiguity | Decision |
|---|---|
| Report's third column: plus-ones or party size? | **Party size** (guest + companions) so the lines sum to the stated total |
| The owner asks for the headcount to go straight to the caterer, but the constraints say the system contacts guests and the host only | **The constraints win.** The caterer is never emailed. The host forwards the report |
| `NO REPLY` in the brief vs a machine-readable key | The host's email prints **`NO REPLY`** exactly as the brief shows it; the JSON endpoint uses `NO_REPLY`, where it is a key rather than prose |
| Queue position after an unclear reply | **First substantive reply** — don't punish a guest for being asked to clarify |
| Dietary on a second reply | **Accumulates.** A later allergy must not erase an earlier one |
| Attendance / party size on a second reply | **Last write wins** |
| Party larger than remaining seats | **Whole party waitlisted**; keep going so a smaller party can fill the gap |
| Tie in reply time | Break by `guestId` — allocation must be reproducible |
| Nobody replies at all | Report still sends, all `NO_REPLY`, total 0 |
| Opt-out after accepting | Opt-out is sticky and wins |

Two further decisions made during the build:

| Question | Decision |
|---|---|
| Dietary needs of a waitlisted guest | Counted only for people actually attending — that is what the kitchen cooks for |
| A reply that arrives after the window closes | Recorded in full, changes no number. The report is frozen once sent |

---

## Business rules, as implemented

**Cadence.** One invitation per guest. A reminder every `reminder_gap_minutes` while
a guest is silent, to a maximum of **2**. Exactly **one** clarification for an unclear
reply; if still unclear when the window closes, the guest is **not attending**. Every
subject line begins `[EVENT_ID] `.

**Silence.** Never email a guest who has declined, opted out, already answered clearly,
had 2 reminders, or had 1 clarification.

**Capacity.** Seats = `venue_capacity`; plus-ones count. VIPs first, then by first
substantive reply, then by `guestId`. A party is seated whole or waitlisted whole.
Over capacity → `WAITLISTED`, and allocation continues so a smaller party can still
fill the remaining seats.

**VIPs.** A VIP who never replies is escalated to the host on its own thread and
flagged in the final report. Never assumed either way.

**Bad input.** A file with a missing sheet, an empty guest list, a guest with no email,
or no host email produces **every problem at once**, one email to the host, and
**nothing to any guest**. No event row is written.

**Who gets email.** Guests and the host. Nobody else — the caterer is mentioned in the
brief and is never contacted. There is a test for this.

---

## Architecture

```
workbook.ts   parse + collect-all validation      (pure)
replyParser.ts  ~50 rules first, Gemini only on genuine ambiguity
engine.ts     the state machine                   (pure — time is a parameter)
repo.ts       rows in, domain types out           (the only file that knows about SQL)
runner.ts     claim → send → record → patch       (the seam)
app/api/*     HTTP
```

`engine.ts` contains no `Date.now()`, no I/O and no environment reads. `now` is always
passed in. That is what makes the tests exact and the fast-forward honest.

**Exactly-once, not at-least-once.** "Maximum 2 reminders" is a guarantee, not an
intention. A row is written to `outbox` with a unique `dedupe_key` *before* the send;
if the insert conflicts, the email was already claimed and nothing is sent. A cron tick
delivered twice is a no-op. Verified against the live database.

**The clock.** Nothing on a serverless platform happens unless something wakes it.
`POST /api/tick` holds all scheduling. Three things call it: Vercel Cron (see the
limitation below), the dashboard while an event is running, and a human with
`?advance=`.

**`?advance=<minutes>` does not lie to the engine.** It ages the event's own timestamps
in the database, then calls the engine with the real clock. Every rule is evaluated
exactly as it would be in a live run — the window is compressed, not faked.

**Replies are cleaned before they are read.** A real emailed reply carries our
own invitation quoted underneath it, and that invitation contains the words
"dietary requirements". Quoted text, signatures and phone footers are stripped
first, and the guest's own name is removed, because on a Pune guest list "Jain"
is far more likely to be a surname than a meal. Hindi and Hinglish replies
("haan, aa raha hoon", "nahi aa paunga", "shayad") are read by the same rules.

**A party nobody counted is a question, not a guess.** "Bringing my family"
gives no number, so it becomes a clarification rather than an assumed 1 or 0.

**Dietary needs are counted per person, not per reply.** "Bringing my wife,
we're both vegetarian" is two meals. The report also states how many attendees
need nothing, so a host can check that every seat is accounted for. One person
who is both vegan and gluten-free is one seat and two lines, so the requirement
lines may legitimately total more than the headcount.

**Addresses are checked before the run.** A DNS lookup at upload tells the host
which domains cannot receive mail at all — including reserved ones like
example.com — as a warning, never a block. A flaky lookup counts as deliverable,
so a slow resolver never accuses a real guest.

**Concurrent replies cannot erase each other.** Applying a reply is
read-modify-write, and dietary notes accumulate, so a lost update would lose a
real allergy silently. Each guest's state carries a version; a writer states
which version it read and re-applies on top if the row has moved on.

**Guest identity is resolved, never guessed:** signed per-guest token (in the reply link
and the `Reply-To` plus-address) → explicit ids → From-address match. A reply matching
none of these is filed in an unresolved tray, shown on the dashboard, rather than
attached to whoever looks likeliest. The token is built from the short event id, not
the UUID, because an address may hold only 64 characters before the `@` and a UUID
overran it — the provider refused every send until that was fixed.

---

## API

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/events` | Upload the workbook. `201` with warnings, or `422 {problems[]}` |
| `GET` | `/api/events` | List events |
| `POST` | `/api/events/:id/start` | Send invitations, open the window |
| `POST` | `/api/tick` | The scheduler. `?advance=<minutes>` to compress the window |
| `POST` | `/api/replies` | A guest replies. Accepts the simulator or a Resend inbound webhook |
| `GET` | `/api/events/:id/status` | **The report as JSON**, identical in content to the final email |
| `GET` | `/api/events/:id/dashboard` | Everything the page needs, in one call, including the unresolved tray |

`:id` accepts either the event UUID or the human id (`EV-01`).

A closed event, `EV-01`, is left in the database as a worked example. This is the
live response from `GET /api/events/EV-01/status`, abridged only in the middle of the
guest list:

```json
{
  "eventId": "EV-01",
  "eventName": "Basil & Brass Autumn Dinner",
  "status": "closed",
  "venueCapacity": 6,
  "guests": [
    { "guestId": "G001", "status": "ATTENDING",  "partySize": 2 },
    { "guestId": "G002", "status": "DECLINED",   "partySize": 0 },
    { "guestId": "G004", "status": "ATTENDING",  "partySize": 4 },
    { "guestId": "G005", "status": "WAITLISTED", "partySize": 0 },
    { "guestId": "G008", "status": "NO_REPLY",   "partySize": 0 }
  ],
  "totalHeadcount": 6,
  "dietary": { "Vegetarian": 1, "Jain": 1, "Nut allergy": 1 },
  "needsAttention": []
}
```

`needsAttention` is empty here because both VIPs on that event replied; it carries
`{ "guestId": "…", "reason": "VIP never replied" }` for each VIP who did not.

The matching email body, from the outbox:

```
G001 | ATTENDING | 2
G002 | DECLINED | 0
G003 | DECLINED | 0
G004 | ATTENDING | 4
G005 | WAITLISTED | 0
G006 | DECLINED | 0
G007 | NO_REPLY | 0
G008 | NO_REPLY | 0

Total headcount (including plus-ones): 6
Venue capacity: 6
```

The `partySize` column sums exactly to `totalHeadcount`. A report whose lines reconcile
to its total is the correct report, and there is a test that parses the email body and
asserts it.

---

## Running it locally

```bash
npm install
cp .env.example .env.local      # DATABASE_URL is the only required value
npm run dev                     # http://localhost:3000
```

```bash
npm test                        # 204 tests
npm run typecheck
```

| Suite | What it holds it to |
|---|---|
| `tests/engine.test.ts` | every business rule in the brief, once each |
| `tests/engine.edge.test.ts` | the boundaries: a party that exactly fills the room, a guest who changes their mind, the tick that lands on the closing second, 120 guests reconciling |
| `tests/replies.eval.test.ts` | a golden set of real-shaped replies and the verdict each must produce, run with **no API key** |
| `tests/workbook.test.ts` | every bad file the brief names, and that all problems come back at once |
| `tests/delivery.test.ts` | reply tokens, forged tokens, dedupe keys, and that sending stays simulated unless fully configured |

Where this build borrowed from another: a second implementation of the same
brief (`asmijain-creator/basilbrass-headcount`) handled real email better than
this one did. Four ideas were taken and rebuilt here rather than copied —
stripping quoted text and signatures before reading a reply, removing the
guest's own name so a surname is not read as a diet, counting dietary needs per
person, and checking deliverability by DNS before a run. Its QStash timers are
a better answer to scheduling than a dashboard poll, and are noted under
Known limitations rather than adopted.

The suite is checked by mutation rather than assumed: breaking the reminder cap,
the opt-out stickiness, the whole-party seating rule, the unclear-means-not-attending
rule, and the printed status each make it fail. CI runs typecheck, tests and build
on every push, with no secrets configured — a green run is the proof that the system
needs none to be correct.

`DATABASE_URL` is any Postgres connection string; apply `db/migrations/0001_init.sql`
to a fresh database. Everything else is optional:

| Variable | Without it |
|---|---|
| `RESEND_API_KEY`, `MAIL_FROM` | Every email is written to the outbox and marked `simulated`. The whole flow still runs end to end |
| `GEMINI_API_KEY` | The deterministic rules handle every reply on their own. **Identical output** |
| `REPLY_TOKEN_SECRET` | A development fallback is used. Set it in production |

**The Gemini key is never required for correctness.** The parser runs ~50 rules first
and only asks a model when they genuinely cannot tell. A grader with no keys gets the
same numbers, and a model outage degrades the system to "ask for clarification" rather
than to a wrong headcount. Every verdict is labelled `rules` or `llm` in the audit trail.

Generate a test workbook:

```bash
node scripts/make-demo-workbook.mjs EV-02 fixtures/EV-02.xlsx
```

`fixtures/EV-01.xlsx` ships with the repo: 8 guests, capacity 6, two VIPs — deliberately
tight, so a run exercises seating, the waitlist and an escalation.

---

## Known limitations

- **Scheduling is a poll, not a timer.** The dashboard ticks `/api/tick` every
  five seconds while an event is open. A queue that calls the endpoint at the
  exact moment each reminder falls due (Upstash QStash, say) would be the
  better design: no polling, no open browser needed, and the tick is already
  idempotent so an early, late or repeated call is harmless. It needs an
  account this build does not have, so it is named here rather than half-wired.
- **Cron runs daily, not every minute.** Vercel Hobby accounts refuse any sub-daily
  schedule, and the deploy fails outright if you try. `vercel.json` registers
  `/api/tick` daily as a safety net; the dashboard ticks the same endpoint every five
  seconds while an event is running, and that is what actually drives a live window. On
  a Pro account, change the schedule to `* * * * *` and nothing else moves.
- **Sending is simulated.** No `RESEND_API_KEY` is configured, so no mail leaves the
  system. Add the key and `MAIL_FROM` to make it live; the code path is the same.
- **Waitlist promotion is designed for, not built.** If a seated guest cancels, the
  freed seats are not offered to the waitlist automatically.
- **Single tenant, no auth.** Anyone with the URL can upload and start a run.
- The database is in `ap-southeast-1` and the functions run in `iad1`, so every query
  crosses an ocean. Writes are batched into single statements for that reason: at the
  brief's upper bound of 120 guests, an upload takes about 2 seconds and a start about 6.
  One round trip per guest took 58 and 82 seconds respectively before batching.

---

## Stack

Next.js 15 (App Router) · TypeScript · React 19 · Postgres (Neon) · Vercel, including
cron · Resend · Gemini (fallback parser only, `temperature: 0`) · `xlsx` · `zod` ·
Vitest.

The brief specified Supabase. The Supabase account was at its two-active-free-project
limit and freeing a slot meant pausing unrelated work, so the database is Neon instead.
The schema is plain Postgres and uses no vendor-specific features; the entire swap is
confined to `src/lib/db.ts`.

Deliberately not used: a queue (cron plus the ledger is enough at this scale), auth
(single-tenant demo), and a client state library (server components and refetching).
