// The Work Registry: tasks, branches and checkpoints that belong to the project, not to a Claude account.
// Plain files under <home>/<project>/ (home: ARGENT_WORK_HOME, else ~/.argent/projects), zero dependencies, synchronous.
//   project.json            id, name, repoPath, defaultBranch, prefix, nextTask, settings, rev
//   tasks/<ID>.json         one file per task (two sessions rarely touch the same file)
//   branches.json           branch -> task links
//   handoffs/<ID>/<ts>-<sid>.json   immutable checkpoints, newest wins, 50 kept per task
// Git is the authority: commit, dirty and merge state are read live (wire/git-facts.mjs), never trusted from a file.
// MERGED is set only by verify(). Writes take a lock directory (mkdir is atomic on Windows, stale after 30 s), bump a
// rev counter, keep the last good copy as <file>.bak and use the todo store's tmp+rename (EPERM/EBUSY retry).
// A file that is not valid JSON is copied to <file>.corrupt and every write that needs it is refused (recover() restores .bak).
import { mkdirSync, readFileSync, writeFileSync, utimesSync, readdirSync, existsSync, statSync, copyFileSync, rmSync, renameSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { randomBytes } from 'node:crypto';
import { atomicWrite, cleanText } from './todo.mjs';
import { gitFacts, createGitFacts, validBranch, GitError } from './git-facts.mjs';

export const STATUSES = ['PLANNED', 'ACTIVE', 'PAUSED', 'BLOCKED', 'REVIEW_READY', 'MERGED', 'ABANDONED', 'SUPERSEDED'];
export const TERMINAL = ['MERGED', 'ABANDONED', 'SUPERSEDED'];
/** Legal moves. MERGED is absent on purpose: only verify() sets it. */
export const TRANSITIONS = {
  PLANNED: ['ACTIVE', 'ABANDONED', 'SUPERSEDED'],
  ACTIVE: ['PAUSED', 'BLOCKED', 'REVIEW_READY', 'ABANDONED', 'SUPERSEDED'],
  PAUSED: ['ACTIVE', 'ABANDONED', 'SUPERSEDED'],
  BLOCKED: ['ACTIVE', 'ABANDONED', 'SUPERSEDED'],
  REVIEW_READY: ['ACTIVE', 'ABANDONED', 'SUPERSEDED'],
  MERGED: [], ABANDONED: [], SUPERSEDED: [],
};
export const KINDS = ['feat', 'fix', 'refactor', 'chore', 'docs'];
export const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
export const CAPS = { title: 200, text: 2000, reason: 500, item: 500, list: 200, handoffList: 50, handoffs: 50, branch: 200, session: 64, account: 60 };
export const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 10_000;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d|projects|capabilities|tasks)$/i;     // Windows device names are not usable as folder names; the last three are Wire path words (/work/projects, /work/capabilities, /work/tasks)
/** Branch refs are files on Windows, so Feat/x and feat/x are the same branch there. The registry and the wc bridge share this rule. */
export const sameBranch = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PREFIX_RE = /^[A-Z]{2,5}$/;
const TASK_RE = /^([A-Z]{2,5})-(\d{3,6})$/;
const SESSION_RE = /^[\w.-]{1,64}$/;

export class WorkError extends Error {
  constructor(code, message) { super(message); this.name = 'WorkError'; this.code = code; }
}
const fail = (code, message) => { throw new WorkError(code, message); };

export const defaultHome = (env = process.env) => env.ARGENT_WORK_HOME || join(homedir(), '.argent', 'projects');

/** Compare two paths the way the OS does (case and slashes on Windows). */
export function samePath(a, b) {
  const n = (p) => { const r = resolve(p).replace(/[\\/]+$/, '').replace(/\\/g, '/'); return process.platform === 'win32' ? r.toLowerCase() : r; };
  return n(a) === n(b);
}

/** The real folder behind a path (junctions, symlinks, 8.3 short names and case resolved), or null: not absolute, a network path
 *  (never touched: it can hang or leak credentials), not a directory, or unreadable. Never throws. */
export function realFolder(p) {
  try {
    if (typeof p !== 'string' || !isAbsolute(p) || /^[\\/]{2}/.test(p)) return null;
    const real = realpathSync.native(p);
    return /^[\\/]{2}/.test(real) || !statSync(real).isDirectory() ? null : real;
  } catch { return null; }
}

/** Single-line cleaned text; refuses text over `max` (no silent cutting) and, when required, empty text. */
function str(v, max, field, { required = false } = {}) {
  const s = cleanText(v);
  if (!s) { if (required) fail('invalid', `${field} is required`); return ''; }
  if (s.length > max) fail('too long', `${field} is over ${max} characters`);
  return s;
}
function oneOf(v, list, field, dflt) {
  if (v === undefined || v === null || v === '') return dflt;
  if (!list.includes(v)) fail('invalid', `${field} must be one of ${list.join(', ')}`);
  return v;
}
function strList(v, field, max = CAPS.item, cap = CAPS.handoffList) {
  if (v === undefined || v === null) return [];
  const a = Array.isArray(v) ? v : [v];
  if (a.length > cap) fail('too long', `${field} has more than ${cap} entries`);
  return a.map((x) => str(typeof x === 'string' ? x : '', max, field)).filter(Boolean);
}
/** Items like { text, why } or { command, result }. */
function objList(v, field, keys, cap = CAPS.handoffList) {
  if (v === undefined || v === null) return [];
  const a = Array.isArray(v) ? v : [v];
  if (a.length > cap) fail('too long', `${field} has more than ${cap} entries`);
  return a.map((x) => {
    const o = typeof x === 'string' ? { [keys[0]]: x } : x && typeof x === 'object' ? x : {};
    const out = {};
    for (const k of keys) { const s = str(o[k], CAPS.item, `${field}.${k}`); if (s) out[k] = s; }
    return out;
  }).filter((o) => o[keys[0]]);
}

