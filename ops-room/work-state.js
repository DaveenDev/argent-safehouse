// Work drawer state: PURE helpers (no DOM, no fetch). Everything here takes the Wire's JSON (untrusted text: this file only
// sorts and labels it, work-ui.js puts it on the page with textContent).
import { projectName } from './projects-state.js';

/** Display order of the task sections. `open` = expanded by default; `empty` sections are hidden by groupTasks. */
export const SECTIONS = Object.freeze([
  { key: 'active', label: 'Active', statuses: ['ACTIVE'], open: true },
  { key: 'review', label: 'Review ready', statuses: ['REVIEW_READY'], open: true },
  { key: 'blocked', label: 'Blocked', statuses: ['BLOCKED'], open: true },
  { key: 'pending', label: 'Pending', statuses: ['PAUSED', 'PLANNED'], open: true },
  { key: 'completed', label: 'Completed', statuses: ['MERGED', 'ABANDONED', 'SUPERSEDED'], open: false },
  { key: 'other', label: 'Other', statuses: [], open: true },
]);

export const STATUS_LABEL = Object.freeze({
  ACTIVE: 'Active', PAUSED: 'Paused', PLANNED: 'Planned', REVIEW_READY: 'Review ready', BLOCKED: 'Blocked',
  MERGED: 'Merged', ABANDONED: 'Abandoned', SUPERSEDED: 'Superseded',
});
export const statusLabel = (s) => (Object.hasOwn(STATUS_LABEL, s) ? STATUS_LABEL[s] : typeof s === 'string' && s ? s : 'Unknown');

const ts = (t) => { const n = Date.parse(t?.updatedAt ?? ''); return Number.isFinite(n) ? n : 0; };

/** Newest update first; ties by id so the order is stable between polls. */
export const byRecent = (a, b) => ts(b) - ts(a) || String(a?.id ?? '').localeCompare(String(b?.id ?? ''));

/** Tasks grouped into SECTIONS, each sorted by byRecent. Empty sections are left out unless `all` is true. Never throws on junk. */
export function groupTasks(tasks, { all = false } = {}) {
  const list = Array.isArray(tasks) ? tasks.filter((t) => t && typeof t === 'object') : [];
  const out = SECTIONS.map((s) => ({ key: s.key, label: s.label, open: s.open, tasks: [] }));
  for (const t of list) {
    const i = SECTIONS.findIndex((s) => s.statuses.includes(t.status));
    out[i === -1 ? SECTIONS.length - 1 : i].tasks.push(t);
  }
  for (const g of out) g.tasks.sort(byRecent);
  return all ? out : out.filter((g) => g.tasks.length);
}

export const SEVERITIES = Object.freeze(['error', 'warn', 'info']);
export const SEVERITY_LABEL = Object.freeze({ error: 'Error', warn: 'Warning', info: 'Note' });

/** Audit findings grouped by severity, worst first; unknown severities count as info. Returns [{ severity, label, findings }] of the non-empty ones. */
export function groupFindings(audit) {
  const list = Array.isArray(audit?.findings) ? audit.findings.filter((f) => f && typeof f === 'object') : [];
  const by = { error: [], warn: [], info: [] };
  for (const f of list) (Object.hasOwn(by, f.severity) ? by[f.severity] : by.info).push(f);
  return SEVERITIES.filter((s) => by[s].length).map((s) => ({ severity: s, label: SEVERITY_LABEL[s], findings: by[s] }));
}

/** Findings that belong to one task (by task id), any severity. */
export const findingsForTask = (audit, taskId) => (Array.isArray(audit?.findings) ? audit.findings.filter((f) => f && f.taskId === taskId) : []);

/** The branches (registered links with live facts) of one task. */
export const branchesForTask = (branches, taskId) => (Array.isArray(branches) ? branches.filter((b) => b && b.taskId === taskId) : []);

/** Project switcher: which project is selected, given the list and the wanted id. Keeps `wanted` when it still exists, else the first. */
export function pickProject(projects, wanted) {
  const list = Array.isArray(projects) ? projects.filter((p) => p && typeof p.id === 'string') : [];
  if (!list.length) return { options: [], selected: null };
  const selected = list.some((p) => p.id === wanted) ? wanted : list[0].id;
  return { options: list.map((p) => ({ id: p.id, name: typeof p.name === 'string' && p.name ? p.name : p.id })), selected };
}

/** Race guard: only the newest ticket is current, so an older answer arriving late can be dropped. */
export function latestOnly() {
  let n = 0;
  return { ticket: () => ++n, current: (t) => t === n };
}

