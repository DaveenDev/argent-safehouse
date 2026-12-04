// Which office view is shown: 2D, 3D (the diorama with the 2D pixel agents as sprites) or HD-3D (the same layout with a
// detailed scene and low-poly figures). Pure functions, no DOM, no imports: main.js drives the switch, Node tests check it.
// The 2D page loads this tiny module and nothing else of the 3D code.

/** The three views, in the order of the switcher. */
export const VIEWS = Object.freeze(['2d', '3d', 'hd3d']);
export const VIEW_LABELS = Object.freeze({ '2d': '2D', '3d': '3D', hd3d: 'HD-3D' });
/** localStorage key (unchanged from before HD-3D existed: a stored '2d' or '3d' keeps its meaning). */
export const STORAGE_KEY = 'argent.view';
/** HD-3D opens first. A stored '2d' or '3d' and ?view= still win (resolveView); a failed HD-3D load falls back to 2D. */
export const DEFAULT_VIEW = 'hd3d';

const ALIASES = Object.freeze({ hd: 'hd3d', 'hd-3d': 'hd3d' });

/** A known view name (or an accepted alias such as 'hd'), else null. */
export function parseView(v) {
  const s = String(v ?? '').trim().toLowerCase();
  const m = ALIASES[s] ?? s;
  return VIEWS.includes(m) ? m : null;
}

/**
 * The view to open with: ?view= wins, then the stored value, then the default. Unknown values are ignored (so
 * ?view=tactical, which opens the Tactical Operations Room, does not change the view). A stored '3d' means the sprite 3D.
 */
export function resolveView(query, stored) {
  return parseView(query) ?? parseView(stored) ?? DEFAULT_VIEW;
}

/** The renderer detail a view needs: null for 2D (no 3D code at all), 'standard' for 3D, 'hd' for HD-3D. */
export function detailOf(mode) {
  return mode === 'hd3d' ? 'hd' : mode === '3d' ? 'standard' : null;
}

/**
 * How the Tactical Operations Room draws its agents for an office view: 'hd' (low-poly operative figures) in HD-3D, else
 * 'standard' (the pixel sprites, exactly as before). Unlike detailOf it is never null: the room is 3D in every view.
 */
export function tacticalDetail(mode) { return parseView(mode) === 'hd3d' ? 'hd' : 'standard'; }

/** The view name of a renderer detail (for the stats line and the canvas description). */
export function viewOfDetail(detail) {
  return detail === 'hd' ? 'hd3d' : detail === 'standard' ? '3d' : '2d';
}

/**
 * What switching to `target` needs, given the detail of the 3D renderer that is alive now (null when none):
 *   dispose: free the live 3D renderer first (it is for another detail, or the target is 2D)
 *   create:  build a new 3D renderer for the target's detail
 * Only one 3D renderer is ever alive: a switch between 3D and HD-3D disposes before it creates.
 */
export function planSwitch(target, liveDetail = null) {
  const mode = parseView(target) ?? DEFAULT_VIEW;
  const detail = detailOf(mode);
  if (!detail) return { mode, detail, dispose: liveDetail != null, create: false };
  if (liveDetail === detail) return { mode, detail, dispose: false, create: false };
  return { mode, detail, dispose: liveDetail != null, create: true };
}

/** After a WebGL or module load failure in either 3D view the office falls back to 2D (and remembers it). */
export function viewAfterFailure() { return '2d'; }
