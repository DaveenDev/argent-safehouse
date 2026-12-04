// Pure helpers for the right-hand panel (Comms Hub / Roster / Activity tabs, resizable width) and for which
// terminals may stream. No DOM here, so they are unit-tested in node (tests/side-state.test.mjs).
// ARG-083: the Briefing is a pop-up now (briefing-dialog.js), not a side tab; Comms Hub (id "chat") is the default.

export const SIDE_TABS = ['chat', 'roster', 'activity'];
export const SIDE_MIN = 320;
export const SIDE_DEFAULT = 420;
export const SIDE_MAX_FRAC = 0.6;

/** Panel width in px: a saved or dragged value, clamped to [320, 60% of the window]; junk falls back to 420. */
export function clampPanelWidth(w, winW, { min = SIDE_MIN, def = SIDE_DEFAULT, maxFrac = SIDE_MAX_FRAC } = {}) {
  const cap = Number.isFinite(winW) && winW > 0 ? Math.max(min, Math.floor(winW * maxFrac)) : Infinity;
  const n = Number(w);
  const base = Number.isFinite(n) && n > 0 ? n : def;
  return Math.min(cap, Math.max(min, Math.round(base)));
}

/** A remembered tab name, or the default (the first tab, Comms Hub) when it is missing or unknown (an old "briefing" too). */
export function normalizeTab(v, tabs = SIDE_TABS) { return tabs.includes(v) ? v : tabs[0]; }

/** Arrow-key navigation for a tab strip: the tab to go to, or null when the key is not a tab key. */
export function nextTab(current, key, tabs = SIDE_TABS) {
  const n = tabs.length, i = tabs.indexOf(current);
  if (!n) return null;
  if (key === 'Home') return tabs[0];
  if (key === 'End') return tabs[n - 1];
  if (key === 'ArrowRight') return tabs[(i + 1) % n];
  if (key === 'ArrowLeft') return tabs[(i - 1 + n) % n];
  return null;
}

/** localStorage booleans are stored as '1' / '0'; anything else means "use the default". */
export function flag(v, def) { return v === '1' ? true : v === '0' ? false : def; }

/** The shell tab to show: the current one while it still exists, else the first shell, else none. */
export function pickActiveShell(ids, active) { return ids.includes(active) ? active : (ids[0] ?? null); }

/**
 * Which terminals may stream right now (the rule: only a terminal on screen streams).
 * The selected project Handler streams while the Chat tab is selected or the panel is away (its own screen);
 * a shell while the Terminal panel is open and its tab is selected.
 */
export function wantedViews({ enabled, dead, sideTab, termOpen, activeShell, selectedHandler = null, panelAway = false }) {
  if (!enabled || dead) return [];
  const out = [];
  if (selectedHandler && (sideTab === 'chat' || panelAway)) out.push(selectedHandler);
  if (termOpen && activeShell) out.push(activeShell);
  return out;
}

/** "#rgb", "#rrggbb", "rgb(r, g, b)" or "rgba(r, g, b, x)" -> "rgba(r, g, b, a)". Anything else is returned unchanged (never NaN). */
export function toRgba(color, a) {
  const c = String(color ?? '').trim();
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c);
  if (m) {
    let h = m[1];
    if (h.length === 3) h = [...h].map((x) => x + x).join('');
    const n = parseInt(h.slice(0, 6), 16);
    return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
  m = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/i.exec(c);
  return m ? `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${a})` : c;
}

/** After POST /console/shutdown: only a dropped connection (TypeError, the Wire exited) counts as stopped; an HTTP error means it did not. */
export const wireStopped = (err) => !err || err instanceof TypeError;

/** A paste shortcut: Ctrl+V, Ctrl+Shift+V, Shift+Insert (the physical V key counts on any layout; AltGr and Cmd do not).
 *  The terminal's key handler must let these through: xterm otherwise sends ^V to the process and cancels the browser's paste. */
export const isPasteKey = (ev) => {
  if (ev.altKey || ev.metaKey) return false;
  if (ev.ctrlKey) return ev.key?.toLowerCase() === 'v' || ev.code === 'KeyV';
  return !!ev.shiftKey && ev.key === 'Insert';
};

/**
 * For one terminal's key handler. A held Enter or Space whose first press happened outside the terminal (on the button that
 * moved focus into it) must not repeat into it: it could answer a permission dialog. drop(ev) is true for such a repeat.
 * reset() when the terminal loses focus.
 */
export function carriedKeys() {
  const pressed = new Set();      // keys whose first press the terminal itself saw
  return {
    drop(ev) {
      if (ev.key !== 'Enter' && ev.key !== ' ') return false;
      if (ev.type === 'keyup') { pressed.delete(ev.key); return false; }
      if (ev.type === 'keypress') return !pressed.has(ev.key);   // a keypress with no keydown seen here is the first press of a key that began outside
      if (ev.repeat) return !pressed.has(ev.key);
      if (ev.type === 'keydown') pressed.add(ev.key);
      return false;
    },
    reset: () => pressed.clear(),
  };
}

/** Shell tabs that were in `before` and are gone from `after` (closed by the user, or evicted). -> [{ id, title }] */
export function removedTabs(before, after, hadList) {
  if (!hadList) return [];
  return before.filter((o) => o.kind === 'shell' && !after.some((t) => t.id === o.id)).map((o) => ({ id: o.id, title: o.title }));
}

/** Shell tabs that finished between two tab lists: they were running, or are new since the first list arrived.
 *  `hadList` is false for the first list ever seen: tabs that already existed then are old news. -> [{ id, title, code }] */
export function exitedTabs(before, after, hadList) {
  if (!hadList) return [];
  const out = [];
  for (const t of after) {
    if (t.kind !== 'shell' || t.status !== 'exited') continue;
    const old = before.find((o) => o.id === t.id);
    if (old && old.status !== 'running') continue;
    out.push({ id: t.id, title: t.title, code: t.exitCode });
  }
  return out;
}
