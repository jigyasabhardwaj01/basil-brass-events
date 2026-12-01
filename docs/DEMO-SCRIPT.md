# Demo video script — Basil & Brass Headcount

## The 30-second cut

Talk like you're showing a friend, not reading a spec. Upload the file and press
Start **before** you hit record, so there's already something on screen.

| Time | Do | Say |
|---|---|---|
| 0:00 | Landing page | "This company runs dinners. Every time, someone has to email the guests, chase the ones who go quiet, and count who's actually coming. They get that count wrong about one dinner in three — and then they pay for food nobody eats." |
| 0:07 | Drop `EV-01.xlsx` | "So you just give it the guest list. Eight people invited, but the room only fits six — and it tells you that straight away, before a single email goes out." |
| 0:14 | Reply as G003: `maybe?` | "Now, people don't reply neatly. Someone says 'maybe'. It won't pretend that's a yes. It asks them once, and if they still don't say, it leaves them out." |
| 0:20 | **Advance 30 min** ×2 | "This button just skips time so you can see it work. It nudges the quiet ones twice — and then it stops bothering them." |
| 0:25 | Point at the report | "And here's the final count. One line per guest, and the numbers actually add up." |
| 0:28 | Point at *Needs a human* | "These three VIPs never replied. It doesn't guess — it just tells you to go and ask them." |

**The idea to land, in your own words:** when it doesn't know something, it asks
once or hands it to a person. It never pretends to be sure.

If a take goes wrong, the two bits worth keeping are the **"maybe"** moment and
the **VIPs it won't guess about**. Everything else is just scenery.

---

## The full cut

**Target: 2 minutes 30.** Record at 1280×800 or wider. Have `fixtures/EV-01.xlsx`
on your desktop before you start, and open the live URL in a clean tab.

Two rules while recording: say the number the business cares about early, and
never explain something the screen is already showing.

---

## 0:00 — The problem (15s)

> "Basil & Brass run about fifteen client dinners a month. For every one, someone
> emails the guest list, chases replies, and keeps a tally in a spreadsheet. That
> final headcount is wrong roughly one event in three, and each time it costs them
> forty to sixty thousand rupees in catering they didn't need."

**On screen:** the landing page, not yet scrolled.

> "So this isn't an email tool. It's a system for getting one number right."

---

## 0:15 — Upload (20s)

**Do:** drag `EV-01.xlsx` onto the drop zone.

> "The host uploads the guest list. Eight guests, venue holds six."

**Point at the amber warning.**

> "It tells them before anything is sent: more guests than seats, so somebody is
> going on the waitlist. And it's checked the addresses — these are example.com,
> which can never receive mail. The host finds that out now, not from a report
> that quietly skipped eight people."

---

## 0:35 — Bad input (20s)

**Do:** upload a deliberately broken file.

> "If the file is wrong, nothing at all goes to guests."

**Point at the red card.**

> "Every problem at once, not one at a time. Missing email, duplicate ID, bad
> host address, zero capacity. The host fixes the file once."

**Do:** re-upload the good file.

---

## 0:55 — Start the run (15s)

**Do:** click **Start run — invite 8**.

> "One invitation each. From here nobody on the team touches it."

**Point at the outbox filling.**

> "Everything it sends is written down. These say SIMULATED because no mail key
> is configured — the flow is real, the delivery is held."

---

## 1:10 — Reading replies (35s)

**Do:** reply as **G001**: `Yes, bringing my wife. We're both vegetarian.`

> "Guests answer in their own words. That's two seats and two vegetarian meals —
> counted per person, because the caterer cooks per person."

**Do:** reply as **G003**: `maybe?`

> "Unclear. It doesn't guess. It asks exactly once, and if the answer still isn't
> clear when the window shuts, that guest isn't counted."

**Do:** reply as **G006**: `stop emailing me`

> "Opted out. That's permanent — they're never emailed again, even if they change
> their mind later."

**Point at the audit trail.**

> "Every verdict says `source=rules`. No AI was needed for any of that, which
> means the same guest list always produces the same headcount."

---

## 1:45 — The clock (25s)

**Do:** click **Advance 30 min**. Then again.

> "A ninety-minute window, compressed. This doesn't fake the clock — it ages the
> event, and the rules run exactly as they would in real time."

**Point at the Chased column going to 2 reminders.**

> "Two reminders maximum, ever. It stops."

**Do:** click **Advance 30 min** a third time, to the close.

---

## 2:10 — The number (20s)

**Point at the report.**

> "Final headcount to the host. One line per guest, party size in the third
> column — and those lines add up to the total, so it can be checked."

**Do:** open `/api/events/EV-01/status` in a second tab.

> "And the same thing as data, for anything that needs to read it. Identical
> content to the email."

---

## 2:30 — Close (10s)

> "Three VIPs never replied, so they're flagged for a human rather than guessed
> at. That's the whole idea: where it can't know, it asks once, applies a stated
> default, or escalates. It's never confidently wrong."

---

## Things to mention only if asked

- **The caterer is never emailed.** The brief asks for it in one line and forbids
  it in another; the constraints win, and there's a test that fails if any
  message goes to anyone but a guest or the host.
- **Why the dashboard is open during the run.** Vercel's free plan won't run a
  cron more than once a day, so the page pokes the scheduler every five seconds.
  The logic is all server-side; a queue calling the same endpoint on a timer is
  the production answer, and it's in the README.
- **204 tests**, including 120 guests against 10 seats seating exactly 10.

## Do not say

- Don't promise live email — it's simulated, and that's in the README.
- Don't claim the AI parser is doing the work. It's the fallback; the rules do
  the work, and that's the stronger claim.
