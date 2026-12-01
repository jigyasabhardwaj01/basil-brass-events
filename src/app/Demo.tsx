'use client';

/**
 * A self-running walkthrough, for recording.
 *
 * Every step is a real call to the real API against a real event, so what
 * is on screen is the system working rather than a mock of it. Press play,
 * read the captions aloud, and the whole run happens unattended: no
 * clicking, no fumbling, one take.
 *
 * Nothing here is reachable from the product itself. It is a recording aid
 * that happens to live at a URL.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

type Status = 'ATTENDING' | 'DECLINED' | 'WAITLISTED' | 'NO_REPLY';

interface Guest {
  guestId: string;
  name: string;
  vip: boolean;
  status: Status;
  partySize: number;
  remindersSent: number;
  clarificationsSent: number;
  pendingClarification: boolean;
}

interface Snapshot {
  eventId: string;
  status: string;
  capacity: number;
  headcount: number;
  guests: Guest[];
  dietary: Record<string, number>;
  noRequirement: number;
  needsAttention: { guestId: string; reason: string }[];
  outbox: { id: string; kind: string; guestId: string | null; subject: string }[];
}

/** The six lines, as written. Each one is held while its step runs. */
const SCRIPT = [
  'This company runs dinners. Every time, someone has to email the guests, chase the ones who go quiet, and count who’s actually coming. They get that count wrong about one dinner in three, and then they pay for food nobody eats.',
  'So you just give it the guest list. Eight people invited, but the room only fits six, and it tells you that straight away, before a single email goes out.',
  'Now, people don’t reply neatly. Someone says “maybe”. It won’t pretend that’s a yes. It asks them once, and if they still don’t say, it leaves them out.',
  'This button just skips time so you can see it work. It nudges the quiet ones twice, and then it stops bothering them.',
  'And here’s the final count. One line per guest, and the numbers actually add up.',
  'These three VIPs never replied. It doesn’t guess, it just tells you to go and ask them.',
];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function Demo() {
  const [step, setStep] = useState(-1);
  const [running, setRunning] = useState(false);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const uuid = useRef<string | null>(null);
  const eventId = useRef<string>('');
  const cancelled = useRef(false);
  const [countdown, setCountdown] = useState(0);
  const [musicOn, setMusicOn] = useState(true);
  const audio = useRef<HTMLAudioElement | null>(null);
  const ctx = useRef<AudioContext | null>(null);
  const bed = useRef<GainNode | null>(null);

  /**
   * The music is synthesised rather than a track, so nothing here is
   * anyone else's to license. Two detuned sine voices and a fifth, moving
   * slowly under a low shelf: a room tone, not a tune, and quiet enough
   * that a voice sits well above it.
   */
  function startMusic() {
    if (!musicOn || ctx.current) return;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;

    const c = new AC();
    const gain = c.createGain();
    gain.gain.value = 0;
    gain.connect(c.destination);

    const filter = c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 700;
    filter.connect(gain);

    for (const [hz, level] of [[110, 0.5], [110.4, 0.4], [164.8, 0.22], [220, 0.12]] as const) {
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = 'sine';
      osc.frequency.value = hz;
      g.gain.value = level;
      osc.connect(g).connect(filter);
      osc.start();
    }

    // A slow swell, so it never announces itself.
    const lfo = c.createOscillator();
    const lfoGain = c.createGain();
    lfo.frequency.value = 0.045;
    lfoGain.gain.value = 180;
    lfo.connect(lfoGain).connect(filter.frequency);
    lfo.start();

    gain.gain.linearRampToValueAtTime(0.035, c.currentTime + 4);
    ctx.current = c;
    bed.current = gain;
  }

  function stopMusic() {
    const c = ctx.current;
    const g = bed.current;
    if (!c || !g) return;
    g.gain.linearRampToValueAtTime(0, c.currentTime + 2.5);
    setTimeout(() => {
      void c.close();
      ctx.current = null;
      bed.current = null;
    }, 2800);
  }


  const refresh = useCallback(async () => {
    if (!uuid.current) return;
    const res = await fetch(`/api/events/${uuid.current}/dashboard`, { cache: 'no-store' });
    if (!res.ok) return;
    const d = await res.json();
    setSnap({
      eventId: d.event.eventId,
      status: d.event.status,
      capacity: d.event.capacity,
      headcount: d.totals.headcount,
      guests: d.guests,
      dietary: d.totals.dietary,
      noRequirement: d.totals.noRequirement ?? 0,
      needsAttention: d.totals.needsAttention ?? [],
      outbox: d.outbox.slice(0, 6),
    });
  }, []);

  useEffect(() => () => {
    cancelled.current = true;
    void ctx.current?.close();
  }, []);

  /**
   * Where each line begins in the recording, in seconds.
   *
   * Derived from the words themselves: each line gets a share of the 57
   * second voiceover proportional to its length. The audio is the clock,
   * not a timer, so the captions cannot drift away from the voice however
   * long a network call takes.
   */
  const CUES = [0, 15.19, 26.31, 36.69, 45.21, 50.77];

  const fired = useRef<Set<number>>(new Set());
  /**
   * Steps queue behind one another.
   *
   * The cues are close together and a round trip to the database crosses an
   * ocean, so without this the closing tick could overtake the second
   * reminder and the run would end showing one reminder instead of two.
   * The voice still sets when a step starts; this only stops two steps
   * being in flight at once.
   */
  const queue = useRef<Promise<void>>(Promise.resolve());

  /** The work that belongs to each line, run once as its cue passes. */
  const actionFor = useCallback(
    async (i: number) => {
      try {
        if (i === 1) {
          setNote('Uploading the guest list');
          eventId.current = `EV-DEMO-${Date.now().toString().slice(-6)}`;

          const file = await fetch('/demo-guests.xlsx').then((r) => r.blob());
          const form = new FormData();
          form.append('file', new File([file], 'guests.xlsx'));
          form.append('eventId', eventId.current);

          const up = await fetch('/api/events', { method: 'POST', body: form });
          const upJson = await up.json();
          if (!up.ok) throw new Error((upJson.problems ?? ['Upload failed'])[0]);

          uuid.current = upJson.eventUuid;
          eventId.current = upJson.eventId;
          setNote(upJson.warnings?.[0] ?? 'Parsed');
          await refresh();

          await fetch(`/api/events/${uuid.current}/start`, { method: 'POST' });
          setNote('Invitations sent');
          await refresh();
        }

        if (i === 2) {
          setNote('A guest replies: “maybe, let me check”');
          await fetch('/api/replies', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ eventId: uuid.current, guestId: 'G003', text: 'maybe, let me check' }),
          });
          await fetch('/api/replies', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              eventId: uuid.current,
              guestId: 'G001',
              text: 'Yes, bringing my wife. We are both vegetarian.',
            }),
          });
          await fetch('/api/tick', { method: 'POST' });
          setNote('Unclear, so it asks once');
          await refresh();
        }

        if (i === 3) {
          setNote('First reminder');
          await fetch(`/api/tick?advance=35&eventId=${eventId.current}`, { method: 'POST' });
          await refresh();
          await wait(2200);
          setNote('Second reminder, and it stops');
          await fetch(`/api/tick?advance=35&eventId=${eventId.current}`, { method: 'POST' });
          await refresh();
        }

        if (i === 4) {
          setNote('The window closes');
          await fetch(`/api/tick?advance=35&eventId=${eventId.current}`, { method: 'POST' });
          await refresh();
        }

        if (i === 5) setNote('Flagged for the host');
      } catch (err) {
        setProblem(err instanceof Error ? err.message : String(err));
      }
    },
    [refresh],
  );

  /** The voice drives everything: each cue fires as the audio reaches it. */
  function onTime() {
    const a = audio.current;
    if (!a) return;
    for (let i = CUES.length - 1; i >= 0; i--) {
      if (a.currentTime + 0.05 >= CUES[i]) {
        if (!fired.current.has(i)) {
          fired.current.add(i);
          setStep(i);
          queue.current = queue.current.then(() => actionFor(i));
        }
        break;
      }
    }
  }

  async function run() {
    setProblem(null);
    fired.current = new Set();
    setStep(-1);
    setSnap(null);
    uuid.current = null;
    setRunning(true);

    // Three seconds of nothing, so the capture has a clean lead-in.
    for (let n = 3; n > 0; n--) {
      setCountdown(n);
      await wait(1000);
      if (cancelled.current) return;
    }
    setCountdown(0);

    startMusic();

    const a = audio.current;
    if (a) {
      a.currentTime = 0;
      try {
        await a.play();
        return; // the audio clock takes over from here
      } catch {
        /* autoplay refused, or no file: fall through to the timer */
      }
    }

    // Without the recording, the same timeline runs on a plain timer.
    for (let i = 0; i < CUES.length; i++) {
      setStep(i);
      queue.current = queue.current.then(() => actionFor(i));
      const next = CUES[i + 1] ?? 57.07;
      await wait((next - CUES[i]) * 1000);
      if (cancelled.current) return;
    }
    finish();
  }

  function finish() {
    setRunning(false);
    setNote('Done');
    stopMusic();
  }

  const pct = snap ? Math.min(100, (snap.headcount / snap.capacity) * 100) : 0;
  const highlightVips = step === 5;

  return (
    <div className="demo">
      <audio
        ref={audio}
        src="/voiceover.m4a"
        preload="auto"
        onTimeUpdate={onTime}
        onEnded={finish}
      />

      <div className="demoStage">
        {/* ---- left: the guests -------------------------------------- */}
        <section className="demoPanel">
          <div className="spread">
            <h2 className="eyebrow">{snap ? `${snap.eventId} · guests` : 'Guest list'}</h2>
            {snap && (
              <span className="small muted">
                {snap.status === 'closed' ? 'Window closed' : snap.status === 'running' ? 'Window open' : 'Not started'}
              </span>
            )}
          </div>

          {!snap && <p className="muted small">Nothing uploaded yet.</p>}

          {snap && (
            <table className="demoTable">
              <tbody>
                {snap.guests.map((g) => (
                  <tr key={g.guestId} data-vip={highlightVips && g.vip && g.status === 'NO_REPLY' ? '' : undefined}>
                    <td className="mono muted">{g.guestId}</td>
                    <td>
                      {g.name} {g.vip && <span className="tag vip">VIP</span>}
                    </td>
                    <td>
                      <span className={`tag ${g.status}`}>
                        {g.pendingClarification && snap.status !== 'closed' ? 'ASKED' : g.status.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="num mono">{g.partySize || ''}</td>
                    <td className="num small muted">
                      {g.remindersSent ? `${g.remindersSent}r` : ''}
                      {g.clarificationsSent ? ` ${g.clarificationsSent}c` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        {/* ---- right: the number ------------------------------------- */}
        <section className="demoPanel">
          <h2 className="eyebrow">The number</h2>
          <div className="demoCount">
            {snap?.headcount ?? 0}
            <span className="muted"> / {snap?.capacity ?? 6}</span>
          </div>
          <div className={`meter${pct >= 100 ? ' full' : ''}`}>
            <span style={{ width: `${pct}%` }} />
          </div>
          <p className="small muted">seats committed</p>

          {snap && Object.keys(snap.dietary).length > 0 && (
            <>
              <h2 className="eyebrow" style={{ marginTop: '1.25rem' }}>
                Dietary
              </h2>
              {Object.entries(snap.dietary).map(([k, n]) => (
                <p key={k} className="small" style={{ margin: 0 }}>
                  {k} × {n}
                </p>
              ))}
              <p className="small muted" style={{ margin: 0 }}>
                No requirement × {snap.noRequirement}
              </p>
            </>
          )}

          {snap && snap.needsAttention.length > 0 && (
            <div className={`demoFlag${highlightVips ? ' on' : ''}`}>
              <h2 className="eyebrow" style={{ marginBottom: '0.35rem' }}>
                Needs a human
              </h2>
              {snap.needsAttention.map((n) => (
                <p key={n.guestId} className="small" style={{ margin: 0 }}>
                  <span className="tag vip">{n.guestId}</span> {n.reason}
                </p>
              ))}
            </div>
          )}

          <h2 className="eyebrow" style={{ marginTop: '1.25rem' }}>
            Outbox
          </h2>
          {!snap?.outbox.length && <p className="small muted">Nothing sent yet.</p>}
          {snap?.outbox.map((m) => (
            <p key={m.id} className="small demoMail">
              <span className="mono muted">{m.kind}</span> {m.guestId ?? 'host'}
            </p>
          ))}
        </section>
      </div>

      {/* ---- the caption ---------------------------------------------- */}
      <div className="demoCaption">
        <div className="demoCaptionInner">
          {countdown > 0 ? (
            <p className="demoCountdown" aria-hidden="true" key={countdown}>
              {countdown}
            </p>
          ) : step < 0 ? (
            <p className="demoLine muted">
              Press play. Your recorded voiceover drives the whole run, the captions follow it,
              and the app does the work for real. Nothing to click for the next minute.
            </p>
          ) : (
            <p className="demoLine" key={step}>
              {SCRIPT[step]}
            </p>
          )}

          <div className="demoControls" data-hidden={running ? '' : undefined}>
            {note && <span className="small muted demoNote">{note}</span>}
            <span className="demoDots" aria-hidden="true">
              {SCRIPT.map((_, i) => (
                <i key={i} data-on={i <= step ? '' : undefined} />
              ))}
            </span>
            <button
              className="secondary"
              onClick={() => setMusicOn((m) => !m)}
              aria-pressed={musicOn}
              disabled={running}
            >
              {musicOn ? 'Music on' : 'Music off'}
            </button>
            <button onClick={run} disabled={running}>
              {running ? 'Running' : step >= 0 ? 'Play again' : 'Play'}
            </button>
          </div>

          {problem && <p className="note bad small">{problem}</p>}
        </div>
      </div>
    </div>
  );
}
