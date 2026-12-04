// Demand-driven drawing for the HD-3D view: the decision "draw a frame now?" as a pure function (no DOM, no three.js).
// The 3D renderer samples what changed since its last draw and what is still animating; main.js's loop only draws when
// this says so. Nothing here imports the 3D code, so the 2D page can load it for free.

/**
 * @param {object} s
 * @param {boolean} s.hidden          tab hidden, or the office is not on screen: never draw
 * @param {boolean} s.dirty           something changed since the last draw (agent, state, pose, selection, bubble, resize, camera...)
 * @param {boolean} s.camMoving       the camera is still easing toward its goal
 * @param {number}  s.animPeriodMs    the shortest redraw period among things that are animating now (Infinity = nothing animates)
 * @param {number}  s.sinceLastMs     ms since the last draw
 * @returns {boolean}
 */
export function needsFrame({ hidden = false, dirty = false, camMoving = false, animPeriodMs = Infinity, sinceLastMs = Infinity } = {}) {
  if (hidden) return false;
  if (dirty || camMoving) return true;
  return Number.isFinite(animPeriodMs) && sinceLastMs >= animPeriodMs - 2;
}

/**
 * Is a point (normalised device coordinates, -1..1 across the canvas) close enough to the visible area for its figure to
 * be animated? `margin` leaves room for a figure whose centre is just outside the edge.
 */
export function onScreen(ndcX, ndcY, margin = 0.2) {
  return Math.abs(ndcX) <= 1 + margin && Math.abs(ndcY) <= 1 + margin;
}
