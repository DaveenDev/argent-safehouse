// Primary navigation, pure rules (no DOM, tested in tests/nav-state.test.mjs). The view lives in the URL hash, so reload,
// back and forward keep it, and the query parameters (?view=, ?demo, ?stats, ?life) are never touched.

export const VIEWS = Object.freeze(['command', 'projects', 'missions', 'agents', 'inbox', 'settings']);
export const DEFAULT_VIEW = 'command';
export const VIEW_TITLES = Object.freeze({
  command: 'Command', projects: 'Projects', missions: 'Missions', agents: 'Agents', inbox: 'Inbox', settings: 'Settings',
});

export const isView = (v) => VIEWS.includes(v);
export const hashFor = (view) => `#${isView(view) ? view : DEFAULT_VIEW}`;

export const PROJECT_TABS = Object.freeze(['overview', 'board', 'missions', 'activity']);
// The same shape the Wire accepts for a project id (wire/board-routes.mjs): a plain folder name, never a path.
const PROJECT_ID_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9_-])?$/;
export const isProjectId = (id) => typeof id === 'string' && PROJECT_ID_RE.test(id) && !id.includes('..');

/** #projects/<id>[/<tab>]; the project list for an id that is not one. */
export function projectHash(id, tab = 'overview') {
  if (!isProjectId(id)) return '#projects';
  return `#projects/${id}/${PROJECT_TABS.includes(tab) ? tab : 'overview'}`;
}

const MISSION_ID_RE = /^M-\d{3,9}$/;

/** #missions/<project>/<M-NNN>; the mission list for anything that is not a project id and a mission id. */
export const missionHash = (project, id) => (isProjectId(project) && MISSION_ID_RE.test(id) ? `#missions/${project}/${id}` : '#missions');

/** Everything after the view in a hash. Only ids and words that pass the checks come out; the rest is dropped. */
function detailOfRoute(view, rest) {
  if (view === 'projects' && isProjectId(rest[0])) {
    return { project: rest[0], tab: PROJECT_TABS.includes(rest[1]) ? rest[1] : 'overview' };
  }
  if (view === 'missions') {
    if (isProjectId(rest[0]) && MISSION_ID_RE.test(rest[1] ?? '')) return { project: rest[0], mission: rest[1] };
    if (rest[0] === 'live') return { sub: 'live' };
  }
  return {};
}

/**
 * { view, ...detail } a URL hash means. No hash: Command. A hash whose first part is not a view (the "Skip to Ops Room"
 * link's #main, or junk) leaves the page where it is.
 */
export function parseRoute(hash, current = { view: DEFAULT_VIEW }) {
  const raw = String(hash ?? '').replace(/^#\/?/, '');
  if (!raw) return { view: DEFAULT_VIEW };
  const [head, ...rest] = raw.split('/');
  const view = head.toLowerCase();
  if (!isView(view)) return isView(current?.view) ? current : { view: DEFAULT_VIEW };
  return { view, ...detailOfRoute(view, rest) };
}

/** The view a URL hash means (see parseRoute). */
export const viewFromHash = (hash, current = DEFAULT_VIEW) => parseRoute(hash, { view: isView(current) ? current : DEFAULT_VIEW }).view;

/** The Inbox counter: '' when there is nothing (no badge), never wider than three characters. */
export function badgeText(n) {
  if (!Number.isInteger(n) || n <= 0) return '';
  return n > 99 ? '99+' : String(n);
}

/** The text of the link above the office on narrow screens; '' when nothing needs the boss (the link is hidden). */
export const needText = (n) => (Number.isInteger(n) && n > 0 ? `${n} ${n === 1 ? 'item needs' : 'items need'} you: open the Inbox` : '');

/** The accessible name of the Inbox link, which says the count in words. */
export const inboxLabel = (n) => (Number.isInteger(n) && n > 0 ? `Inbox, ${n} ${n === 1 ? 'item needs' : 'items need'} you` : 'Inbox');
