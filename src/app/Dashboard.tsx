'use client';

/**
 * The one page.
 *
 * It is also the clock. A Hobby Vercel account will not run a cron more than
 * once a day, so while an event is running this page ticks /api/tick every
 * few seconds. The scheduling logic itself lives on the server; the browser
 * only knocks on the door.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Odometer, useReveal } from './motion';

type Status = 'ATTENDING' | 'DECLINED' | 'WAITLISTED' | 'NO_REPLY';

interface GuestRow {
  guestId: string;
  name: string;
  email: string;
  vip: boolean;
  status: Status;
  partySize: number;
  dietary: { requirement: string; count: number }[];
  optedOut: boolean;
  pendingClarification: boolean;
  remindersSent: number;
  clarificationsSent: number;
  repliedAt: string | null;
  lastContactedAt: string | null;
}

interface OutboxRow {
  id: string;
  guestId: string | null;
  kind: string;
  to: string;
  subject: string;
  body: string;
  createdAt: string;
  sentAt: string | null;
  simulated: boolean;
  error: string | null;
}

interface AuditRow {
  at: string;
  kind: string;
  detail: Record<string, unknown>;
}

interface Dash {
  event: {
    uuid: string;
    eventId: string;
    name: string;
    hostEmail: string;
    capacity: number;
    reminderGapMinutes: number;
    rsvpWindowMinutes: number;
    status: 'draft' | 'running' | 'closed';
    startedAt: string | null;
    closesAt: string | null;
  };
  sending: 'live' | 'simulated';
  guests: GuestRow[];
  totals: {
    headcount: number;
    capacity: number;
    dietary: Record<string, number>;
    noRequirement: number;
    needsAttention: { guestId: string; reason: string }[];
  };
  outbox: OutboxRow[];
  audit: AuditRow[];
  unresolved: { rawText: string; receivedAt: string }[];
}

const clock = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Not yet';

/**
 * How long ago, not what the clock said.
 *
 * Advancing the demo clock ages the event by moving its timestamps backwards,
 * so an absolute time appears to count down when you press the button. Said
 * as "30 min ago" the same change reads as time passing, which is what is
 * actually being demonstrated.
 */
function ago(iso: string | null): string {
  if (!iso) return 'Not yet';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.floor(mins / 60);
  const r = mins % 60;
  return r ? `${h} hr ${r} min ago` : `${h} hr ago`;
}

/** Time remaining, phrased forwards for the same reason. */
function until(iso: string | null): string {
  if (!iso) return '';
  const mins = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
  if (mins <= 0) return 'closing now';
  if (mins < 60) return `closes in ${mins} min`;
  const h = Math.floor(mins / 60);
  const r = mins % 60;
  return r ? `closes in ${h} hr ${r} min` : `closes in ${h} hr`;
}

/**
 * While the window is open, a guest who has not answered has not *refused* —
 * they simply have not answered yet. Saying NO_REPLY before the window shuts
 * states a verdict the system has not earned, so the screen says WAITING
 * until the close, when the four reported statuses become final.
 */
function shown(g: GuestRow, live: boolean): { label: string; cls: string } {
  if (!live) return { label: g.status, cls: g.status };
  if (g.optedOut) return { label: 'OPTED OUT', cls: 'DECLINED' };
  if (g.status === 'ATTENDING' || g.status === 'DECLINED') {
    if (g.repliedAt !== null && !g.pendingClarification) return { label: g.status, cls: g.status };
  }
  if (g.status === 'WAITLISTED') return { label: 'WAITLISTED*', cls: 'WAITLISTED' };
  return { label: 'WAITING', cls: 'NO_REPLY' };
}

/** "None", "2 reminders", "2 reminders · 1 clarification". */
function chased(g: GuestRow): string {
  const bits: string[] = [];
  if (g.remindersSent) bits.push(`${g.remindersSent} reminder${g.remindersSent > 1 ? 's' : ''}`);
  if (g.clarificationsSent) bits.push(`${g.clarificationsSent} clarification`);
  return bits.join(' · ') || 'None';
}

