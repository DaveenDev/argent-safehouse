// Pure rules for the Comms Hub's stacked session tabs (ARG-083). No DOM: unit-tested in node (tests/session-stack.test.mjs).
// A session tab is "open" (shown in the stack) when the boss opened it in this page load, or when its Handler runs and the
// boss has not closed its tab. A Handler that is not running starts closed: + Add (New session, Resume, Closed tabs) opens it.
// Closing a tab only hides it; it never stops a Handler.

const ids = (tabs) => (Array.isArray(tabs) ? tabs.filter((t) => t && typeof t.id === 'string').map((t) => t.id) : []);

/**
 * The remembered key of a closed tab: its project folder, normalised (slashes, no trailing slash, lower case: Windows paths
 * ignore case). Wire tab ids (handler-N) can renumber after a Wire restart, so they are never the key (ARG-083 review).
 * '' when the tab has no folder: such a tab cannot be remembered as closed.
 */
export function closedKey(project) {
  if (typeof project !== 'string') return '';
  return project.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/**
 * Which session tabs are open. `tabs`: the Wire's Handler tabs ({ id, status, project }), in order. `opened`: ids opened in
 * this page load (a Set or array). `closed`: folder keys the boss closed (closedKey, remembered).
 * -> { open: [ids in tab order], opened: [ids] }
 * `opened` comes back pruned to tabs that still exist, with every running, not-closed tab added: a tab that was on screen
 * stays there when its Handler stops, until the boss closes it.
 */
export function stackTabs({ tabs, opened = [], closed = [] } = {}) {
  const list = Array.isArray(tabs) ? tabs.filter((t) => t && typeof t.id === 'string') : [];
  const all = ids(list);
  const shut = new Set(closed);
  const isShut = (t) => { const k = closedKey(t.project); return !!k && shut.has(k); };
  const keep = new Set([...opened].filter((id) => all.includes(id)));
  for (const t of list) if (t.status === 'running' && !isShut(t)) keep.add(t.id);
  for (const t of list) if (isShut(t)) keep.delete(t.id);
  const open = all.filter((id) => keep.has(id));
  return { open, opened: open };
}

/** The active tab: the selected one while it is open, else the first open tab, else none. */
export function pickActive(open, selected) {
  const list = Array.isArray(open) ? open : [];
  return list.includes(selected) ? selected : (list[0] ?? null);
}

/** The tab that becomes active when `id` is closed: the next one, else the previous one, else none. */
export function afterClose(open, id) {
  const list = Array.isArray(open) ? open : [];
  const i = list.indexOf(id);
  if (i < 0) return list[0] ?? null;
  return list[i + 1] ?? list[i - 1] ?? null;
}

/** Flex order of each spine and of the expanded pane, so the pane sits right after the active spine. -> { spines: Map, main } */
export function stackOrder(open, active) {
  const list = Array.isArray(open) ? open : [];
  const a = Math.max(0, list.indexOf(active));
  return { spines: new Map(list.map((id, i) => [id, i * 2])), main: a * 2 + 1 };
}

/** The remembered closed list from localStorage: an array of folder keys, junk dropped (non-strings, empty, over 400
 *  characters, control characters, and old handler-N ids from before the review), at most 50. Keys are re-normalised. */
export function parseClosed(raw) {
  try {
    const v = JSON.parse(raw ?? '[]');
    if (!Array.isArray(v)) return [];
    const keys = v.filter((x) => typeof x === 'string' && /^[^\u0000-\u001f\u007f]{1,400}$/.test(x) && !/^handler-[\w-]*$/.test(x)).map(closedKey).filter(Boolean);
    return [...new Set(keys)].slice(0, 50);
  } catch { return []; }
}