function checkId(id) {
  if (typeof id !== 'string' || !TASK_RE.test(id)) fail('invalid', `not a task id (like ARG-001): ${String(id).slice(0, 40)}`);
  return id;
}
function checkSlug(id) {
  if (typeof id !== 'string' || !SLUG_RE.test(id) || RESERVED.test(id)) fail('invalid', `not a project id (lowercase letters, digits, dashes): ${String(id).slice(0, 40)}`);
  return id;
}
function checkSession(s) {
  if (typeof s !== 'string' || !SESSION_RE.test(s)) fail('invalid', 'session id may only use letters, digits, dot, dash, underscore (max 64)');
  return s;
}
const checkBranch = (b) => { if (!validBranch(b)) fail('invalid', `not a usable branch name: ${String(b).slice(0, 60)}`); return b; };

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const stampName = (ms) => new Date(ms).toISOString().replace(/[-:.]/g, '');   // 20261119T101500123Z: sortable, no colon (Windows)

/**
 * Compare a handoff with live Git. Pure. live: { branch, branchExists, head, staged, modified, untracked, since, lastCommitAt }
 * where since = compare(handoffHead, liveHead). Returns { conflicts:[{code,message}], notes:[], verified }.
 * verified is true only when a handoff exists and nothing conflicts: then (and only then) its next action is "last verified".
 */
export function reconcile(handoff, live) {
  const conflicts = [], notes = [];
  const c = (code, message) => conflicts.push({ code, message });
  if (!handoff) return { conflicts, notes: ['no handoff yet for this task'], verified: false };
  const g = handoff.gitAtCheckpoint ?? {};
  if (live.branchExists === false) c('branch-missing', `branch ${handoff.branch} no longer exists`);
  if (!handoff.gitAtCheckpoint) { notes.push(`the handoff has no git facts (${handoff.gitNote ?? 'not recorded'}), so nothing can be compared`); return { conflicts, notes, verified: false }; }
  if (live.branch !== handoff.branch) c('branch-switched', `this checkout is on ${live.branch ?? '(detached HEAD)'}, the handoff was written on ${handoff.branch}`);
  const moved = g.head && live.head && g.head !== live.head;
  if (moved) {
    if (live.since && live.since.ancestor === false) c('history-rewritten', 'HEAD is not a descendant of the handoff commit (history was rewritten)');
    else c('head-moved', `HEAD moved since the handoff${live.since?.count != null ? ` (${live.since.count} commit${live.since.count === 1 ? '' : 's'}, ${live.since.files.length} file${live.since.files.length === 1 ? '' : 's'} changed)` : ''}`);
  } else if (handoff.at && live.lastCommitAt && Date.parse(live.lastCommitAt) > Date.parse(handoff.at)) {
    c('handoff-stale', 'the handoff is older than the last commit');
  }
  const dirty = (x) => new Set([...(x?.staged ?? []), ...(x?.modified ?? []), ...(x?.untracked ?? [])]);
  const then = dirty(g), now = dirty(live);
  const added = [...now].filter((f) => !then.has(f)), gone = [...then].filter((f) => !now.has(f));
  if (added.length) c('dirty-new', `new uncommitted files since the handoff: ${added.slice(0, 5).join(', ')}${added.length > 5 ? ', ...' : ''}`);
  if (gone.length) c('dirty-gone', `files that were uncommitted in the handoff are clean now: ${gone.slice(0, 5).join(', ')}${gone.length > 5 ? ', ...' : ''}`);
  return { conflicts, notes, verified: conflicts.length === 0 };
}