export default function Dashboard() {
  const [uuid, setUuid] = useState<string | null>(null);
  const [dash, setDash] = useState<Dash | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [replyGuest, setReplyGuest] = useState('');
  const [replyText, setReplyText] = useState('');
  const [lastVerdict, setLastVerdict] = useState<string | null>(null);
  // Which status the guests table is filtered to, if any.
  const [filter, setFilter] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Each section settles in as it is reached, rather than all at once.
  const guestsRef = useReveal<HTMLTableSectionElement>();
  const outboxRef = useReveal<HTMLElement>();
  const auditRef = useReveal<HTMLElement>();

  /* ---- loading ----------------------------------------------------- */

  const refresh = useCallback(async (id: string) => {
    const res = await fetch(`/api/events/${id}/dashboard`, { cache: 'no-store' });
    if (res.ok) setDash(await res.json());
  }, []);

  // Pick up the most recent event so a reload does not lose the room.
  useEffect(() => {
    (async () => {
      const res = await fetch('/api/events', { cache: 'no-store' });
      if (!res.ok) return;
      const { events } = await res.json();
      if (events?.length) {
        setUuid(events[0].uuid);
        refresh(events[0].uuid);
      }
    })();
  }, [refresh]);

  // The pulse. Only while something is actually running.
  useEffect(() => {
    if (!uuid || dash?.event.status !== 'running') return;
    const t = setInterval(async () => {
      await fetch('/api/tick', { method: 'POST' });
      refresh(uuid);
    }, 5000);
    return () => clearInterval(t);
  }, [uuid, dash?.event.status, refresh]);

  /* ---- actions ----------------------------------------------------- */

  async function upload(file: File) {
    setBusy('upload');
    setProblems([]);
    setWarnings([]);
    setDash(null);
    const body = new FormData();
    body.append('file', file);
    const res = await fetch('/api/events', { method: 'POST', body });
    const json = await res.json();
    setBusy(null);

    if (!res.ok) {
      setProblems(json.problems ?? [json.error ?? 'Upload failed.']);
      if (json.eventUuid) {
        setUuid(json.eventUuid);
        refresh(json.eventUuid);
      }
      return;
    }
    setWarnings(json.warnings ?? []);
    setUuid(json.eventUuid);
    refresh(json.eventUuid);
  }

  async function start() {
    if (!uuid) return;
    setBusy('start');
    await fetch(`/api/events/${uuid}/start`, { method: 'POST' });
    await refresh(uuid);
    setBusy(null);
  }

  async function advance(mins: number) {
    if (!uuid) return;
    setBusy('advance');
    await fetch(`/api/tick?advance=${mins}`, { method: 'POST' });
    await refresh(uuid);
    setBusy(null);
  }

  async function sendReply() {
    if (!uuid || !replyGuest || !replyText.trim()) return;
    setBusy('reply');
    const res = await fetch('/api/replies', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ eventId: uuid, guestId: replyGuest, text: replyText }),
    });
    const json = await res.json().catch(() => null);
    if (json?.verdict) {
      const v = json.verdict;
      const read = v.optOut
        ? 'opt-out'
        : v.unclear
          ? 'unclear, will ask once'
          : `${v.attending ? 'attending' : 'not attending'}, party of ${1 + (v.plusOnes ?? 0)}`;
      setLastVerdict(
        `${replyGuest}: ${read}${v.dietary?.length ? ` · ${v.dietary.map((d: { requirement: string; count: number }) => (d.count > 1 ? `${d.requirement} x${d.count}` : d.requirement)).join(', ')}` : ''} · read by ${v.source}${
          json.frozen ? ' · event already closed, recorded only' : ''
        }`,
      );
    }
    setReplyText('');
    await refresh(uuid);
    setBusy(null);
  }

  /* ---- render ------------------------------------------------------ */

  const ev = dash?.event;
  const live = ev?.status === 'running';
  const pct = dash ? Math.min(100, (dash.totals.headcount / dash.totals.capacity) * 100) : 0;

  return (
    <>
      {/* 1 — intake */}
      <section className="panel">
        <h2>1 · Event file</h2>
        <p className="caption">
          The guest list and the event's rules arrive together in one spreadsheet. If anything in it
          is missing or wrong, you are told every problem at once here, and no guest is emailed.
        </p>
        <div
          className={`drop${over ? ' over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f) upload(f);
          }}
        >
          <p style={{ margin: '0 0 0.6rem' }}>
            Drop the <strong>.xlsx</strong> here, or
          </p>
          <button className="secondary" onClick={() => fileRef.current?.click()} disabled={busy === 'upload'}>
            {busy === 'upload' ? 'Reading…' : 'Choose a file'}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) upload(f);
            }}
          />
          <p className="small muted" style={{ margin: '0.7rem 0 0' }}>
            Needs a <span className="mono">Guests</span> sheet and an <span className="mono">Event</span> sheet.
          </p>
        </div>

        {problems.length > 0 && (
          <div className="note bad">
            <strong>This file cannot be run. Nothing was sent to any guest.</strong>
            <ul>
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        )}

        {warnings.map((w) => (
          <div className="note warn" key={w}>
            <strong>Before you start:</strong> {w}
          </div>
        ))}
      </section>

      {ev && dash && (
        <>
          {/* 2 — the room */}
          <section className="panel" data-sticky>
            <div className="spread">
              <div>
                <h2 style={{ marginBottom: '0.3rem' }}>2 · {ev.eventId} · {ev.name}</h2>
                <p className="caption" style={{ marginBottom: '0.35rem' }}>
                  The one number the caterer is billed against, and the clock it depends on.
                </p>
                <p className="small muted" style={{ margin: 0 }}>
                  Host {ev.hostEmail} · reminders every {ev.reminderGapMinutes} min · window{' '}
                  {ev.rsvpWindowMinutes} min
                  {dash.sending === 'simulated' && ' · sending simulated (no mail leaves the system)'}
                </p>
              </div>
              <div className="row">
                {ev.status === 'draft' && (
                  <button onClick={start} disabled={busy === 'start'}>
                    {busy === 'start' ? 'Inviting…' : `Start run: invite ${dash.guests.length}`}
                  </button>
                )}
                {ev.status === 'running' && (
                  <>
                    <span className="small muted">
                      <span className="pulse" />
                      live · {until(ev.closesAt)}
                    </span>
                    <button className="secondary" onClick={() => advance(30)} disabled={busy === 'advance'} title="Demo control: ages the event by 30 minutes so a 90-minute window can be shown quickly">
                      {busy === 'advance' ? 'Advancing…' : 'Advance 30 min'}
                    </button>
                  </>
                )}
                {ev.status === 'closed' && <span className="tag ATTENDING">CLOSED · report sent</span>}
              </div>
            </div>

            <div className="grid3" style={{ marginTop: '1rem' }}>
              <div>
                <div className="big">
                  <Odometer value={dash.totals.headcount} label="Seats committed" />
                  <span className="muted" style={{ fontSize: '1rem', fontWeight: 400 }}>
                    {' '}/ {dash.totals.capacity}
                  </span>
                </div>
                <div className={`meter${pct >= 100 ? ' full' : ''}`}>
                  <span style={{ width: `${pct}%` }} />
                </div>
                <div className="small muted">seats committed</div>
              </div>

              <div>
                <div className="small muted">Dietary</div>
                {Object.entries(dash.totals.dietary)
                  .sort()
                  .map(([k, n]) => (
                    <div className="small" key={k}>
                      {k} × {n}
                    </div>
                  ))}
                <div className="small muted">
                  No requirement × {dash.totals.noRequirement ?? 0}
                </div>
              </div>

              <div>
                <div className="small muted">Needs a human</div>
                {dash.totals.needsAttention.length === 0 ? (
                  <div className="small">Nothing outstanding</div>
                ) : (
                  dash.totals.needsAttention.map((n) => (
                    <div className="small" key={n.guestId}>
                      <span className="tag vip">{n.guestId}</span>{' '}
                      {live ? 'VIP silent so far' : n.reason}
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>

          {/* 3 — guests */}
          <section className="panel">
            <h2>3 · Guests</h2>
            <p className="caption">
              Who is coming, and how we know. <strong>Party</strong> is the guest plus anyone they
              bring, and the column adds up to the headcount above, so the arithmetic can be checked.
              <strong> Chased</strong> is capped for life at 2 reminders and 1 clarification.
              {live && ' While the window is open these are provisional: WAITING means no answer yet, not a refusal.'}
            </p>
            <div className="tableScroll">
            <div className="statusRow" role="group" aria-label="Filter guests by status">
              {([
                ['ATTENDING', 'Attending'],
                ['DECLINED', 'Declined'],
                ['WAITLISTED', 'Waitlisted'],
                ['NO_REPLY', live ? 'Waiting' : 'No reply'],
              ] as const).map(([key, label]) => {
                const rows = dash.guests.filter((g) => shown(g, live).cls === key);
                const on = filter === key;
                return (
                  <button
                    type="button"
                    key={key}
                    className="statusChip"
                    aria-pressed={on}
                    disabled={rows.length === 0 && !on}
                    onClick={() => setFilter(on ? null : key)}
                  >
                    {label}
                    <span className="chipCount">{rows.length}</span>
                  </button>
                );
              })}
              {filter && (
                <button type="button" className="statusChip chipClear" onClick={() => setFilter(null)}>
                  Show all {dash.guests.length}
                </button>
              )}
            </div>

            {filter && (
              <p className="small muted" aria-live="polite" style={{ marginTop: '-0.25rem' }}>
                Showing {dash.guests.filter((g) => shown(g, live).cls === filter).length} of{' '}
                {dash.guests.length} guests
                {filter === 'ATTENDING' &&
                  `, ${dash.guests
                    .filter((g) => shown(g, live).cls === 'ATTENDING')
                    .reduce((t, g) => t + g.partySize, 0)} seats`}
                .
              </p>
            )}

            <table>
              <thead>
                <tr>
                  <th>Guest</th>
                  <th>Status</th>
                  <th className="num">Party</th>
                  <th>Dietary</th>
                  <th className="num">Chased</th>
                  <th>Last contacted</th>
                </tr>
              </thead>
              <tbody data-stagger ref={guestsRef}>
                {dash.guests
                  .filter((g) => !filter || shown(g, live).cls === filter)
                  .map((g, i) => (
                  <tr key={g.guestId} style={{ ['--row' as string]: i }}>
                    <td>
                      <span className="mono">{g.guestId}</span> {g.name}{' '}
                      {g.vip && <span className="tag vip">VIP</span>}
                      {g.pendingClarification && <span className="tag WAITLISTED">UNCLEAR</span>}
                    </td>
                    <td>
                      <span className={`tag ${shown(g, live).cls}`}>{shown(g, live).label}</span>
                    </td>
                    <td className="num">{g.partySize}</td>
                    <td className="small">
                      {g.dietary.map((d) => (d.count > 1 ? `${d.requirement} x${d.count}` : d.requirement)).join(', ') || 'None'}
                    </td>
                    <td className="small">{chased(g)}</td>
                    <td className="small muted">{ago(g.lastContactedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </section>

          {/* 4 — reply simulator */}
          <section className="panel">
            <h2>4 · Reply as a guest</h2>
            <p className="caption">
              Real guests answer by email. This stands in for them so the system can be tried
              without eight people on standby. It reads what you type exactly as it would read a
              real reply. The four phrases below cover an acceptance, a refusal, an ambiguous answer
              and an opt-out.
            </p>
            <div className="row" style={{ marginBottom: '0.5rem' }}>
              <select value={replyGuest} onChange={(e) => setReplyGuest(e.target.value)}>
                <option value="">Choose a guest…</option>
                {dash.guests.map((g) => (
                  <option key={g.guestId} value={g.guestId}>
                    {g.guestId} · {g.name}
                  </option>
                ))}
              </select>
              <button onClick={sendReply} disabled={!replyGuest || !replyText.trim() || busy === 'reply'}>
                {busy === 'reply' ? 'Reading…' : 'Send reply'}
              </button>
            </div>
            <textarea
              placeholder="Yes, bringing my wife. She's vegetarian."
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
            />
            <div className="row small muted" style={{ marginTop: '0.4rem' }}>
              {['Yes, bringing my wife, vegetarian', "Sorry, can't make it", 'maybe?', 'stop emailing me'].map(
                (s) => (
                  <button key={s} className="secondary" style={{ padding: '0.15rem 0.5rem', fontSize: '0.78rem' }} onClick={() => setReplyText(s)}>
                    {s}
                  </button>
                ),
              )}
            </div>
            {lastVerdict && <div className="note good small">{lastVerdict}</div>}
          </section>

          {/* 5 — outbox */}
          <section className="panel" data-unveil ref={outboxRef}>
            <div className="spread">
              <h2 style={{ margin: 0 }}>5 · Outbox</h2>
              <span className="small muted">{dash.outbox.length} messages, newest first</span>
            </div>
            <p className="caption">
              Every message the system decided to send, and every one it decided not to repeat.
              This is the proof behind “two reminders and then we stopped”.
            </p>
            <div className="feed" style={{ marginTop: '0.7rem' }}>
              {dash.outbox.length === 0 && <p className="small muted">Nothing sent yet.</p>}
              {dash.outbox.map((m) => (
                <div className="item" key={m.id}>
                  <div className="spread">
                    <div>
                      <strong className="small">{m.subject}</strong>
                      <div className="small muted">
                        {m.kind} → {m.to}
                      </div>
                    </div>
                    <div className="small muted" style={{ whiteSpace: 'nowrap' }}>
                      {m.simulated && <span className="tag sim">SIMULATED</span>} {clock(m.sentAt ?? m.createdAt)}
                    </div>
                  </div>
                  {m.error && <div className="note bad small">{m.error}</div>}
                  <details className="body">
                    <summary>Read it</summary>
                    <pre>{m.body}</pre>
                  </details>
                </div>
              ))}
            </div>
          </section>

          {/* 5b — the unresolved tray */}
          {dash.unresolved?.length > 0 && (
            <section className="panel">
              <h2>Replies we could not place</h2>
              <p className="caption">
                These arrived without anything that identifies the sender. They are shown to you
                rather than attached to whoever seems likeliest. A wrong guess would move the
                headcount silently, which is the failure this whole system exists to prevent.
              </p>
              <div className="feed">
                {dash.unresolved.map((u, i) => (
                  <div className="item small" key={`${u.receivedAt}-${i}`}>
                    <span className="muted">{clock(u.receivedAt)}</span> “{u.rawText.slice(0, 180)}”
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 6 — audit */}
          <section className="panel" data-unveil ref={auditRef}>
            <h2>6 · Audit trail</h2>
            <p className="caption">
              Every decision with its reason. <span className="mono">source=rules</span> means plain
              rules read that reply, not the AI, which is why the same guest list always produces
              the same headcount. The agency's problem was never getting a number; it was trusting
              one.
            </p>
            <div className="feed">
              {dash.audit.map((a, i) => (
                <div className="item small" key={`${a.at}-${i}`}>
                  <span className="muted">{clock(a.at)}</span> <strong>{a.kind}</strong>{' '}
                  <span className="mono muted">
                    {Object.entries(a.detail)
                      .filter(([k]) => k !== 'allocations')
                      .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`)
                      .join('  ')}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <p className="small muted">
            Report as JSON:{' '}
            <a className="mono" href={`/api/events/${ev.eventId}/status`} target="_blank" rel="noreferrer">
              /api/events/{ev.eventId}/status
            </a>
          </p>
        </>
      )}
    </>
  );
}
