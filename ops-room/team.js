// The boss's team: a fixed default of four plus whatever codenames were added by hand. Pure module (no DOM).
// Both rooms read the same list: the Tactical @mention suggestions and the Office roster's standby rows.
// The page works without storage: every storage call is guarded and tests pass a Map-backed store.

export const TEAM_KEY = 'argent.team';
export const DEFAULT_TEAM = Object.freeze(['handler', 'forger', 'sweeper', 'chameleon']);
/** Codenames offered in the "Add agent" menu (the defaults are already on the team, so they are not listed). */
export const KNOWN_CODENAMES = Object.freeze(['cartographer', 'tracker', 'counterintel', 'projectionist', 'case-officer']);
export const MAX_ADDED = 24;
/** Built-in / generic agent types: shown while live, never auto-joined to the team. */
export const GENERIC = Object.freeze(['general-purpose', 'operative', 'explore', 'plan', 'claude', 'claude-code-guide', 'statusline-setup']);
export const DISMISSED_KEY = 'argent.team.dismissed';

/** Plain-words roles for newcomers (from dossier/roster.md). installed: false = no agent file ships with the Safehouse yet. */
export const AGENT_INFO = Object.freeze({
  handler: { name: 'Handler', does: 'The lead. Plans the work, splits it into missions and hands them to the other agents.', writesCode: 'small', installed: true },
  forger: { name: 'Forger', does: 'Builds features and fixes bugs, always on its own branch in a separate copy of the project.', writesCode: true, installed: true },
  sweeper: { name: 'Sweeper', does: 'Runs the tests and checks nothing broke after a change. Never edits source.', writesCode: false, installed: true },
  chameleon: { name: 'Chameleon', does: 'Designs and builds the look of the app: layout, colors, accessibility. Touches UI files only.', writesCode: 'ui', installed: true },
  projectionist: { name: 'Projectionist', does: 'Builds cinematic websites: story, storyboard, scroll and motion, then audits them. Used only when a cinematic website is asked for.', writesCode: 'ui', installed: true },
  cartographer: { name: 'Cartographer', does: 'Maps an unfamiliar codebase and answers "where is X / how does Y work".', writesCode: false, installed: true },
  tracker: { name: 'Tracker', does: 'Reproduces a bug and finds its root cause; hands the fix to Forger.', writesCode: false, installed: true },
  counterintel: { name: 'Counterintel', does: 'Reviews changes for bugs and security issues before a merge.', writesCode: false, installed: true },
  'case-officer': { name: 'Case Officer', does: 'Keeps the mission files: tasks, checkpoints, blockers and handoffs. Writes mission files and board status only.', writesCode: 'missions', installed: true },
  architect: { name: 'Architect', does: 'Plans a feature, splits it into missions and picks the approach. Writes plans only.', writesCode: 'plans', installed: false },
  quartermaster: { name: 'Quartermaster', does: 'Handles data: schemas, migrations, queries and seed data.', writesCode: 'db', installed: false },
  fixer: { name: 'Fixer', does: 'Handles DevOps: CI/CD, Docker, environments and build problems.', writesCode: 'config', installed: false },
  informant: { name: 'Informant', does: 'Looks up library docs, APIs and versions on the web.', writesCode: false, installed: false },
  archivist: { name: 'Archivist', does: 'Keeps docs, README and changelog tidy. Writes docs only.', writesCode: 'docs', installed: false },
  courier: { name: 'Courier', does: 'Releases and deploys. Always needs your Clearance first.', writesCode: false, installed: false },
});
/** Codenames from the "Later" list in roster.md: offered, but they need an agent file before they can be spawned. */
export const LATER_CODENAMES = Object.freeze(['architect', 'quartermaster', 'fixer', 'informant', 'archivist', 'courier']);
export const infoOf = (key) => (typeof key === 'string' && Object.hasOwn(AGENT_INFO, key) ? AGENT_INFO[key] : null);
/** What an agent may change: true = any code, false = nothing, or a scope key below. */
const ACCESS = { missions: 'Mission files only', small: 'Small edits only', ui: 'UI files only', plans: 'Plans only', db: 'Database files only', config: 'Config files only', docs: 'Docs only' };
export const accessLabel = (info) => (info.writesCode === true ? 'Writes code' : info.writesCode ? (ACCESS[info.writesCode] ?? 'Limited edits') : 'Read-only');
/** One line for a tooltip: "Tracker: Reproduces... (Read-only)"; '' for unknown keys. */
export function describe(key) {
  const i = infoOf(key);
  return i ? `${i.name}: ${i.does} (${accessLabel(i)})` : '';
}

const VALID =/^[a-z0-9-]{1,32}$/;

/** A clean codename ("  Tracker " -> "tracker") or null when it is not [a-z0-9-]{1,32}. */
export function normalizeCodename(raw) {
  if (typeof raw !== 'string') return null;
  const k = raw.trim().replace(/^@/, '').toLowerCase();
  return VALID.test(k) ? k : null;
}

/** Added codenames only: valid, de-duplicated, never a default, capped. Anything else in the input is dropped. */
export function normalizeAdded(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const k = normalizeCodename(raw);
    if (k && !DEFAULT_TEAM.includes(k) && !out.includes(k)) out.push(k);
    if (out.length >= MAX_ADDED) break;
  }
  return out;
}

/** The effective team: the defaults, then the added ones in the order they were added. */
export const teamOf = (added) => [...DEFAULT_TEAM, ...normalizeAdded(added)];

