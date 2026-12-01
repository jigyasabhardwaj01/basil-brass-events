# Context brief — give this to Claude Code before any build prompt

Paste this whole file first. Then give the build prompt. The prompt says *what to do*;
this file is *everything it must not have to guess.*

---

## 1. What this is

A graded university build (AI mid-term, 80% of the paper). The deliverable is a working,
deployed web app plus a public repo, a link and a demo video. It is marked by a human and by
a script that hits the app.

**Marking scheme — build to this, not to elegance:**

| Marks | Criterion | What actually earns it |
|---|---|---|
| 20 | Case tests pass | A **JSON status endpoint** the script can assert on |
| 20 | Demo video | A UI that shows the system thinking, not just a table |
| 15 | Output as expected | Exact report format, lines that sum to the total |
| 15 | Exceptions as expected | Every edge case in §4 handled, with an eval set proving it |
| 10 | Link opens | Deploy on day one, not at the end |
| 10 | GitHub | **Public** repo |
| 10 | Vercel | Hosted there, cron included |

---

## 2. The business problem

Basil & Brass is an events agency. For each event they email a guest list, chase replies,
and give the caterer a final headcount. Today that number is wrong roughly one event in
three, costing ₹40,000–60,000 each time.

**They are not buying automation. They are buying variance reduction on one number.**

The governing principle, which every design decision must serve:

> The system must never be confidently wrong. Where it cannot know, it must either
> ask once, apply a stated default, or escalate to a human.

---

## 3. Business rules (from the brief — these are requirements, not suggestions)

**Email cadence**
- One invitation per guest at the start.
- A reminder every `reminder_gap_minutes` while they are silent, **maximum 2**.
- Never email a guest who has declined, opted out, or already answered clearly.
- Every subject line begins `[EVENT_ID] `.

**Unclear replies**
- Send **exactly one** clarification email.
- If still unclear when the window closes → **not attending**.

**Capacity**
- Seats = `venue_capacity`. Plus-ones count.
- Priority: VIPs first, then in the order guests replied.
- Over capacity → `WAITLISTED`.

**VIPs**
- A VIP who never replies is **escalated to the host**, never assumed either way.

**Bad input**
- A file with a missing sheet, empty guest list, a guest with no email, or no host email:
  tell the host **every** problem at once and send **nothing** to any guest.

**Window**
- Closes after `rsvp_window_minutes`. Final report to the host within two hours of upload.

---

## 4. Ambiguities in the brief and the decisions already taken

Do not re-open these. Do state them in the README.

| Ambiguity | Decision |
|---|---|
| Report's third column: plus-ones or party size? | **Party size** (guest + companions) so the lines sum to the stated total |
| Queue position after an unclear reply | **First substantive reply** — don't punish a guest for being asked to clarify |
| Dietary on a second reply | **Accumulates.** A later allergy must not erase an earlier one |
| Attendance / party size on a second reply | **Last write wins** |
| Party larger than remaining seats | **Whole party waitlisted**; keep going so a smaller party can fill the gap |
| Tie in reply time | Break by `guestId` — allocation must be reproducible |
| Nobody replies at all | Report still sends, all `NO_REPLY`, total 0 |
| Opt-out after accepting | Opt-out is sticky and wins |

---

## 5. What already exists and is passing

`/Users/jigyasabhardwaj/Documents/basil-brass-events`

| File | State |
|---|---|
| `src/lib/types.ts` | Domain types, `buildSubject()` |
| `src/lib/workbook.ts` | SheetJS parse + **collect-all** validation |
| `src/lib/replyParser.ts` | Rules first, Gemini fallback. ~50 regexes, dietary + party extraction |
| `src/lib/engine.ts` | Pure state machine. `now` always injected, never `Date.now()` inside |
| `tests/engine.test.ts` | **34 tests, all passing** |

**Known correction outstanding:** the report column must become party size (see §4).
Fix `allocateSeats` and `finalHeadcountBody` plus their tests.

**Invariants to preserve:**
- The engine is pure. Time is a parameter. No I/O, no `Date.now()`, no env reads.
- The parser works with **no API key** and returns identical results.
- Only guests and the host ever receive email. (There is a test for this. The caterer is a trap
  in the brief — they are mentioned, they are never emailed.)

---

## 6. Stack — decided, do not substitute

- Next.js 15 App Router, TypeScript, React 19
- **Supabase** Postgres for persistence
- **Vercel** for hosting **and cron** (cron is the reason for Vercel)
- **Resend** for outbound email and the inbound reply webhook
- **Gemini** (`gemini-2.0-flash`, `temperature: 0`, JSON mode) as parser fallback only
- `xlsx`, `zod`, `vitest`

Secrets live in `.env`, listed in `.env.example`, never committed, never logged, never printed
in a response. `.env` and `.auth/` are in `.gitignore` from the first commit.

---

## 7. Architecture facts that are easy to get wrong

1. **Serverless runs nothing unless woken.** The reminder/clarification/escalation logic lives
   in `POST /api/tick`, driven by Vercel Cron every minute. Also expose `?advance=<minutes>`
   so the demo video doesn't need 90 real minutes.
2. **Exactly-once, not at-least-once.** "Max 2 reminders" is a guarantee. Write an `outbox`
   row with a unique `dedupe_key` *before* sending. A retried or double-invoked tick must be
   a no-op.
3. **Guest identity must be resolved, never guessed.** Signed reply token in the link and the
   `Reply-To`; From-address as fallback; unmatched replies go to a tray for the host.
4. **The JSON status endpoint is worth 20 marks.** `GET /api/events/:id/status` returns the
   report as structured data, identical in content to the email.
5. **Deploy before the logic is finished.** 30 marks are delivery, not correctness.

---

## 8. Hard rules for the agent

- Never invent a requirement. If the brief doesn't say it, mark it as a stated assumption in
  the README rather than silently choosing.
- Never put `Date.now()` inside the engine. Tests must be able to control time exactly.
- Never make the Gemini key required for correctness.
- Never email anyone other than a guest or the host.
- When a decision is costly to get wrong (schema shape, API contract, anything that touches
  real sending), ask before writing it.
- Prefer deleting scope to shipping something half-wired. A missing waitlist email costs far
  less than a broken deploy.
