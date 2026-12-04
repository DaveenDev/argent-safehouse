// prefers-reduced-motion for the canvas code (CSS animations are handled in style.css). Read live: the user can flip it any time.
let mql = null;

export function reducedMotion() {
  try { mql ??= globalThis.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null; } catch { mql = null; }
  return !!mql?.matches;
}

/** A pulse in 0..1 that holds at `still` (default 1) under reduced motion. Pure given `calm`. */
export const pulse = (t, rate, calm, still = 1) => (calm ? still : 0.5 + 0.5 * Math.sin(t * rate));

/** Fast on/off flicker (typing screens, hands): steady under reduced motion. `phase` offsets agents from each other. */
export const flicker = (t, rate, phase, calm) => (calm ? true : Math.sin(t * rate + phase) > 0);
