// Demand-driven drawing for the 2D office: "draw a frame now?" as pure functions (no DOM, no imports). The 2D page loads
// this file; it must stay apart from demand.js, which belongs to the HD-3D figure code that the 2D page never loads.

/** A quiet 2D office still redraws this often (the day/night tint, a bubble that just expired, the clock-driven bits). */
export const IDLE_REDRAW_MS = 1000;

/** States whose 2D sprite or desk effect moves by the clock (flicker, pulse, paddle swing). */
const MOVING_STATES = new Set(['typing', 'reading', 'play', 'clearance', 'shredding']);

/**
 * Is one 2D figure (an agent or an ambient resident) animating right now? `bubble` is what bubbleOf() says it shows.
 * Walking, leaving, fading, a moving state or a visible bubble all keep the office at full rate.
 */
export function figureAnimating(e, bubble = null) {
  return !!(e.walking || e.leaving || (e.alpha != null && e.alpha < 1) || MOVING_STATES.has(e.state) || bubble);
}

/**
 * @param {boolean} s.dirty        something changed since the last draw (event, hover, selection, resize, back on screen)
 * @param {boolean} s.busy         something in the office moves by the clock now (see figureAnimating)
 * @param {number}  s.sinceLastMs  ms since the last draw
 */
export function needs2dFrame({ dirty = false, busy = false, sinceLastMs = Infinity } = {}) {
  return dirty || busy || sinceLastMs >= IDLE_REDRAW_MS - 2;
}