/** lockWaitMs, lockStaleMs and _beforeBreak are for tests (a short wait and stale age; a hook between "saw a stale lock" and "break it"). */
export function createWorkRegistry({ home = defaultHome(), git = gitFacts, now = Date.now, lockWaitMs = LOCK_WAIT_MS, lockStaleMs = LOCK_STALE_MS, _beforeBreak } = {}) {
  const iso = () => new Date(now()).toISOString();
  const pdir = (pid) => join(home, checkSlug(pid));
  const tfile = (pid, tid) => join(pdir(pid), 'tasks', `${checkId(tid)}.json`);

  // ---- files -------------------------------------------------------------------------------------------------------
  function readJson(file) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return null; fail('unreadable', `${file} cannot be read (${err.code})`); }
    try { return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); }
    catch {
      const copy = `${file}.corrupt`;
      if (!existsSync(copy)) { try { copyFileSync(file, copy); } catch { /* best effort */ } }   // the first corrupt copy stays
      return fail('corrupt', `${file} is not valid JSON (copy kept in ${copy}). Writes are refused until it is fixed; the last good copy is ${file}.bak`);
    }
  }

  /** Write obj to file with rev+1 and a .bak of the previous good copy. Caller holds the project lock. */
  function writeJson(file, obj, { expectRev } = {}) {
    const cur = readJson(file);                         // throws (corrupt) rather than overwrite a broken file
    if (expectRev !== undefined && (cur?.rev ?? 0) !== expectRev) fail('conflict', `${file} changed while it was being worked on (rev ${cur?.rev ?? 0}, expected ${expectRev}); nothing was written, try again`);
    obj.rev = (cur?.rev ?? 0) + 1;
    mkdirSync(join(file, '..'), { recursive: true });
    if (cur) { try { copyFileSync(file, `${file}.bak`); } catch { /* best effort */ } }
    atomicWrite(file, `${JSON.stringify(obj, null, 2)}\n`);
    return obj;
  }

  /**
   * Run fn while holding the lock directory `dir`/.lock (mkdir is atomic). The lock holds an owner token.
   * A lock older than 30 s is stale: a waiter renames it away (only one rename can win), then re-checks that the moved
   * directory is still stale and still carries the token it saw; if it moved a live lock instead, it puts it back.
   * The holder releases only while the token is still its own. The wait is bounded (10 s) on every path.
   */
  let heldLock = null;                                  // the lock this registry holds right now (for renewLock)
  /** Refresh the held lock's mtime: a long section (git calls) must never look stale to a waiter. */
  function renewLock() { if (heldLock) { try { const d = new Date(); utimesSync(heldLock, d, d); } catch { /* best effort */ } } }

  function withLock(dir, fn) {
    mkdirSync(dir, { recursive: true });
    const lock = join(dir, '.lock');
    const breaker = `${lock}.break`;
    const tokenFile = join(lock, 'owner');
    const token = `${process.pid}-${randomBytes(8).toString('hex')}`;
    const readToken = (d) => { try { return readFileSync(join(d, 'owner'), 'utf8'); } catch { return null; } };
    const until = Date.now() + lockWaitMs;
    for (;;) {
      let got = false, mkErr = null;
      try { mkdirSync(lock); got = true; } catch (err) { mkErr = err; }
      if (got) {
        // a failing token write is a real error (permissions, disk): surface it at once, never wait for the busy timeout
        try { writeFileSync(tokenFile, token); } catch (err) { try { rmSync(lock, { recursive: true, force: true }); } catch { /* ignore */ } throw err; }
        // tidy litter from broken locks: leftover ".lock.dead-*" and ".lock.break" directories older than the stale age
        try {
          for (const n of readdirSync(dir)) {
            if (!n.startsWith('.lock.dead-') && n !== '.lock.break') continue;
            const p = join(dir, n);
            try { if (Date.now() - statSync(p).mtimeMs > lockStaleMs) rmSync(p, { recursive: true, force: true }); } catch { /* someone else's */ }
          }
        } catch { /* best effort */ }
        break;
      }
      if (mkErr.code !== 'EEXIST' && mkErr.code !== 'EPERM' && mkErr.code !== 'EACCES') throw mkErr;
      let st = null;
      try { st = statSync(lock); } catch { /* not there */ }
      if (st && Date.now() - st.mtimeMs > lockStaleMs) {
        const seen = readToken(lock);
        _beforeBreak?.(lock);
        // Breaking is exclusive: only the waiter that holds <lock>.break may touch a stale lock (a dead breaker's own dir goes stale too).
        let breaking = false;
        try { mkdirSync(breaker); breaking = true; }
        catch { try { if (Date.now() - statSync(breaker).mtimeMs > lockStaleMs) rmSync(breaker, { recursive: true, force: true }); } catch { /* someone else's */ } }
        if (breaking) {
          try {
            let again = null;
            try { again = statSync(lock); } catch { /* released meanwhile */ }
            if (again && Date.now() - again.mtimeMs > lockStaleMs && readToken(lock) === seen) {
              const dead = `${lock}.dead-${process.pid}-${randomBytes(3).toString('hex')}`;
              renameSync(lock, dead);
              // The rename keeps the mtime. A holder that released and a newcomer that took the lock in this instant make the
              // moved directory fresh: put it back, and if that fails leave it alone, never delete a lock that may be live.
              let stillStale = false;
              try { stillStale = Date.now() - statSync(dead).mtimeMs > lockStaleMs; } catch { /* gone */ }
              if (stillStale && readToken(dead) === seen) rmSync(dead, { recursive: true, force: true });
              else { try { renameSync(dead, lock); } catch { /* left as ".dead-*" litter, not deleted */ } }
            }
          } catch { /* the lock moved under us: loop again */ }
          finally { try { rmSync(breaker, { recursive: true, force: true }); } catch { /* the next breaker clears it when stale */ } }
        }
      } else if (!st && mkErr.code !== 'EEXIST' && Date.now() > until) throw mkErr;   // no lock, yet mkdir keeps failing: a real permission problem
      if (Date.now() > until) fail('busy', `another process holds the lock ${lock} (stale after ${lockStaleMs / 1000} s); try again`);
      sleep(15 + Math.floor(Math.random() * 25));
    }
    const outer = heldLock;
    heldLock = lock;
    try { return fn(); } finally {
      heldLock = outer;
      if (readToken(lock) === token) { try { rmSync(lock, { recursive: true, force: true }); } catch { /* the stale break handles it */ } }
    }
  }

  // ---- projects ----------------------------------------------------------------------------------------------------
  const getProject = (pid) => readJson(join(pdir(pid), 'project.json')) ?? fail('not found', `no project ${pid}`);

  function listProjects() {
    let names = [];
    try { names = readdirSync(home, { withFileTypes: true }).filter((d) => d.isDirectory() && SLUG_RE.test(d.name)).map((d) => d.name); } catch { return []; }
    const out = [];
    for (const n of names) { try { const p = readJson(join(home, n, 'project.json')); if (p) out.push(p); } catch { /* listed by problems elsewhere */ } }
    return out;
  }

  function derivePrefix(name) {
    const letters = String(name).toUpperCase().replace(/[^A-Z]/g, '');
    return letters.length >= 2 ? letters.slice(0, 3) : 'PRJ';
  }

  function addProject({ name, repoPath, id, prefix, defaultBranch = 'main', staleDays = 14 } = {}) {
    const nm = str(name, 80, 'name', { required: true });
    if (typeof repoPath !== 'string' || !isAbsolute(repoPath)) fail('invalid', 'repoPath must be an absolute path');
    if (!existsSync(join(repoPath, '.git'))) fail('invalid', `${repoPath} is not a Git repository (no .git)`);
    const slug = checkSlug(id ?? nm.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40));
    const pre = prefix ?? derivePrefix(nm);
    if (!PREFIX_RE.test(pre)) fail('invalid', 'prefix must be 2 to 5 capital letters');
    checkBranch(defaultBranch);
    return withLock(home, () => {
      if (existsSync(join(home, slug, 'project.json'))) fail('exists', `project ${slug} already exists`);
      if (listProjects().some((p) => p.prefix === pre)) fail('exists', `prefix ${pre} is already used by another project (pass --prefix)`);
      const at = iso();
      const project = { id: slug, name: nm, repoPath: resolve(repoPath), defaultBranch, prefix: pre, nextTask: 1, registeredAt: at, lastActivity: at, settings: { staleDays, targetBranch: defaultBranch } };
      mkdirSync(join(home, slug), { recursive: true });
      return writeJson(join(home, slug, 'project.json'), project);
    });
  }

  /** The registered project whose repo contains `cwd` (a Cover/worktree of the repo counts). null when none. */
  function projectForPath(cwd, { deadlineAt = null } = {}) {
    if (typeof cwd !== 'string' || /^[\\/]{2}/.test(cwd)) return null;   // a network path is never handed to git (it would contact the share)
    const projects = listProjects();
    const start = realFolder(cwd);                                   // junction / 8.3 name / case resolved; null for a missing folder
    const g = deadlineAt != null ? createGitFacts({ ttlMs: 0, timeoutMs: 1000, deadlineAt }) : git;   // the caller's time budget is real: 1 s per folder at most
    let roots = [];
    if (start) { try { const r = g.repoRoot(start); roots = [r.top, r.main]; } catch { roots = [cwd]; } }   // git only runs in a folder that resolved to a local real path (never in one that resolves to a share)
    else roots = [cwd];
    if (start) roots.push(start);
    roots = [...roots, ...roots.map(realFolder)].filter(Boolean);
    return projects.find((p) => { const own = [p.repoPath, realFolder(p.repoPath)].filter(Boolean); return roots.some((r) => own.some((o) => samePath(r, o))); }) ?? null;
  }

  const touch = (pid, fn) => { const f = join(pdir(pid), 'project.json'); const p = readJson(f); p.lastActivity = iso(); if (fn) fn(p); writeJson(f, p); return p; };

  // ---- tasks -------------------------------------------------------------------------------------------------------
  const getTask = (pid, tid) => readJson(tfile(pid, tid)) ?? fail('not found', `no task ${tid} in ${pid}`);

  function listTasks(pid, { status } = {}) {
    const dir = join(pdir(pid), 'tasks');
    const tasks = [], problems = [];
    let names = [];
    try { names = readdirSync(dir).filter((n) => TASK_RE.test(n.replace(/\.json$/, '')) && n.endsWith('.json')); } catch { /* no tasks yet */ }
    for (const n of names) {
      try { const t = readJson(join(dir, n)); if (t && (!status || t.status === status)) tasks.push(t); }
      catch (err) { problems.push({ file: n, message: err.message }); }
    }
    tasks.sort((a, b) => a.id.localeCompare(b.id));
    return { tasks, problems };
  }

  function newTask(pid, o = {}, { by = 'cli' } = {}) {
    const title = str(o.title, CAPS.title, 'title', { required: true });
    const body = {
      objective: str(o.objective, CAPS.text, 'objective'), description: str(o.description, CAPS.text, 'description'),
      kind: oneOf(o.kind, KINDS, 'kind', 'feat'), priority: oneOf(o.priority, PRIORITIES, 'priority', 'normal'),
      nextAction: str(o.nextAction, CAPS.text, 'nextAction'),
    };
    const acceptance = strList(o.acceptance, 'acceptance');
    const status = oneOf(o.status, ['PLANNED', 'ACTIVE'], 'status', 'PLANNED');
    return withLock(pdir(pid), () => {
      const project = getProject(pid);
      const at = iso();
      // nextTask can lag (a crash between the two writes, or recover() restoring an older project.json): never reuse an id
      let n = project.nextTask;
      const idFor = (k) => `${project.prefix}-${String(k).padStart(3, '0')}`;
      while (existsSync(tfile(pid, idFor(n)))) n++;
      const id = idFor(n);
      const item = (text) => ({ text, by, at });
      const task = {
        id, projectId: pid, title, ...body, status, acceptance: acceptance.map(item), completed: [], remaining: [], decisions: [], tests: [], blockers: [],
        history: [{ from: null, to: status, at, by }], createdAt: at, updatedAt: at,
      };
      if (o.external !== undefined) task.external = str(String(o.external), 200, 'external');
      writeJson(tfile(pid, id), task);
      touch(pid, (p) => { p.nextTask = n + 1; });
      return task;
    });
  }

  function updateTask(pid, tid, patch = {}, { by = 'cli' } = {}) {
    return withLock(pdir(pid), () => {
      const task = getTask(pid, tid);
      const at = iso();
      const item = (text) => ({ text, by, at });
      if (patch.title !== undefined) task.title = str(patch.title, CAPS.title, 'title', { required: true });
      for (const k of ['objective', 'description', 'nextAction']) if (patch[k] !== undefined) task[k] = str(patch[k], CAPS.text, k);
      if (patch.kind !== undefined) task.kind = oneOf(patch.kind, KINDS, 'kind');
      if (patch.priority !== undefined) task.priority = oneOf(patch.priority, PRIORITIES, 'priority');
      for (const [k, key] of [['acceptance', 'acceptance'], ['completed', 'completed'], ['remaining', 'remaining'], ['blockers', 'blockers']]) {
        if (patch[k] !== undefined) addItems(task, key, strList(patch[k], k).map(item));
      }
      task.updatedAt = at;
      writeJson(tfile(pid, tid), task);
      touch(pid);
      return task;
    });
  }

  function addItems(task, key, items) {
    const have = new Set(task[key].map((i) => i.text));
    for (const i of items) if (!have.has(i.text)) { task[key].push(i); have.add(i.text); }
    const over = task[key].length - CAPS.list;
    if (over <= 0) return;
    // progress lists may lose their oldest entries; acceptance criteria and blockers are never dropped silently
    if (key === 'completed' || key === 'remaining') task[key].splice(0, over);
    else fail('too long', `${key} would exceed ${CAPS.list} entries (it is never trimmed automatically)`);
  }

  function pushHistory(task, to, by, reason) {
    task.history.push({ from: task.status, to, at: iso(), by, ...(reason ? { reason } : {}) });
    if (task.history.length > 100) task.history.splice(0, task.history.length - 100);
    task.status = to;
    task.updatedAt = iso();
  }

  /** Move a task along TRANSITIONS. MERGED is refused here (verify only). Terminal tasks reopen only with { reopen, reason } to ACTIVE. */
  function setStatus(pid, tid, to, { reason, supersededBy, reopen = false, by = 'cli' } = {}) {
    if (!STATUSES.includes(to)) fail('invalid', `status must be one of ${STATUSES.join(', ')}`);
    if (to === 'MERGED') fail('illegal', 'MERGED is set only by "work verify", after Git confirms the merge');
    const why = str(reason, CAPS.reason, 'reason');
    return withLock(pdir(pid), () => {
      const task = getTask(pid, tid);
      const from = task.status;
      if (from === to) fail('illegal', `${tid} is already ${to}`);
      if (TERMINAL.includes(from)) {
        if (!reopen) fail('illegal', `${tid} is ${from} (terminal); reopen it with --reopen and a reason`);
        if (!why) fail('invalid', 'reopening needs a reason');
        if (to !== 'ACTIVE') fail('illegal', 'a reopened task goes to ACTIVE');
      } else {
        if (reopen) fail('illegal', '--reopen is only for MERGED, ABANDONED or SUPERSEDED tasks');
        if (!TRANSITIONS[from].includes(to)) fail('illegal', `${from} -> ${to} is not allowed (from ${from}: ${TRANSITIONS[from].join(', ')})`);
      }
      if (['ABANDONED', 'SUPERSEDED'].includes(to) && !why) fail('invalid', `${to} needs a reason`);
      if (to === 'SUPERSEDED') {
        if (!supersededBy) fail('invalid', 'SUPERSEDED needs supersededBy (the replacing task id)');
        if (checkId(supersededBy) === tid) fail('invalid', 'a task cannot supersede itself');
        getTask(pid, supersededBy);
        task.supersededBy = supersededBy;
      }
      if (reopen) delete task.supersededBy;
      pushHistory(task, to, by, why);
      writeJson(tfile(pid, tid), task);
      touch(pid);
      return task;
    });
  }

  // ---- branches ----------------------------------------------------------------------------------------------------
  const bfile = (pid) => join(pdir(pid), 'branches.json');
  const readBranches = (pid) => readJson(bfile(pid)) ?? { branches: [] };
  const listBranches = (pid) => readBranches(pid).branches;
  const branchTask = (pid, branch) => listBranches(pid).find((b) => sameBranch(b.branch, branch))?.taskId ?? null;

  function tipOrNull(project, branch) {
    renewLock();                                         // callers may hold the project lock: a slow git call must not let it go stale
    try { return git.branchTip(project.repoPath, branch); } catch { return null; } finally { renewLock(); }
  }

  /** Link a branch to a task. A second branch on one task needs a reason (role secondary). */
  function linkBranch(pid, tid, branch, { target, reason, by = 'cli' } = {}) {
    checkBranch(branch);
    const why = str(reason, CAPS.reason, 'reason');
    if (target !== undefined) checkBranch(target);
    return withLock(pdir(pid), () => {
      const project = getProject(pid);
      getTask(pid, tid);
      const file = readBranches(pid);
      const taken = file.branches.find((b) => sameBranch(b.branch, branch));
      if (taken) fail('exists', `branch ${branch} is already linked to ${taken.taskId}`);
      const siblings = file.branches.filter((b) => b.taskId === tid);
      if (siblings.length && !why) fail('invalid', `${tid} already has branch ${siblings[0].branch}; a second branch needs a reason`);
      const tip = tipOrNull(project, branch);
      const tgt = target ?? project.settings.targetBranch ?? project.defaultBranch;
      const targetSha = tipOrNull(project, tgt);
      // Link-time record (verify needs it before it may say MERGED): the branch tip (null: not created yet) and the target tip.
      // linkState "merged-before-link": the tip differs from the target tip yet is already inside it (the work landed earlier).
      // seenUnmerged: set once, never cleared, whenever the tip is observed NOT contained in the target. Plain verify may close a
      // task automatically only after that has been seen; otherwise a branch with no work of its own could look "merged".
      // "Own work" means commits outside the local target AND its upstream (a branch cut from origin/main while local main is
      // behind has none). Stacked branches (cut from another feature branch) are not solved: once the parent merges they need --confirm-merged.
      let linkState = 'open', seenUnmerged = false, upSha = null;
      try {
        renewLock();
        upSha = git.upstreamTip(project.repoPath, tgt);
        if (tip && targetSha && tip !== targetSha) {
          if (git.isAncestor(project.repoPath, tip, targetSha)) linkState = 'merged-before-link';
          else seenUnmerged = git.ownCommits(project.repoPath, tip, [targetSha, upSha]) > 0;
        }
        renewLock();
      } catch { linkState = 'unknown-at-link'; }                 // git could not say: verify judges it like a first sight
      const entry = {
        branch, taskId: tid, target: tgt, role: siblings.length ? 'secondary' : 'primary',
        ...(why ? { reason: why } : {}), registeredAt: iso(), registeredSha: tip, registeredTargetSha: targetSha, registeredUpstreamSha: upSha, linkState, seenUnmerged, lastSeenSha: tip, lastSeenAt: iso(), by,
      };
      file.branches.push(entry);
      writeJson(bfile(pid), file);
      touch(pid);
      return entry;
    });
  }

  /** Adopt an existing Git branch that has no task: link it to `tid`, or create a task named after the branch. */
  function adoptBranch(pid, branch, { taskId, title, target, reason, by = 'cli' } = {}) {
    checkBranch(branch);
    const project = getProject(pid);
    if (!tipOrNull(project, branch)) fail('not found', `branch ${branch} does not exist in ${project.repoPath}`);
    if (branchTask(pid, branch)) fail('exists', `branch ${branch} is already linked to ${branchTask(pid, branch)}`);
    const task = taskId ? getTask(pid, taskId) : newTask(pid, { title: title ?? branch.replace(/^[a-z]+\//, '').replace(/[-_/]+/g, ' ').slice(0, 100), kind: KINDS.includes(branch.split('/')[0]) ? branch.split('/')[0] : 'feat', status: 'ACTIVE' }, { by });
    const link = linkBranch(pid, task.id, branch, { target, reason, by });
    return { task: getTask(pid, task.id), branch: link };
  }

  /** Registered links plus the live Git branches that have no task (A1 in the audit rules). */
  function branchReport(pid) {
    const project = getProject(pid);
    const registered = listBranches(pid);
    let live = [], error;
    try { live = git.branches(project.repoPath); } catch (err) { error = err.message; }
    return {
      registered: registered.map((b) => ({ ...b, exists: live.some((l) => sameBranch(l.branch, b.branch)), tip: live.find((l) => sameBranch(l.branch, b.branch))?.tip ?? null })),
      unregistered: live.filter((l) => !registered.some((b) => sameBranch(b.branch, l.branch)) && l.branch !== project.defaultBranch).map((l) => l.branch),
      ...(error ? { gitError: error } : {}),
    };
  }

  // ---- handoffs ----------------------------------------------------------------------------------------------------
  const hdir = (pid, tid) => join(pdir(pid), 'handoffs', checkId(tid));
  const handoffNames = (pid, tid) => { try { return readdirSync(hdir(pid, tid)).filter((n) => n.endsWith('.json')).sort(); } catch { return []; } };
  const listHandoffs = (pid, tid) => handoffNames(pid, tid).map((n) => ({ file: join(hdir(pid, tid), n), ...readJson(join(hdir(pid, tid), n)) }));
  const latestHandoff = (pid, tid, { source } = {}) => {      // source: 'manual' | 'auto' skips the other kind
    const names = handoffNames(pid, tid);
    for (let i = names.length - 1; i >= 0; i--) { try { const h = { file: join(hdir(pid, tid), names[i]), ...readJson(join(hdir(pid, tid), names[i])) }; if (!source || h.source === source) return h; } catch { /* corrupt: try the next older one */ } }
    return null;
  };

  const gitBlock = (s) => ({ head: s.head, branch: s.branch, ahead: s.ahead, behind: s.behind, upstream: s.upstream, staged: s.staged, modified: s.modified, untracked: s.untracked });

  /**
   * Save a checkpoint (immutable handoff). The task comes from taskId or from the branch link; git facts come from `cwd`
   * (a Cover's own folder), default the repo. source "auto" stores git facts only and never touches the task's narrative.
   * It never switches branches, resets, merges or closes anything.
   */
  function checkpoint(pid, o = {}) {
    const project = getProject(pid);
    const cwd = o.cwd ?? project.repoPath;
    const sessionId = checkSession(o.sessionId ?? 'cli');
    const source = oneOf(o.source, ['manual', 'auto'], 'source', 'manual');
    let snap;
    try { snap = git.snapshot(cwd); } catch (err) { if (err instanceof GitError) fail('git', err.message); throw err; }
    const branch = o.branch ?? snap.branch;
    if (!branch) fail('invalid', 'detached HEAD: pass --branch or switch to a branch');
    checkBranch(branch);
    const taskId = o.taskId ?? branchTask(pid, branch);
    if (!taskId) fail('unregistered', `branch ${branch} has no task. Link it: work branch adopt ${branch} [<task>]`);
    const nar = {
      objective: str(o.objective, CAPS.text, 'objective'),
      completed: strList(o.completed, 'completed'), incomplete: strList(o.incomplete, 'incomplete'), blockers: strList(o.blockers, 'blockers'),
      decisions: objList(o.decisions, 'decisions', ['text', 'why']), tests: objList(o.tests, 'tests', ['command', 'result']),
      nextAction: str(o.nextAction, CAPS.text, 'nextAction'),
    };
    const account = o.accountHint ? str(o.accountHint, CAPS.account, 'accountHint') : '';
    if (account.includes('@')) fail('invalid', 'accountHint is a label, never an email address');
    // Observe (outside the lock) whether the checked-out tip is NOT contained in the link's target: that is the evidence verify needs.
    let sawUnmerged = false;
    const link0 = listBranches(pid).find((b) => sameBranch(b.branch, branch));
    if (source === 'manual' && link0 && !link0.seenUnmerged && snap.head && snap.branch !== null && sameBranch(snap.branch, branch)) {
      try {
        const tgt = git.branchTip(project.repoPath, link0.target);
        if (tgt && snap.head !== tgt && git.ownCommits(project.repoPath, snap.head, [tgt, git.upstreamTip(project.repoPath, link0.target)]) > 0) sawUnmerged = true;
      } catch { /* no observation */ }
    }
    return withLock(pdir(pid), () => {
      const task = getTask(pid, checkId(taskId));
      const at = iso();
      const dir = hdir(pid, taskId);
      mkdirSync(dir, { recursive: true });
      // <ms stamp>.<3-digit counter>-<session>.json: same-millisecond handoffs sort by the counter, not by luck
      const stamp = stampName(now());
      const used = handoffNames(pid, taskId).filter((x) => x.startsWith(`${stamp}.`)).length;
      const name = `${stamp}.${String(used + 1).padStart(3, '0')}-${sessionId}.json`;
      // Git facts are only recorded when this checkout is on the checkpoint's branch; otherwise they would describe another branch.
      const onBranch = snap.branch !== null && sameBranch(snap.branch, branch);
      const handoff = {
        taskId, sessionId, ...(account ? { accountHint: account } : {}), branch, source,
        ...(source === 'manual' ? nar : { objective: '', completed: [], incomplete: [], decisions: [], tests: [], blockers: [], nextAction: '' }),
        gitAtCheckpoint: onBranch ? gitBlock(snap) : null, ...(onBranch ? {} : { gitNote: `checkout was on ${snap.branch ?? '(detached HEAD)'}, not ${branch}` }), at,
      };
      atomicWrite(join(dir, name), `${JSON.stringify(handoff, null, 2)}\n`);          // new file, never rewritten
      const names = handoffNames(pid, taskId);
      // over the cap: the oldest AUTO handoffs go first, so hook checkpoints never push out the manual (narrative) ones
      const isAuto = (n) => { try { return readJson(join(dir, n)).source === 'auto'; } catch { return false; } };
      const prune = names.length > CAPS.handoffs ? ((o) => [...o.filter(isAuto), ...o.filter((n) => !isAuto(n))])(names.filter((n) => n !== name)) : [];   // never the file just written
      for (const old of prune.slice(0, Math.max(0, names.length - CAPS.handoffs))) { try { rmSync(join(dir, old), { force: true }); } catch { /* next time */ } }
      if (source === 'manual') {
        const item = (text) => ({ text, by: sessionId, at });
        addItems(task, 'completed', nar.completed.map(item));
        if (nar.incomplete.length) task.remaining = nar.incomplete.map(item);
        if (o.blockers !== undefined) task.blockers = nar.blockers.map(item);      // the checkpoint states the current blockers; [] clears them
        for (const d of nar.decisions) task.decisions.push({ date: at, ...d, by: sessionId, at });
        for (const t of nar.tests) task.tests.push({ date: at, ...t, source: 'checkpoint', by: sessionId, at });
        for (const k of ['decisions', 'tests']) if (task[k].length > CAPS.list) task[k].splice(0, task[k].length - CAPS.list);
        if (nar.nextAction) task.nextAction = nar.nextAction;
        if (nar.objective && !task.objective) task.objective = nar.objective;
      }
      // An auto checkpoint changes nothing on the task, so it must not bump the task's rev (verify compares it)
      if (source === 'manual') { task.updatedAt = at; writeJson(tfile(pid, taskId), task); }
      const bf = readBranches(pid);
      const link = bf.branches.find((b) => sameBranch(b.branch, branch));
      let linksDirty = false;
      // lastSeenSha only moves on a deliberate checkpoint taken on that very branch: auto ones must not hide a rewrite (audit A10)
      if (link && snap.head && onBranch && source === 'manual') { link.lastSeenSha = snap.head; link.lastSeenAt = at; linksDirty = true; }
      // only if it is still the very link that was judged (it may have been unlinked and linked again with another target)
      if (link && sawUnmerged && !link.seenUnmerged && link.registeredAt === link0?.registeredAt && link.target === link0?.target) { link.seenUnmerged = true; linksDirty = true; }       // set once, never cleared
      if (linksDirty) writeJson(bfile(pid), bf);
      touch(pid);
      return { handoff, file: join(dir, name), task };
    });
  }

  /** Everything a new session needs: the task, the latest handoff, live Git and the reconciliation between them. */
  function resume(pid, o = {}) {
    const project = getProject(pid);
    const cwd = o.cwd ?? project.repoPath;
    let snap;
    try { snap = git.snapshot(cwd); } catch (err) { if (err instanceof GitError) fail('git', err.message); throw err; }
    const branch = o.branch ?? snap.branch;
    const taskId = o.taskId ?? (branch ? branchTask(pid, branch) : null);
    if (!taskId) return { project, registered: false, branch, git: snap, unregistered: branchReport(pid).unregistered };
    const task = getTask(pid, taskId);
    const handoff = latestHandoff(pid, taskId);
    const links = listBranches(pid).filter((b) => b.taskId === taskId);
    let since = null, lastCommitAt = null, branchExists = true;
    try {
      if (handoff?.branch) branchExists = git.branchTip(project.repoPath, handoff.branch) !== null;
      lastCommitAt = git.lastCommitAt(cwd);
      const hh = handoff?.gitAtCheckpoint?.head;
      if (hh && snap.head && hh !== snap.head) since = git.compare(cwd, hh, snap.head);
    } catch { /* partial facts: reconcile works with what it has */ }
    const live = { ...snap, branchExists, since, lastCommitAt };
    const reconciliation = reconcile(handoff, live);
    const text = (handoff?.nextAction || task.nextAction || '').trim();
    const nextAction = { text, verified: reconciliation.verified && Boolean(handoff?.nextAction), label: !text ? 'none recorded' : reconciliation.verified && handoff?.nextAction ? 'last verified next action' : 'UNVERIFIED: check first' };
    return { project, registered: true, task, branches: links, handoff, git: snap, reconciliation, nextAction };
  }

  /**
   * Ask Git whether the task's branches reached their target. Only here can a task become MERGED (every linked branch
   * merged or rebased-merged; ACTIVE or REVIEW_READY). A squash guess only moves ACTIVE to REVIEW_READY ("confirm the merge").
   * Returns { outcome: merged|probable|unmerged|unstarted|contradicted|unknown, task, branches:[verdict...], changed }.
   */
  function verify(pid, tid, { by = 'verify', confirmMerged } = {}) {
    const evidence = confirmMerged === undefined ? '' : str(confirmMerged, CAPS.reason, 'confirmation evidence', { required: true });
    // Git is read OUTSIDE the lock (a few calls per branch, up to 5 s each, must never keep the lock). The lock is taken
    // afterwards only to re-check the file revisions and apply; if either file changed meanwhile, the whole read repeats.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const project = getProject(pid);
      const task0 = getTask(pid, tid);
      const bf0 = readBranches(pid);
      const links = bf0.branches.filter((b) => b.taskId === tid);
      if (!links.length) fail('no branch', `${tid} has no linked branch to verify`);
      let linksChanged = false;
      const results = links.map((b) => {
        let v;
        try {
          git.clearCache?.();
          v = git.mergeVerdict(project.repoPath, b.branch, b.target);
          // Evidence of own work: the tip was observed NOT contained in the target. Set once, never cleared.
          // "Own work" = commits outside the target AND its upstream (a branch cut from origin/main while main is behind has none).
          const upSha = v.tip && v.targetSha ? git.upstreamTip(project.repoPath, b.target) : null;
          if (v.tip && v.targetSha && v.verdict !== 'merged' && v.verdict !== 'unknown' && !b.seenUnmerged
              && git.ownCommits(project.repoPath, v.tip, [v.targetSha, upSha]) > 0) { b.seenUnmerged = true; linksChanged = true; }
          if (b.linkState === 'unknown-at-link' && v.tip && v.targetSha) {
            // git could not say at link time: judge it now like a first sight
            b.registeredSha = v.tip; b.registeredTargetSha = v.targetSha; b.registeredUpstreamSha = upSha; linksChanged = true;
            b.linkState = v.verdict === 'merged' ? 'merged-at-first-sight' : 'open';
          } else if (v.tip && !b.registeredSha && v.targetSha) {
            // First sighting of a branch that did not exist at link time: judged against the target as it is today (main may
            // have moved since the link). If the tip is already contained in it, we cannot tell "no commits" from "work that
            // was merged before we looked": same as merged-before-link, needs an explicit confirmation.
            b.registeredSha = v.tip; b.registeredTargetSha = v.targetSha; b.registeredUpstreamSha = upSha; linksChanged = true;
            if (v.verdict === 'merged') b.linkState = 'merged-at-first-sight';
          } else if (b.linkState === 'merged-at-first-sight' && v.tip && v.verdict !== 'merged' && v.verdict !== 'unknown') {
            b.linkState = 'open'; linksChanged = true;                      // the tip is no longer inside the target: new work (a mere move is not enough)
          }
          if (v.verdict === 'merged') {
            // An unmoved branch is an ancestor of its target too, so "merged" needs the link-time record to mean anything.
            if (b.linkState === 'merged-before-link' || b.linkState === 'merged-at-first-sight') {
              const when = b.linkState === 'merged-before-link' ? 'when it was linked' : 'when it was first seen';
              v = { ...v, verdict: 'merged-before-link', certain: true, reason: `the branch was already contained in the target ${when}; confirm only if it had real work` };
            } else if (!b.registeredTargetSha) v = { ...v, verdict: 'unknown', certain: false, reason: 'no link-time record of the target (branch unlink, then link it again)' };
            else if (git.ownCommits(project.repoPath, v.tip, [b.registeredTargetSha, b.registeredUpstreamSha]) === 0) v = { ...v, verdict: 'unstarted', reason: 'the branch has no commits of its own beyond the target (and its upstream) it was linked against' };
            // Known limit: a branch stacked on another feature branch counts the parent's commits as its own, so once the parent
            // merges, this branch looks like real work that merged. Stacked branches need --confirm-merged.
            else if (!b.seenUnmerged) v = { ...v, verdict: 'merged-before-link', certain: true, reason: 'this branch was never seen with work of its own (it may have been updated from the target, or be stacked on another branch: stacked branches need --confirm-merged); confirm only if it had real work' };
          }
        } catch (err) {
          if (!(err instanceof GitError)) throw err;
          v = { verdict: 'unknown', reason: err.message, certain: false };    // includes a recorded sha that git no longer knows
        }
        return { branch: b.branch, target: b.target, role: b.role, ...v };
      });
      const vs = results.map((r) => r.verdict);
      const sure = (v) => v === 'merged' || v === 'merged-rebased' || v === 'merged-before-link';
      let outcome = vs.includes('unknown') ? 'unknown' : vs.includes('unstarted') ? 'unstarted'
        : vs.every(sure) ? (vs.includes('merged-before-link') ? 'merged-before-link' : 'merged')
          : vs.every((v) => sure(v) || v === 'merged-squash-probable') ? 'probable' : 'unmerged';
      const done = withLock(pdir(pid), () => {
        const task = getTask(pid, tid);
        if ((task.rev ?? 0) !== (task0.rev ?? 0) || (readBranches(pid).rev ?? 0) !== (bf0.rev ?? 0)) return null;   // changed under us: read again
        if (evidence) {
          if (outcome !== 'merged-before-link') fail('illegal', `a confirmation only applies to a branch that was merged before it was linked or first seen (verify says: ${outcome})`);
          if (!['ACTIVE', 'REVIEW_READY', 'MERGED'].includes(task.status)) fail('illegal', `${tid} is ${task.status}: only an ACTIVE or REVIEW_READY task can be confirmed merged (set it ACTIVE first)`);
        }
        let changed = false;
        if (task.status === 'MERGED') { if (!['merged', 'merged-before-link'].includes(outcome)) outcome = outcome === 'unknown' ? 'unknown' : 'contradicted'; }   // a claim that Git does not back
        // Decision (Handler): Git confirming the merge is enough to go from ACTIVE straight to MERGED, no REVIEW_READY step needed.
        else if (outcome === 'merged' && ['ACTIVE', 'REVIEW_READY'].includes(task.status)) { pushHistory(task, 'MERGED', by, 'verified against Git'); changed = true; }
        else if (outcome === 'merged-before-link' && evidence) { pushHistory(task, 'MERGED', by, `merged before link or first sight, confirmed: ${evidence}`); changed = true; }
        else if (outcome === 'probable' && task.status === 'ACTIVE') { pushHistory(task, 'REVIEW_READY', by, 'probably squash-merged: confirm the merge'); changed = true; }
        if (linksChanged) writeJson(bfile(pid), bf0, { expectRev: bf0.rev ?? 0 });
        if (changed) { writeJson(tfile(pid, tid), task, { expectRev: task0.rev ?? 0 }); touch(pid); }
        return { outcome, task, branches: results, changed };
      });
      if (done) return done;
    }
    return fail('busy', `${tid} or its branch links kept changing while verifying; try again`);
  }

  /** Remove a branch link (the task and its handoffs stay). Needed to redo a link, e.g. one made before the link-time record existed. */
  function unlinkBranch(pid, branch) {
    checkBranch(branch);
    return withLock(pdir(pid), () => {
      const bf = readBranches(pid);
      const i = bf.branches.findIndex((b) => sameBranch(b.branch, branch));
      if (i < 0) fail('not found', `branch ${branch} is not linked`);
      const [gone] = bf.branches.splice(i, 1);
      const next = bf.branches.find((b) => b.taskId === gone.taskId && b.role === 'secondary');
      if (gone.role === 'primary' && next) next.role = 'primary';          // the task keeps a primary branch
      writeJson(bfile(pid), bf);
      touch(pid);
      return gone;
    });
  }

  /**
   * Restore a corrupt file from its .bak. The current file is always kept first, as <file>.corrupt-<timestamp>.
   * A file that still parses is not touched unless { force: true } (that would roll back good data).
   * rel: a path inside the project folder.
   */
  function recover(pid, rel, { force = false } = {}) {
    const file = resolve(pdir(pid), rel);
    if (!file.startsWith(resolve(pdir(pid)) + (process.platform === 'win32' ? '\\' : '/')) || !file.endsWith('.json')) fail('invalid', 'recover only works on .json files inside the project');
    return withLock(pdir(pid), () => {
      if (!existsSync(`${file}.bak`)) fail('not found', `no ${file}.bak to restore`);
      if (!force && existsSync(file)) {
        let parses = true;
        try { JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { parses = false; }
        if (parses) fail('exists', `${file} is valid JSON; restoring the older .bak would roll it back. Pass force to do it anyway`);
      }
      JSON.parse(readFileSync(`${file}.bak`, 'utf8'));                       // the backup must itself be valid
      let kept = null;
      if (existsSync(file)) { kept = `${file}.corrupt-${stampName(now())}-${randomBytes(2).toString('hex')}`; copyFileSync(file, kept); }
      copyFileSync(`${file}.bak`, file);
      return { restored: file, kept };
    });
  }

  return {
    home, git,
    addProject, getProject, listProjects, projectForPath,
    newTask, getTask, listTasks, updateTask, setStatus,
    linkBranch, unlinkBranch, adoptBranch, listBranches, branchReport,
    checkpoint, listHandoffs, latestHandoff, resume, verify, recover,
  };
}
