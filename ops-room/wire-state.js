// Pure rules for the height of the report panel under the office (drag its top edge). It holds the counts, Action required,
// Blockers, Important activity and the Wire's Technical activity list. No DOM here, so they are unit-tested in node
// (tests/ui-boss-requests.test.mjs). wire-panel.js is the DOM binding.

export const WIRE_MIN = 130;       // the counts, a little of the columns and the Technical activity line
export const WIRE_DEFAULT = 250;
export const STAGE_MIN = 160;      // the floor and its toggles keep at least this much

/** Tallest the panel may be: the window minus the header, the open Terminal panel and the minimum stage. Never below WIRE_MIN. */
export function wireMaxHeight(winH, { header = 0, terminal = 0, stageMin = STAGE_MIN, min = WIRE_MIN } = {}) {
  const room = Number.isFinite(winH) && winH > 0 ? Math.floor(winH - header - terminal - stageMin) : Infinity;
  return Math.max(min, room);
}

/** Height in px: a saved or dragged value clamped to [min, max]; junk falls back to the default. */
export function clampWireHeight(h, max = Infinity, { min = WIRE_MIN, def = WIRE_DEFAULT } = {}) {
  const n = Number(h);
  const base = Number.isFinite(n) && n > 0 ? n : def;
  return Math.min(Math.max(min, max), Math.max(min, Math.round(base)));
}
