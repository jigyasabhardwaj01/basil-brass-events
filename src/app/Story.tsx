'use client';

/**
 * The story page.
 *
 * Motion grammar read off offsite.attio.com: staggered word entrance,
 * clip-path mask reveals, sticky-scroll chapters, an openable tile grid, and
 * transitions that all settle on the same cubic-bezier(.23, 1, .32, 1).
 *
 * The words are the client's. No em dashes anywhere in the copy.
 */
import { useEffect, useState } from 'react';
import { useReveal } from './motion';

const STEPS = [
  {
    n: '01',
    title: 'Send the invite.',
    text: 'Upload your guest list. Every guest receives a personalised invitation asking about attendance, plus-ones and dietary requirements.',
  },
  {
    n: '02',
    title: 'Let the replies come in.',
    text: 'Guests respond in their own words. Basil & Brass understands their answers, updates their RSVP and follows up when something isn’t clear.',
  },
  {
    n: '03',
    title: 'Keep everyone in the loop.',
    text: 'No response? A reminder goes out automatically. Still unsure? One clarification brings the answer into focus.',
  },
  {
    n: '04',
    title: 'Make every seat count.',
    text: 'VIPs get priority. Plus-ones are included. When the venue reaches capacity, remaining guests are placed on a clear waitlist.',
  },
  {
    n: '05',
    title: 'Close with confidence.',
    text: 'The host receives one final report with guest-wise attendance, total headcount and dietary requirements. No spreadsheet chasing. No guessing.',
  },
];

const DETAILS = [
  {
    t: 'A dietary requirement isn’t an afterthought.',
    b: 'Every requirement is counted per person, so the kitchen cooks for the room that actually turns up.',
  },
  {
    t: 'A plus-one isn’t an extra row.',
    b: 'Anyone a guest brings takes a seat, counts against capacity, and is seated with the person who invited them.',
  },
  {
    t: 'A VIP without a response isn’t something to overlook.',
    b: 'They are flagged for you by name, never counted in and never quietly counted out.',
  },
];

/** The four statuses, and the key each one carries in the report. */
const STATUSES = [
  { label: 'Attending', key: 'ATTENDING' },
  { label: 'Declined', key: 'DECLINED' },
  { label: 'Waitlisted', key: 'WAITLISTED' },
  { label: 'No reply', key: 'NO_REPLY' },
] as const;

interface Roster {
  eventId: string;
  guests: { guestId: string; name: string; status: string; partySize: number; vip: boolean }[];
}

