// Pure helpers for the project Handlers (one Claude Code session per project folder). No DOM: unit-tested in node.
import { isDone } from './issues-state.js';

const NAME_MAX = 60;
const CAP = 4;

const valid = (list) => (Array.isArray(list) ? list.filter((t) => t && typeof t === 'object') : []);

/** The project name from a folder path: its last segment, at most 60 chars; '' for anything that is not a usable path. Never throws. */
export function projectName(folder) {
  if (typeof folder !== 'string') return '';
  const seg = folder.split(/[\\/]+/).filter(Boolean).pop() ?? '';
  return seg.slice(0, NAME_MAX);
}

/** How many Handler tabs are running. */
export function runningCount(tabs) {
  return valid(tabs).filter((t) => t.status === 'running').length;
}

/** May another Handler start? At most `cap` (4) run at once. */
export function canStart(tabs, cap = CAP) { return runningCount(tabs) < cap; }

/** The selected project tab: the current one while it exists, else the first running, else the first, else null. */
export function pickSelected(tabs, current) {
  const list = valid(tabs);
  if (current && list.some((t) => t.tab === current)) return current;
  return (list.find((t) => t.status === 'running') ?? list[0])?.tab ?? null;
}

/** Pending issues per project tab: Map<tabId, count>. Issues whose session has no tab are ignored. */
export function issueBadges(issues, sessionTab) {
  const out = new Map();
  if (!Array.isArray(issues) || !sessionTab) return out;
  for (const i of issues) {
    if (!i || isDone(i.status)) continue;
    const tab = sessionTab.get(i.session);
    if (tab) out.set(tab, (out.get(tab) ?? 0) + 1);
  }
  return out;
}

/** "just now", "5 min ago", "3 h ago", "2 d ago"; '' when the timestamp is not a number. */
export function timeAgo(ts, now = Date.now()) {
  if (ts == null || ts === '' || typeof ts === 'boolean') return '';
  const t = Number(ts), n = Number(now);
  if (!Number.isFinite(t) || !Number.isFinite(n)) return '';
  const s = Math.max(0, Math.floor((n - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

const sameKey = (p) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/**
 * The Resume list: recent sessions ([{ sessionId, folder, lastActive }]) joined with the open project tabs.
 * -> [{ sessionId, short, name, folder, ago, tab, open, live }]; `open`: that folder already has a project tab,
 * `live`: it is also running (so the session may be live in another window: warn before resuming).
 */
export function resumeEntries({ recents, tabs, now = Date.now() } = {}) {
  const open = valid(tabs);
  return valid(recents)
    .filter((r) => typeof r.sessionId === 'string' && r.sessionId && typeof r.folder === 'string' && r.folder)
    .map((r) => {
      const tab = open.find((t) => sameKey(t.project) === sameKey(r.folder));
      return {
        sessionId: r.sessionId, short: r.sessionId.slice(0, 8), name: projectName(r.folder) || r.folder, folder: r.folder,
        ago: timeAgo(r.lastActive, now), tab: tab?.id ?? null, open: !!tab, live: tab?.status === 'running',
      };
    });
}

/**
 * The New session pop-up's list: recent folders ([{ folder, lastActive }]) joined with the open project tabs.
 * -> [{ folder, name, ago, tab, open, live }], at most 12, order kept; `open`: already a project tab, `live`: also running.
 */
export function folderEntries({ folders, tabs, now = Date.now() } = {}) {
  const open = valid(tabs);
  return valid(folders)
    .filter((f) => typeof f.folder === 'string' && f.folder)
    .slice(0, 12)
    .map((f) => {
      const tab = open.find((t) => sameKey(t.project) === sameKey(f.folder));
      return { folder: f.folder, name: projectName(f.folder) || f.folder, ago: timeAgo(f.lastActive, now), tab: tab?.id ?? null, open: !!tab, live: tab?.status === 'running' };
    });
}

/** The command for a machine where `argent` is not on PATH: node "<app>\bin\argent.mjs" ('' when the Wire did not say where the app is). */
export function fallbackCommand(appRoot) {
  if (typeof appRoot !== 'string' || !appRoot.trim()) return '';
  const sep = appRoot.includes('\\') ? '\\' : '/';
  return `node "${appRoot.replace(/[\\/]+$/, '')}${sep}bin${sep}argent.mjs"`;
}

/**
 * What the project switcher draws. `tabs` are the Wire's Handler tabs ({ id, project, status, missing }),
 * `working` is a Map (or plain object) of tab id -> pending issue count (the badge).
 * -> { items: [{ id, name, folder, status, running, badge, missing, selected }], runningText: "2 of 4 running" }
 * Badges are counted per tab id, so two projects with the same folder name never share a count.
 */
export function projectBarState({ tabs, selected, working } = {}) {
  const count = (id) => {
    const v = working instanceof Map ? working.get(id) : working && typeof working === 'object' ? working[id] : 0;
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
  };
  const list = valid(tabs).filter((t) => typeof t.id === 'string');
  return {
    items: list.map((t) => ({
      id: t.id,
      name: projectName(t.project) || t.id,
      folder: typeof t.project === 'string' ? t.project : '',
      status: typeof t.status === 'string' ? t.status : 'stopped',
      running: t.status === 'running',
      badge: count(t.id),
      missing: !!t.missing,
      selected: t.id === selected,
    })),
    runningText: `${runningCount(list)} of ${CAP} running`,
  };
}
