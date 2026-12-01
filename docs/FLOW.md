# Basil & Brass — End-to-end flow

## 0. The one-line principle

> The system must never be confidently wrong.
> Where it cannot know, it must either ask once, apply a stated default, or escalate to a human.

The agency is not buying automation. It is buying **variance reduction on one number** — the
headcount the caterer bills against. Every business rule in the brief is an uncertainty-handling
rule, not an email rule. Design accordingly.

---

## 1. User journey (what Priya, the ops lead, actually sees)

| # | She does | She sees | Elapsed |
|---|---|---|---|
| 1 | Opens the app, drags in `EV-01.xlsx` | Parsed preview: 120 guests, 8 VIPs, 60 seats, window 90 min | ~2 s |
| 2 | Sees a red banner: *"120 guests for 60 seats — at least 60 will be waitlisted"* | Pre-flight warning (we add this; brief doesn't ask) | instant |
| 3 | Clicks **Dry run** | Table of every email that *would* go out. Nothing sent. | ~1 s |
| 4 | Clicks **Start run** | Live dashboard: counts by status, outbox, event timeline | instant |
| 5 | Walks away | Reminders, clarifications, escalations fire on their own | 0–90 min |
| 6 | Glances at dashboard | Seat meter, VIP escalation card, unclear-reply card | anytime |
| 7 | Window closes | Final headcount email in her inbox + frozen report page | ≤ 90 min |
| 8 | Opens the report | Per-guest lines, total, dietary roll-up, audit trail link | — |

**Failure path:** a bad file never reaches step 3. Step 2 becomes a red card listing *every*
problem at once, and a single validation email to the host. Zero guest emails.

---

## 2. The eight stages, layer by layer

### Stage 1 — Intake

| Layer | Detail |
|---|---|
| **User activity** | Uploads `.xlsx` |
| **Trigger** | `POST /api/events` (multipart) |
| **Input** | Workbook: `Guests` sheet + `Event` sheet |
| **AI** | None. Deterministic only. |
| **Processing** | SheetJS parse → collect **every** validation problem → write `events`, `guests`, `guest_state` rows |
| **Context** | None needed |
| **Output** | `201 {event_id, guests, capacity, warnings[]}` or `422 {problems[]}` |
| **Feedback loop** | On `422`: host email + on-screen card. Run never starts. |

Validation (all problems returned together, never first-fail):
missing sheet · empty guest list · missing/invalid guest email · duplicate `guest_id` ·
missing/invalid `host_email` · non-positive capacity / gap / window.

---

### Stage 2 — Dry run *(our addition)*

| Layer | Detail |
|---|---|
| **Trigger** | `POST /api/events/:id/dry-run` |
| **Processing** | Run the whole state machine against a clone, send nothing |
| **Output** | Full list of would-be emails + projected seating |
| **Why** | A host who can preview 120 emails before they go trusts the system. Also the best 30 seconds of the demo video. |

---

### Stage 3 — Invitations

| Layer | Detail |
|---|---|
| **Trigger** | `POST /api/events/:id/start` |
| **Input** | Validated guest list |
| **AI** | None |
| **Processing** | For each guest: build invite → write `outbox` row with `dedupe_key = (event, guest, 'invite', 0)` → send via Resend → stamp `lastContactedAt` |
| **Context** | Guest name, event name, reply-token link |
| **Output** | N invites. Subject always `[EV-01] …` so replies thread. |
| **Feedback loop** | Send failures retry with backoff; the dedupe key makes a retry safe |

**Exactly-once guarantee:** the ledger row is written *before* the send. A unique index on
`dedupe_key` means a double-invoked tick can never produce a second invite.

---

### Stage 4 — Reply ingestion

| Layer | Detail |
|---|---|
| **User activity** | Guest replies to the email, or clicks the link and types a reply |
| **Trigger** | Resend inbound webhook → `POST /api/replies`, **or** the simulator UI |
| **Input** | Raw free text + a reply token (or the From address) |
| **AI** | **Rules first, Gemini only on genuine ambiguity** |
| **Processing** | Identify guest → parse → merge into `guest_state` |
| **Context** | Current `guest_state` (for merge rules), nothing else |
| **Output** | Updated state + an `events` audit row recording the verdict and *which layer produced it* |
| **Feedback loop** | `unclear` → queues a clarification; a clear reply clears `pendingClarification` |

**Guest identity:** signed per-guest reply token in the link and in the `Reply-To` plus-address.
Falls back to From-address match. Unmatched replies go to an `unresolved` tray, never guessed.

**Merge rules (stated, because the brief is silent):**

| Field | Rule |
|---|---|
| attendance | last write wins |
| party size | last write wins |
| dietary | **accumulates** (a later allergy must not erase an earlier one) |
| `optedOut` | sticky — once true, never false |
| `repliedAt` | first *substantive* reply (see queue rule below) |

**Why rules before the model:** 1,800 replies/month. Rules are free, instant, and reproducible —
a grader with no API key gets identical output. A Gemini outage degrades the system to
"ask for clarification", never to a wrong headcount.

---

### Stage 5 — The clock *(the stage missing from most builds)*

| Layer | Detail |
|---|---|
| **Trigger** | Vercel Cron every minute → `POST /api/tick`, plus a manual `POST /api/tick?advance=30m` for the demo |
| **Input** | All events with `status = running` |
| **AI** | None |
| **Processing** | For each guest, compute due actions: reminder (gap elapsed, < 2 sent, no reply) · clarification (unclear, 0 sent) · VIP escalation (silent after reminder 2) |
| **Context** | `guest_state` + event timings + the send ledger |
| **Output** | Queued emails; nothing for declined / opted-out / already-replied guests |
| **Feedback loop** | Each send writes to the ledger; the next tick sees it and does not repeat |

**Nothing happens on a serverless platform unless something wakes it.** This stage is the whole
difference between a demo that works and one that silently sends nothing.

**Silence rules — never email a guest who:** declined · opted out · already gave a clear answer ·
has had 2 reminders · has had 1 clarification.

---

### Stage 6 — Capacity resolution

| Layer | Detail |
|---|---|
| **Trigger** | Window elapses, on a tick |
| **Input** | Every `ATTENDING` guest with their party size |
| **AI** | None — must be deterministic and reproducible |
| **Processing** | Sort VIP-first, then `repliedAt`, then `guestId` (deterministic tie-break). Seat whole parties only; a party that doesn't fit is waitlisted and we **continue** so a smaller party can fill the remainder. |
| **Output** | Final status per guest |
| **Feedback loop** | Waitlisted guests get a courteous waitlist email |

**Stated assumptions where the brief is ambiguous:**
- A party is seated whole or waitlisted whole. We do not split a guest from their spouse.
- The third column of the report is **party size** (guest + companions), not plus-ones alone —
  so the column sums to the stated total headcount. A report whose lines reconcile to its
  total is the correct report.
- Queue position uses the **first substantive reply**, so a guest is not punished for having
  been asked to clarify.

---

### Stage 7 — Final report

| Layer | Detail |
|---|---|
| **Trigger** | Capacity resolution completes |
| **Input** | Final states |
| **AI** | None |
| **Output** | Email to `host_email` + `GET /api/events/:id/status` (JSON) + a frozen report page |
| **Feedback loop** | Event marked `closed`. Later replies are recorded but change nothing. |

```
[EV-01] Final headcount — Basil & Brass

G001 | ATTENDING | 2
G002 | DECLINED | 0
G003 | WAITLISTED | 0
G004 | NO_REPLY | 0

Total headcount (including plus-ones): 47 of 60
Dietary: Vegetarian x9, Jain x2, Nut allergy x1
Needs your attention: 2 VIPs never replied (G007, G019)
```

**The JSON endpoint mirrors this exactly.** Cheapest insurance that exists for the 20
"case tests pass" marks — let the grader assert on data, not on parsed email text.

---

### Stage 8 — Audit & evals *(our addition)*

- **Audit trail:** every email, reply, parse verdict and seating decision, with timestamp and reason.
  The agency's problem is *not trusting the number*; a number with no trail is just a differently
  untrusted number.
- **Eval set:** ~40 golden replies → expected parse. Run in CI. This is the course's Evals session
  applied, and it is what "exceptions as expected" is actually measuring.
- **Parse provenance:** every verdict labelled `rules` or `llm`, shown in the UI. Makes
  "never confidently wrong" visible rather than claimed.

---

## 3. Feedback loops, named

| Loop | Closes when | If it never closes |
|---|---|---|
| Invite → reply | Guest answers clearly | 2 reminders, then `NO_REPLY` |
| Unclear → clarify | Clear answer arrives | 1 clarification, then **not attending** |
| VIP silence → escalate | Host intervenes | Flagged in the final report, never guessed |
| Capacity → waitlist | Seats run out | Waitlist email; promotion is designed-for, not built |
| Parse → eval | Golden set passes | CI red, build blocked |
| Send → ledger | Dedupe key written | Retry is a no-op, never a duplicate |

---

## 4. Tool stack and what each one is actually for

| Tool | Job | Why this one |
|---|---|---|
| **Claude Code** | Build, test, refactor, write the README | Already here |
| **GitHub** (public) | Repo + Actions running Vitest | **10 marks.** Public, or the link fails |
| **Vercel** | Hosting + **Cron** (the Stage-5 clock) | **10 marks.** Cron is the reason to pick it over anything else |
| **Supabase (Postgres)** | `events`, `guests`, `guest_state`, `outbox`, `inbox`, `audit` | Free tier, instant REST, unique indexes for the dedupe keys. Neon is an equal alternative — pick one and stop. |
| **Resend** | Outbound email + inbound reply webhook | One vendor for both directions. `onboarding@resend.dev` works with no domain. |
| **Gemini API** | Fallback parser only, `temperature: 0`, JSON mode | Named in the brief. Must stay optional. |
| **SheetJS (`xlsx`)** | Workbook parsing | Standard |
| **Zod** | API payload validation at the edges | Keeps bad input out of the engine |
| **Vitest** | 34 engine tests + the eval set | Already passing |
| **Next.js 15 App Router** | UI + API routes in one deployment | One `vercel deploy`, nothing to coordinate |

**Deliberately not used:** a queue (Cron + ledger is enough at this scale) · auth (single-tenant
demo) · a React state library (server components + revalidation).

---

## 5. Build order

> 30 of the 100 marks — link opens, Vercel, GitHub — have nothing to do with the logic.
> **Bank those in the first hour, not the last.**

1. Public GitHub repo + hello-world Vercel deploy. Marks banked.
2. Flip the report column to party size; update tests. *(correction already agreed)*
3. Supabase schema + migrations.
4. `POST /api/tick` + Vercel Cron + `?advance=` for the demo.
5. API routes: upload, start, replies, status, dry-run.
6. Eval set in CI.
7. UI: upload → dashboard → outbox → reply simulator.
8. README with every stated assumption.
9. Demo video last, scripted off the dry run.

If time runs short, cut in this order: **UI polish → dry run → waitlist emails.**
Never cut: the tick, the JSON status endpoint, or the README's assumptions list.