export default function Story() {
  const [intro, setIntro] = useState(true);
  const [open, setOpen] = useState<number | null>(null);
  const [roster, setRoster] = useState<Roster | null>(null);
  const [rosterState, setRosterState] = useState<'loading' | 'ready' | 'none'>('loading');
  const [picked, setPicked] = useState<string | null>(null);

  const introRef = useReveal<HTMLDivElement>();
  const statusRef = useReveal<HTMLDivElement>();
  const maskRef = useReveal<HTMLDivElement>();
  const ruleRef = useReveal<HTMLDivElement>();
  const closingRef = useReveal<HTMLDivElement>();

  // Let the first paint land, then release the hero.
  useEffect(() => {
    const t = setTimeout(() => setIntro(false), 80);
    return () => clearTimeout(t);
  }, []);

  // The status chips show the real roster of the most recent event. If
  // there is no event yet, or no database behind this deployment, the
  // section simply explains itself rather than breaking the page.
  useEffect(() => {
    const stop = new AbortController();

    (async () => {
      try {
        const list = await fetch('/api/events', { signal: stop.signal, cache: 'no-store' });
        if (!list.ok) return setRosterState('none');

        const { events } = await list.json();
        if (!events?.length) return setRosterState('none');

        const detail = await fetch(`/api/events/${events[0].uuid}/dashboard`, {
          signal: stop.signal,
          cache: 'no-store',
        });
        if (!detail.ok) return setRosterState('none');

        const d = await detail.json();
        setRoster({ eventId: d.event.eventId, guests: d.guests ?? [] });
        setRosterState('ready');
      } catch (err) {
        if ((err as Error).name !== 'AbortError') setRosterState('none');
      }
    })();

    return () => stop.abort();
  }, []);

  const countFor = (key: string) => roster?.guests.filter((g) => g.status === key).length ?? 0;
  const guestsFor = (key: string) => roster?.guests.filter((g) => g.status === key) ?? [];
  const chosen = STATUSES.find((s) => s.key === picked);

  const words = 'Every guest accounted for.'.split(' ');

  return (
    <div className="story" {...(intro ? { 'data-intro': '' } : {})}>
      {/* ---- Hero ---------------------------------------------------- */}
      <section className="hero">
        <div className="storyInner">
          <p className="heroKicker" style={{ ['--d' as string]: '0s' }}>
            Basil &amp; Brass
          </p>
          <h1 className="heroLine">
            {words.map((w, i) => (
              <span className="w" key={w + i} style={{ ['--d' as string]: `${0.12 + i * 0.07}s` }}>
                {w}
                {i < words.length - 1 ? ' ' : ''}
              </span>
            ))}
          </h1>
          <p className="heroSub" style={{ ['--d' as string]: '0.45s' }}>
            Event planning should feel effortless. But between unanswered invitations,
            last-minute plus-ones and endless follow-ups, getting the final headcount
            right becomes a job of its own.
          </p>
          <p className="heroSub" style={{ ['--d' as string]: '0.52s', marginTop: '1rem' }}>
            Basil &amp; Brass brings every RSVP together, understands every response and
            turns guest communication into a headcount you can trust.
          </p>
          <p className="heroStatement" style={{ ['--d' as string]: '0.6s' }}>
            One event. Every response. A headcount that adds up.
          </p>
          <div className="heroActions" style={{ ['--d' as string]: '0.68s' }}>
            <a className="heroCta" href="/app">
              Get started
            </a>
            <a className="heroCta heroCtaQuiet" href="#workflow">
              Explore the workflow
            </a>
          </div>
        </div>
      </section>

      {/* ---- The details make the event ------------------------------ */}
      <section>
        <div className="storyInner" ref={introRef} data-unveil>
          <h2 className="sectionLead">The details make the event.</h2>
          <p className="sectionBody">
            A guest list is more than a spreadsheet. It’s a hundred small decisions that
            determine how the evening comes together.
          </p>
          <p className="sectionAsk">
            Who’s attending? Who’s bringing someone? Who needs a special meal? Who hasn’t
            replied?
          </p>
          <p className="sectionBody">
            Basil &amp; Brass takes care of the details, so your team can focus on the
            experience.
          </p>
        </div>
      </section>

      {/* ---- Sticky workflow ------------------------------------------ */}
      <div className="track" id="workflow">
        <section className="stage" aria-label="From invitation to final count">
          <div className="storyInner">
            <h2 className="chapter">From invitation to final count.</h2>
          </div>
        </section>
        {STEPS.map((s) => (
          <section className="stage" key={s.n} aria-label={`Step ${s.n}`}>
            <div className="storyInner">
              <div className="chapter">
                <span className="chapterNum">{s.n}</span>
                <strong className="chapterTitle">{s.title}</strong>
                <span className="chapterText">{s.text}</span>
              </div>
            </div>
          </section>
        ))}
      </div>

      {/* ---- Every response has a place -------------------------------- */}
      <section>
        <div className="storyInner" ref={statusRef} data-unveil>
          <h2 className="sectionLead">Every response has a place.</h2>
          <div className="statusRow" role="group" aria-label="Guest statuses">
            {STATUSES.map((s, i) => {
              const n = countFor(s.key);
              const isOn = picked === s.key;
              return (
                <button
                  type="button"
                  className="statusChip"
                  key={s.key}
                  style={{ ['--d' as string]: `${i * 0.08}s` }}
                  aria-pressed={isOn}
                  disabled={rosterState !== 'ready'}
                  onClick={() => setPicked(isOn ? null : s.key)}
                >
                  {s.label}
                  {rosterState === 'ready' && <span className="chipCount">{n}</span>}
                </button>
              );
            })}
          </div>

          {rosterState === 'loading' && (
            <p className="small muted" aria-live="polite">
              Loading the latest event.
            </p>
          )}

          {rosterState === 'none' && (
            <p className="small muted">
              No event has been uploaded yet. <a href="/app">Upload a guest list</a> and these
              statuses will fill in.
            </p>
          )}

          {rosterState === 'ready' && chosen && (
            <div className="statusPanel" aria-live="polite">
              <div className="statusPanelHead">
                <strong>
                  {chosen.label}: {countFor(chosen.key)}{' '}
                  {countFor(chosen.key) === 1 ? 'guest' : 'guests'}
                </strong>
                <span className="small muted">
                  {roster?.eventId}
                  {chosen.key === 'ATTENDING' &&
                    `, ${guestsFor('ATTENDING').reduce((t, g) => t + g.partySize, 0)} seats`}
                </span>
              </div>

              {guestsFor(chosen.key).length === 0 ? (
                <p className="small muted" style={{ margin: 0 }}>
                  Nobody has this status on {roster?.eventId}.
                </p>
              ) : (
                <ul className="statusList">
                  {guestsFor(chosen.key).map((g) => (
                    <li key={g.guestId}>
                      <span className="mono muted">{g.guestId}</span> {g.name}
                      {g.vip && <span className="tag vip">VIP</span>}
                      {chosen.key === 'ATTENDING' && g.partySize > 1 && (
                        <span className="small muted"> party of {g.partySize}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <p className="sectionBody">
            Every guest has a clear status. Every plus-one is accounted for. Every seat
            follows the rules.
          </p>
          <p className="sectionBody">
            The result isn’t another list to manage. It’s a final headcount you can act on.
          </p>
        </div>
      </section>

      {/* ---- The report, wiped open ------------------------------ */}
      <section>
        <div className="storyInner">
          <div className="mask" ref={maskRef}>
            <article className="maskInner report">
              <header className="reportHead">
                <div>
                  <p className="eyebrow" style={{ margin: 0 }}>
                    Final headcount
                  </p>
                  <h2 className="reportTitle">Autumn Client Dinner</h2>
                </div>
                <p className="reportMeta">
                  EV-01
                  <span>Window closed 19:30</span>
                </p>
              </header>

              <table className="reportTable">
                <caption className="visually-hidden">Attendance by guest</caption>
                <thead>
                  <tr>
                    <th scope="col">Guest</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="num">
                      Seats
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ['G001', 'ATTENDING', 2],
                    ['G002', 'DECLINED', 0],
                    ['G003', 'WAITLISTED', 0],
                    ['G004', 'NO REPLY', 0],
                  ].map(([id, status, seats]) => (
                    <tr key={id as string}>
                      <td className="mono">{id}</td>
                      <td>
                        <span className={`tag ${String(status).replace(' ', '_')}`}>{status}</span>
                      </td>
                      <td className="num mono">{seats}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="reportTotal">
                <span>Total headcount</span>
                <strong>47</strong>
              </div>

              <dl className="reportDiet">
                <div>
                  <dt>Vegetarian</dt>
                  <dd>9</dd>
                </div>
                <div>
                  <dt>No dietary requirement</dt>
                  <dd>38</dd>
                </div>
              </dl>

              <p className="reportFoot">
                Guest lines total the headcount, so the arithmetic can be checked at a glance.
              </p>
            </article>
          </div>
        </div>
      </section>

      {/* ---- The little details ---------------------------------------- */}
      <section>
        <div className="storyInner">
          <div className="rule" ref={ruleRef} style={{ marginBottom: '2.5rem' }} />
          <h2 className="sectionLead">The little details aren’t little.</h2>
          <div className="tiles">
            {DETAILS.map((d, i) => (
              <button
                className="tile"
                key={d.t}
                onClick={() => setOpen(open === i ? null : i)}
                aria-expanded={open === i}
                {...(open === i ? { 'data-open': '' } : {})}
              >
                <span className="tileIndex">{String(i + 1).padStart(2, '0')}</span>
                <div className="tileTitle">{d.t}</div>
                <div className="tileBody">
                  <span>{d.b}</span>
                </div>
              </button>
            ))}
          </div>
          <p className="sectionBody" style={{ marginTop: '2rem' }}>
            Basil &amp; Brass keeps track of what matters, flags what needs attention and
            makes sure nothing gets lost between the invitation and the event.
          </p>
        </div>
      </section>

      {/* ---- Closing ---------------------------------------------------- */}
      <section className="closing">
        <div className="storyInner" ref={closingRef} data-unveil>
          <p className="closingLine">Less chasing. More hosting.</p>
          <p className="sectionBody" style={{ marginInline: 'auto', maxWidth: '34rem' }}>
            Your team didn’t get into events to spend the evening counting replies. Let
            Basil &amp; Brass handle the headcount. You handle the experience.
          </p>
          <p className="closingMark">Basil &amp; Brass. Every guest accounted for.</p>
          <div className="heroActions" style={{ justifyContent: 'center' }}>
            <a className="heroCta" href="/app">
              Get started
            </a>
          </div>
        </div>
      </section>
    </div>
  );
}
