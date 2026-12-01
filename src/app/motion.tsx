'use client';

/**
 * The two pieces of JavaScript the motion system needs.
 *
 * The reference site animates with CSS transitions alone and uses script
 * only to flip a data attribute when something scrolls into view. Doing the
 * same keeps the work on the compositor, keeps the bundle empty of animation
 * libraries, and means the whole system degrades to "everything is visible"
 * the moment either scripting or motion is unavailable.
 */
import { useEffect, useRef, useState } from 'react';

/**
 * Marks an element shown the first time it enters the viewport, and then
 * stops watching it. Reveals never reverse: a row that fades out because the
 * reader scrolled back up would be an irritation, not a flourish.
 */
export function useReveal<T extends HTMLElement>() {
  const io = useRef<IntersectionObserver | null>(null);

  useEffect(() => () => io.current?.disconnect(), []);

  // A callback ref, not useRef + useEffect([]): these panels render only
  // once the dashboard has loaded its data, so an effect that runs on mount
  // finds nothing to observe and the content stays hidden for ever. That is
  // the failure mode where a reveal costs a reader the page.
  return (el: T | null) => {
    if (!el || el.hasAttribute('data-shown')) return;

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced || typeof IntersectionObserver === 'undefined') {
      el.setAttribute('data-shown', '');
      return;
    }

    if (!io.current) {
      io.current = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            e.target.setAttribute('data-shown', '');
            io.current?.unobserve(e.target);
          }
        },
        // Start a little before the edge, so a panel is already settling by
        // the time it is properly in view.
        { rootMargin: '0px 0px -8% 0px', threshold: 0.05 },
      );
    }

    io.current.observe(el);

    // A belt-and-braces timer: if the observer never fires for any reason —
    // an odd scroll container, a browser quirk — the content appears anyway.
    window.setTimeout(() => el.setAttribute('data-shown', ''), 2000);
  };
}

/* ------------------------------------------------------------------ */

/** One split-flap digit: the old face falls, the new face lands. */
function Digit({ value }: { value: string }) {
  const [shown, setShown] = useState(value);
  const [previous, setPrevious] = useState<string | null>(null);

  useEffect(() => {
    if (value === shown) return;
    setPrevious(shown);
    setShown(value);
    const t = setTimeout(() => setPrevious(null), 460);
    return () => clearTimeout(t);
  }, [value, shown]);

  return (
    <span className="digit" {...(previous !== null ? { 'data-flipping': '' } : {})}>
      {previous !== null && (
        <span className="digit-out" aria-hidden="true">
          {previous}
        </span>
      )}
      <span className={previous !== null ? 'digit-in' : undefined}>{shown}</span>
    </span>
  );
}

/**
 * A number that flips like a departures board when it changes.
 *
 * The digits are decoration, so they are hidden from assistive technology
 * and the plain number is announced instead — politely, because a headcount
 * ticking upward should not interrupt someone mid-sentence.
 */
export function Odometer({ value, label }: { value: number; label?: string }) {
  const chars = String(value).split('');

  return (
    <span className="odometer">
      <span className="visually-hidden" aria-live="polite">
        {label ? `${label}: ${value}` : value}
      </span>
      <span aria-hidden="true" style={{ display: 'inline-flex', gap: '0.06em' }}>
        {chars.map((c, i) => (
          <Digit key={`${chars.length}-${i}`} value={c} />
        ))}
      </span>
    </span>
  );
}