/** Keep the selected task only while it is still in the project's task list. */
export const keepTask = (tasks, id) => (Array.isArray(tasks) && tasks.some((t) => t?.id === id) ? id : null);

export const VERDICT_LABEL = Object.freeze({
  merged: 'merged into the target',
  'merged-rebased': 'merged (rebased)',
  'merged-squash-probable': 'probably squash-merged',
  unmerged: 'not merged',
  unknown: 'merge state unknown',
});
export const verdictLabel = (v) => (Object.hasOwn(VERDICT_LABEL, v) ? VERDICT_LABEL[v] : 'not checked');

/** "3 min ago", "2 h ago", "5 d ago" from an ISO date and the current time (ms). '' when the date is unusable. */
export function ago(iso, now) {
  const t = Date.parse(iso ?? '');
  if (!Number.isFinite(t) || !Number.isFinite(now)) return '';
  const m = Math.floor(Math.max(0, now - t) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
}

/** Text of a list entry that may be a plain string or { text } / { command, result }. */
export function itemText(x) {
  if (typeof x === 'string') return x;
  if (!x || typeof x !== 'object') return '';
  if (typeof x.text === 'string') return x.why ? `${x.text} (why: ${x.why})` : x.text;
  if (typeof x.command === 'string') return x.result ? `${x.command} (${x.result})` : x.command;
  return '';
}

/** One-line facts of a checked-out folder: "folder: 2 uncommitted, 1 ahead, 0 behind". */
export function checkedOutText(co) {
  if (!co || typeof co !== 'object') return '';
  const n = (v) => (Number.isFinite(v) ? v : 0);
  return `checked out in ${co.folder || 'a worktree'}: ${n(co.dirty)} uncommitted, ${n(co.ahead)} ahead, ${n(co.behind)} behind`;
}

/** Verify applies when the task has a linked branch to ask Git about. */
export const canVerify = (task, branches) => !!task && Array.isArray(branches) && branches.length > 0;

/** Plain sentence for a verify answer { outcome, changed }. */
export function verifyMessage(r) {
  const moved = r?.changed ? ` Task is now ${statusLabel(r?.task?.status)}.` : ' No change to the task.';
  switch (r?.outcome) {
    case 'merged': return `Git confirms the branch is merged.${moved}`;
    case 'probable': return `Git probably sees a squash merge, so the task is Review ready. Confirm the merge by hand.${moved}`;
    case 'unmerged': return `Git says the branch is not merged yet.${moved}`;
    case 'unstarted': return `The branch has no work of its own yet.${moved}`;
    case 'contradicted': return 'The task says MERGED but Git says the branch is not merged. Check it.';
    case 'merged-before-link': return `The branch was merged before it was linked. Confirm it with the CLI (task status --confirm-merged).${moved}`;
    default: return `Git could not decide.${moved}`;
  }
}

/** Counts for the header line: { tasks, active, review, blocked, findings }. */
export function summary(view) {
  const tasks = Array.isArray(view?.tasks) ? view.tasks : [];
  const n = (st) => tasks.filter((t) => t?.status === st).length;
  return { tasks: tasks.length, active: n('ACTIVE'), review: n('REVIEW_READY'), blocked: n('BLOCKED'), findings: view?.audit?.summary?.total ?? (Array.isArray(view?.audit?.findings) ? view.audit.findings.length : 0) };
}

/** Path key for comparing folders: separators unified, trailing slashes dropped, lower case (Windows). '' when unusable. */
export const pathKey = (p) => (typeof p === 'string' ? p.trim().replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase() : '');

/** Live project folders that no registered project (repoPath) covers: [{ folder, name }], each folder once. Never throws on junk. */
export function unregisteredLive(folders, registered, covered = []) {
  const have = new Set((Array.isArray(registered) ? registered : []).map((p) => pathKey(p?.repoPath)).filter(Boolean));
  for (const c of Array.isArray(covered) ? covered : []) { const k = pathKey(c?.folder); if (k) have.add(k); }   // the Wire matched these to a registered project
  const seen = new Set(), out = [];
  for (const f of Array.isArray(folders) ? folders : []) {
    const folder = typeof f === 'string' ? f : f?.folder;
    const k = pathKey(folder);
    if (!k || have.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push({ folder, name: projectName(folder) || folder });
  }
  return out;
}

/** The CLI line that registers a first project (shown copy-able when the Wire has none). */
export const REGISTER_COMMAND = 'node bin/work.mjs project add "My project" --path "C:\\path\\to\\your\\repo"';
/** The CLI line that restores a damaged store from its backup. */
export const RECOVER_COMMAND = 'node bin/work.mjs recover';