/** Known codenames not on the team yet, for the menu. */
export const menuOptions = (added) => KNOWN_CODENAMES.filter((k) => !teamOf(added).includes(k));

/** A store with get(key)/set(key, value) over localStorage; every call is guarded. */
export function localStore() {
  return {
    get(k) { try { return globalThis.localStorage?.getItem(k) ?? null; } catch { return null; } },
    set(k, v) { try { globalThis.localStorage?.setItem(k, v); } catch { /* no storage: fine */ } },
  };
}

/** Keys the boss removed: valid, de-duplicated, capped (oldest dropped). Auto-join never re-adds them. */
export function normalizeDismissed(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const k = normalizeCodename(raw);
    if (k && !DEFAULT_TEAM.includes(k) && !out.includes(k)) out.push(k);
  }
  return out.slice(-MAX_DISMISSED);   // keep the newest 64 removals so storage cannot grow without bound
}
export const MAX_DISMISSED = 64;
export function loadDismissed(store) {
  try { return normalizeDismissed(JSON.parse(store?.get(DISMISSED_KEY) ?? '[]')); } catch { return []; }
}
export function saveDismissed(store, list) {
  try { store?.set(DISMISSED_KEY, JSON.stringify(normalizeDismissed(list))); } catch { /* ignore */ }
}

/** Stored entries: plain strings (legacy, treated as manual) or { key, source }. Returns clean [{ key, source }]. */
export function normalizeEntries(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const isObj = raw && typeof raw === 'object';
    const key = normalizeCodename(isObj ? raw.key : raw);
    if (!key || DEFAULT_TEAM.includes(key) || out.some((e) => e.key === key)) continue;
    out.push({ key, source: isObj && raw.source === 'spawned' ? 'spawned' : 'manual' });
    if (out.length >= MAX_ADDED) break;
  }
  return out;
}

export function loadEntries(store) {
  try { return normalizeEntries(JSON.parse(store?.get(TEAM_KEY) ?? '[]')); } catch { return []; }
}

export function saveEntries(store, entries) {
  try { store?.set(TEAM_KEY, JSON.stringify(normalizeEntries(entries))); } catch { /* ignore */ }
}

export const loadAdded = (store) => loadEntries(store).map((e) => e.key);
export const saveAdded = (store, added) => saveEntries(store, normalizeAdded(added).map((key) => ({ key, source: 'manual' })));

/** The added entries held in memory and mirrored to the store. add() returns { ok, key?, error? }. */
export class Team {
  constructor(store = null) { this.store = store; this.entries = loadEntries(store); this.dismissed = loadDismissed(store); this.listeners = new Set(); this.seen = new Set(); }
  get added() { return this.entries.map((e) => e.key); }
  get keys() { return teamOf(this.added); }
  sourceOf(key) { return this.entries.find((e) => e.key === key)?.source ?? null; }
  onChange(fn) { this.listeners.add(fn); }
  #commit() { saveEntries(this.store, this.entries); saveDismissed(this.store, this.dismissed); for (const fn of this.listeners) fn(); }
  add(raw) {
    const key = normalizeCodename(raw);
    if (!key) return { ok: false, error: 'Use 1 to 32 characters: a-z, 0-9 and -' };
    const e = this.entries.find((x) => x.key === key);
    const clear = () => { this.dismissed = this.dismissed.filter((k) => k !== key); };   // a successful manual add clears a dismissal
    if (e && e.source === 'spawned') { e.source = 'manual'; clear(); this.#commit(); return { ok: true, key }; }   // the boss claims it: one entry
    if (this.keys.includes(key)) return { ok: false, error: `${key} is already on the team` };
    if (this.entries.length >= MAX_ADDED) return { ok: false, error: 'The team is full' };
    this.entries = [...this.entries, { key, source: 'manual' }];
    clear();
    this.#commit();
    return { ok: true, key };
  }
  /** A live operative the Handler delegated to. Once per key per page; no-op when already on the team or the team is full. */
  autoJoin(type) {
    const key = normalizeCodename(keyOfType(type));
    if (!key || GENERIC.includes(key) || this.seen.has(key) || this.dismissed.includes(key)) return false;
    if (this.entries.length >= MAX_ADDED && !this.keys.includes(key)) return false;   // full: not seen yet, may join once a slot frees
    this.seen.add(key);
    if (this.keys.includes(key)) return false;
    this.entries = [...this.entries, { key, source: 'spawned' }];
    this.#commit();
    return true;
  }
  remove(raw) {
    const key = normalizeCodename(raw);
    if (!key || !this.entries.some((e) => e.key === key)) return false;   // defaults cannot be removed
    this.entries = this.entries.filter((e) => e.key !== key);
    this.dismissed = normalizeDismissed([...this.dismissed, key]);
    this.#commit();
    return true;
  }
}

/** The key of an operative type as it is written in @mentions and agent files ("pkg:Forger" -> "forger"). */
export const keyOfType = (type) => String(type || 'operative').split(':').pop().toLowerCase().replace(/[^\w-]/g, '-');

/** The one key for a live entity (Tactical and Office both use it): its type, else its name. */
export const keyOfEntity = (e) => keyOfType(e?.type || e?.name);

/** Team members with no live operative: the standby rows. `liveTypes` are the types of the live entities (Handler = 'handler'). */
export function standbyKeys(team, liveTypes) {
  const live = new Set([...liveTypes].map(keyOfType));
  return team.filter((k) => !live.has(k));
}
