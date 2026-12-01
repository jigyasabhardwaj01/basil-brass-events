# Triage build prompt — due today

**How to use:** open a fresh Claude Code session in
`/Users/jigyasabhardwaj/Documents/basil-brass-events`.
Paste `docs/CONTEXT.md` first. Then paste everything below the line.

---

You are finishing a graded build that is due at end of day today. Read `docs/CONTEXT.md`
(already in this conversation) and `docs/FLOW.md` before writing anything.

This is triage, not craftsmanship. The rules:

- **Ship over polish.** A working deploy beats a beautiful one that isn't live.
- **Work in the numbered order below.** Do not jump ahead. Do not refactor what already passes.
- **Commit and push after every phase.** Never let more than one phase of work sit unpushed.
- **After each phase, print a one-line status and keep going.** Do not stop to ask whether to
  proceed. Only stop for the explicit STOP gates below.
- If a phase overruns badly, say so, cut it per the fallback noted in that phase, and move on.

---

## Phase 0 — Bank the delivery marks (do this first, before any logic)

30 of the 100 marks are "link opens + GitHub + Vercel" and have nothing to do with correctness.

1. `git init` if needed; ensure `.gitignore` covers `.env`, `.env*.local`, `.auth/`, `node_modules`, `.next`.
2. Create a **public** GitHub repo `basil-brass-events` and push `main`.
3. Add a minimal `src/app/page.tsx` that renders the project name and "RSVP system — live".
4. Deploy to Vercel. Confirm the production URL returns 200.
5. Print the live URL.

**Do not continue until the URL is live.** If Vercel auth fails, say so immediately and stop —
this is a STOP gate, the user must re-authorise.

Fallback if Vercel is blocked: push to GitHub anyway so those 10 marks are safe, then continue
and retry the deploy at the end of each later phase.

---

## Phase 1 — The agreed correction

In `src/lib/engine.ts`, the final report's third column is currently plus-ones. It must be
**party size** (1 + plus-ones for `ATTENDING`, 0 for every other status), so the per-guest
lines sum to the stated total headcount.

Change `allocateSeats` and `finalHeadcountBody`, update `tests/engine.test.ts`, and run
`npx vitest run`. All tests must pass before you continue.

---

## Phase 2 — Persistence

Create a Supabase project and apply a schema with these tables:

- `events` — id, name, host_email, venue_capacity, reminder_gap_minutes, rsvp_window_minutes,
  status (`draft|running|closed`), started_at, closes_at
- `guests` — event_id, guest_id, name, email, vip  · unique (event_id, guest_id)
- `guest_state` — the `GuestState` shape from `src/lib/types.ts`, keyed (event_id, guest_id)
- `outbox` — event_id, guest_id, kind, to, subject, body, dedupe_key, sent_at, error
  · **unique index on dedupe_key**
- `inbox` — event_id, guest_id (nullable), raw_text, received_at, verdict jsonb, source (`rules|llm`)
- `audit` — event_id, at, kind, detail jsonb

Write a thin repository layer. **Do not put database calls inside `engine.ts`** — it stays pure.

---

## Phase 3 — The clock and the API

This phase is worth more than the UI. Do not skip any part of it.

1. `POST /api/events` — multipart upload. Parse with the existing `workbook.ts`. On problems,
   return `422 {problems[]}` and send nothing to anyone.
2. `POST /api/events/:id/start` — send invitations. Write the `outbox` row with its
   `dedupe_key` **before** sending; a duplicate key means skip, never resend.
3. `POST /api/tick` — the scheduler. For every running event, compute due actions from the
   engine and send them. Accept `?advance=<minutes>` to shift the clock forward for the demo.
   Register it in `vercel.json` as a cron running every minute.
4. `POST /api/replies` — `{eventId, guestId, text}`. Parse, merge into `guest_state`
   per the merge rules in CONTEXT §4, write an `audit` row recording `rules` or `llm`.
5. `GET /api/events/:id/status` — **the 20-mark endpoint.** Return the report as JSON:
   per-guest `{guestId, status, partySize}`, the total, the dietary roll-up, and the list of
   VIPs needing attention. Content identical to the final email.

Wire Resend for sending. If `RESEND_API_KEY` is absent, log to `outbox` and mark it
`simulated` — the system must work end to end with no key.

Deploy and verify `/api/events/:id/status` responds in production before moving on.

---

## Phase 4 — Minimum UI for the video

One page. No design system, no component library beyond Tailwind.

- Upload box → shows parse result or the full list of problems
- Capacity warning when guests exceed seats
- **Start run** button
- Status table: guest, status, party size, last contacted, parse source
- Outbox list, newest first
- A reply simulator: pick a guest, type free text, submit
- An **Advance 30 min** button calling `/api/tick?advance=30`

That last button is what makes the demo video possible. Build it even if you cut everything
else on this list.

---

## Phase 5 — README and ship

`README.md` must contain: the live URL, what the system does, the stated assumptions from
CONTEXT §4 verbatim, how to run it locally, and how to run the tests.

Run `npx vitest run` once more, commit, push, confirm the production deploy is green,
and print the final URL.

---

## STOP gates — ask the user, do not improvise

1. Vercel authorisation fails (the team `mesa-c5fd` returned 403 before).
2. Supabase project credentials are needed.
3. A Resend API key is needed for real sending.
4. Anything would send real email to an address that is not a test address.

## Cut order if time runs out

UI polish → reply simulator styling → waitlist emails → dry-run mode.

**Never cut:** the tick endpoint, the JSON status endpoint, the exactly-once outbox,
or the assumptions list in the README.
