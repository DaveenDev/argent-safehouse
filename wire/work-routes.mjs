// Wire routes for the Work Registry (design sections 8 and 9). Same guards as /todo: Host check (in server.mjs), boss token,
// same-origin proof on GET too, Origin on POST, JSON only, body cap 16 KB, rate limit on POST. The routes call the registry module and
// wire/work-audit.mjs, the same code bin/work.mjs uses, so the CLI and the Wire always agree.
//   GET  /work/projects                              registered projects
//   GET  /work/<project>                             tasks, branches with live Git facts, unregistered branches, audit
//   GET  /work/<project>/audit                       the audit alone
//   GET  /work/<project>/tasks/<id>                  one task, its branches, latest handoff, handoff list
//   POST /work/projects                              {name, repoPath, id?, prefix?, defaultBranch?}  (repoPath: absolute, existing, has .git)
//   POST /work/<project>/tasks/<id>                  update fields (title, objective, description, kind, priority, nextAction, acceptance, completed, remaining, blockers)
//   POST /work/<project>/tasks/<id>/status           {status, reason?, supersededBy?, reopen?}  (MERGED is never accepted: only verify sets it)
//   POST /work/<project>/tasks/<id>/verify           {}  asks Git, may move the task to MERGED or REVIEW_READY
//   POST /work/<project>/checkpoint                  {taskId?, branch?, sessionId?, objective?, completed?, ...}  (never takes a folder)
//   POST /work/<project>/adopt                       {branch, taskId?, title?, target?, reason?}
//   wc bridge (hook token, wire/work-bridge.mjs): GET /work/capabilities, POST /work/tasks, POST /work/tasks/<id>/checkpoint
// Fail soft: any registry, Git or corrupt-file error answers JSON with a status code; nothing here throws into the Wire.
import { statSync, existsSync, realpathSync } from 'node:fs';
import { join, isAbsolute, resolve } from 'node:path';
import { WorkError } from './work-registry.mjs';
import { GitError } from './git-facts.mjs';
import { auditProject, PROBE_MAX } from './work-audit.mjs';
import { createWorkBridge } from './work-bridge.mjs';

export const WORK_BODY = 16 * 1024;          // bytes accepted by POST /work/*
export const WORK_RATE = 60;                 // POST /work/* per minute
// GET /work/<project> is rebuilt at most every 3 s (it runs Git); any POST clears it. ARGENT_WORK_CACHE_MS lengthens it: tests only, ignored unless ARGENT_TEST=1
const CACHE_MS = process.env.ARGENT_TEST === '1' && Number(process.env.ARGENT_WORK_CACHE_MS) > 0 ? Number(process.env.ARGENT_WORK_CACHE_MS) : 3000;
const CODES = { invalid: 400, 'too long': 400, 'not found': 404, exists: 409, illegal: 409, conflict: 409, busy: 409, corrupt: 409,
  unregistered: 409, 'no branch': 409, git: 502, unreadable: 500 };
const LIVE_MAX = 8, LIVE_BUDGET_MS = 4000;   // running-session folders checked per GET /work/projects, and the time they may take together
const TASK_FIELDS = ['title', 'objective', 'description', 'kind', 'priority', 'nextAction', 'acceptance', 'completed', 'remaining', 'blockers'];
const CHECKPOINT_FIELDS = ['taskId', 'branch', 'sessionId', 'accountHint', 'objective', 'completed', 'incomplete', 'blockers', 'decisions', 'tests', 'nextAction'];

/** deps: reg (a work registry), checks { originOk, sameOrigin, bossOk, hookOk }, readJson(req, max), send(res, code, obj). */
export function createWorkRoutes({ reg, checks, readJson, send, rate = WORK_RATE, bodyMax = WORK_BODY, now = Date.now, liveFolders = () => [] }) {
  let hits = [];
  const cache = new Map();                   // project views, by project id
  const auditCache = new Map();              // audits, by project id (a separate map: ids are decoded, so no key trick can collide)
  // Error messages may carry the store's folder; the page gets a neutral name instead of a path on disk. The registry joins paths
  // (backslashes on Windows) even when ARGENT_WORK_HOME was given as C:/x/store or ./store, so every spelling of the folder is scrubbed.
  const homes = [...new Set([String(reg.home), resolve(String(reg.home))].flatMap((h) => [h, h.replace(/\\/g, '/'), h.replace(/\//g, '\\')]))].sort((x, y) => y.length - x.length);
  const clean = (s) => homes.reduce((t, h) => t.split(h).join('<work store>'), String(s));

  /** The audit with every text field scrubbed: a message may carry the store path (readJson) or a repo path (git stderr). */
  function auditView(pid) {
    const a = auditProject(reg, pid, { now });
    return { ...a, findings: a.findings.map((f) => ({ ...f, message: clean(f.message), suggest: clean(f.suggest) })), ...(a.gitError ? { gitError: clean(a.gitError) } : {}) };
  }

  function fail(res, err) {
    if (err instanceof WorkError) return send(res, CODES[err.code] ?? 500, { error: err.code, message: clean(err.message) });
    if (err instanceof GitError) return send(res, 502, { error: 'git', message: clean(err.message) });
    return send(res, 500, { error: 'internal' });
  }

  const bridge = createWorkBridge({ reg, checks, readJson, send, fail: (res, err) => fail(res, err), rate, bodyMax, now });
  const RESERVED_IDS = ['projects', 'capabilities', 'tasks'];       // path words of the routes above: a project may not take one

  const slimTask = (t) => ({ id: t.id, title: t.title, kind: t.kind, status: t.status, priority: t.priority, nextAction: t.nextAction, updatedAt: t.updatedAt, supersededBy: t.supersededBy });

  /** Registered branches with live Git facts: exists, tip, merge verdict, and, when checked out somewhere, the dirty counts. */
  function liveBranches(pid, project, report) {
    const git = reg.git;
    let trees = [];
    try { trees = git.worktrees(project.repoPath); } catch { /* facts are optional */ }
    return report.registered.map((b, i) => {
      const out = { ...b };
      if (i >= PROBE_MAX || !b.exists) return out;
      try { const v = git.mergeVerdict(project.repoPath, b.branch, b.target); out.verdict = v.verdict; out.certain = v.certain; if (v.reason) out.verdictReason = clean(v.reason); } catch { out.verdict = 'unknown'; }
      const w = trees.find((x) => x.branch === b.branch);
      if (w) {
        try {
          const s = git.snapshot(w.path);
          out.checkedOut = { folder: w.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop(), dirty: s.staged.length + s.modified.length + s.untracked.length, ahead: s.ahead, behind: s.behind };
        } catch { /* optional */ }
      }
      return out;
    });
  }

  function projectView(pid) {
    const project = reg.getProject(pid);
    const { tasks, problems } = reg.listTasks(pid);
    const report = reg.branchReport(pid);
    return {
      project, tasks: tasks.map(slimTask), problems: problems.map((p) => ({ file: p.file, message: clean(p.message) })),
      branches: liveBranches(pid, project, report), unregistered: report.unregistered, ...(report.gitError ? { gitError: clean(report.gitError) } : {}),
      audit: auditView(pid),
    };
  }

  function taskView(pid, tid) {
    const task = reg.getTask(pid, tid);
    const branches = reg.listBranches(pid).filter((b) => b.taskId === tid);
    const latestHandoff = reg.latestHandoff(pid, tid, { source: 'manual' }) ?? reg.latestHandoff(pid, tid);   // the narrative comes from the deliberate checkpoint; an auto one only when none exists
    let handoffs = [];
    try { handoffs = reg.listHandoffs(pid, tid).slice(-10).reverse().map((h) => ({ at: h.at, source: h.source, sessionId: h.sessionId, branch: h.branch })); } catch { /* a bad handoff file is skipped */ }
    if (latestHandoff) delete latestHandoff.file;                       // a path on disk is not the page's business
    return { task, branches, latestHandoff, handoffs };
  }

  /** Running session folders that belong to a registered project: [{ folder, project }]. `folder` is the string the session already
   *  has (the page holds it too), `project` the id. A junction, an 8.3 name, a different case or a git worktree of a registered repo
   *  all count (reg.projectForPath). Bounded: at most LIVE_MAX folders and LIVE_BUDGET_MS in all, each answer kept for CACHE_MS; fail-soft. */
  let liveCache = { at: -Infinity, key: '', value: [] };
  function liveRegistered() {
    try {
      const folders = [...new Set((liveFolders() ?? []).filter((f) => typeof f === 'string' && f))].slice(0, LIVE_MAX);
      const key = folders.join('\0');
      if (liveCache.key === key && now() - liveCache.at < CACHE_MS) return liveCache.value;
      const stop = Date.now() + LIVE_BUDGET_MS, out = [];
      for (const folder of folders) {
        if (Date.now() > stop) break;
        try { const p = reg.projectForPath(folder, { deadlineAt: stop }); if (p) out.push({ folder, project: p.id }); } catch { /* this folder stays unregistered */ }
      }
      liveCache = { at: now(), key, value: out };
      return out;
    } catch { return []; }
  }

  const pick = (m, keys) => Object.fromEntries(keys.filter((k) => m[k] !== undefined).map((k) => [k, m[k]]));
  const strOr = (v) => (typeof v === 'string' ? v : undefined);

  async function post(req, res, parts, m) {
    const by = 'wire';
    const [a, b, c, d] = parts;
    if (a === 'projects' && parts.length === 1) {
      if (typeof m.repoPath !== 'string' || !isAbsolute(m.repoPath)) return send(res, 400, { error: 'invalid', message: 'repoPath must be an absolute path' });
      // Network paths (UNC, \\?\UNC, //host) are refused before any file call: touching one can hang or leak credentials.
      if (/^[\\/]{2}/.test(m.repoPath)) return send(res, 400, { error: 'invalid', message: 'repoPath must be a local folder, not a network path' });
      let real = null;
      try { if (statSync(m.repoPath).isDirectory()) real = realpathSync.native(m.repoPath); } catch { /* not there */ }
      if (real && /^[\\/]{2}/.test(real)) return send(res, 400, { error: 'invalid', message: 'repoPath resolves to a network path' });
      if (!real || !existsSync(join(real, '.git'))) return send(res, 400, { error: 'invalid', message: 'repoPath must be an existing folder that holds a Git repository' });
      if (RESERVED_IDS.includes(m.id)) return send(res, 400, { error: 'invalid', message: 'that project id is reserved' });
      const p = reg.addProject({ name: strOr(m.name), repoPath: real, id: strOr(m.id), prefix: strOr(m.prefix), defaultBranch: strOr(m.defaultBranch) });
      return send(res, 200, { project: p });
    }
    const pid = a;
    if (b === 'tasks' && c && !d) return send(res, 200, { task: reg.updateTask(pid, c, pick(m, TASK_FIELDS), { by }) });
    if (b === 'tasks' && c && d === 'status') {
      if (typeof m.status !== 'string') return send(res, 400, { error: 'invalid', message: 'status is required' });
      return send(res, 200, { task: reg.setStatus(pid, c, m.status.toUpperCase(), { reason: strOr(m.reason), supersededBy: strOr(m.supersededBy), reopen: m.reopen === true, by }) });
    }
    if (b === 'tasks' && c && d === 'verify' && parts.length === 4) {
      const r = reg.verify(pid, c, { by });
      return send(res, 200, { outcome: r.outcome, changed: r.changed, task: r.task, branches: r.branches.map((x) => (x.reason ? { ...x, reason: clean(x.reason) } : x)) });
    }
    if (b === 'checkpoint' && parts.length === 2) {
      const o = pick(m, CHECKPOINT_FIELDS);
      o.sessionId = o.sessionId ?? 'wire';
      o.source = m.source === 'auto' ? 'auto' : 'manual';
      const r = reg.checkpoint(pid, o);                                 // no cwd: Git facts always come from the registered repo
      return send(res, 200, { handoff: r.handoff, task: slimTask(r.task) });
    }
    if (b === 'adopt' && parts.length === 2) {
      if (typeof m.branch !== 'string') return send(res, 400, { error: 'invalid', message: 'branch is required' });
      const r = reg.adoptBranch(pid, m.branch, { taskId: strOr(m.taskId), title: strOr(m.title), target: strOr(m.target), reason: strOr(m.reason), by });
      return send(res, 200, r);
    }
    return send(res, 404, { error: 'not found' });
  }

  async function handle(req, res, url) {
    try {
      const isGet = req.method === 'GET';
      let early = null;                                                 // the wc bridge: hook token, checked inside, before any boss-page guard
      try { early = bridge.match(req.method, url.slice('/work'.length).split('/').filter(Boolean).map(decodeURIComponent)); } catch { /* the normal path answers bad path */ }
      if (early) return await bridge.handle(req, res, early, () => { cache.clear(); auditCache.clear(); reg.git.clearCache?.(); });
      if (!isGet && req.method !== 'POST') return send(res, 405, { error: 'method' });
      if (isGet ? !checks.sameOrigin(req) : !checks.originOk(req)) return send(res, 403, { error: 'origin' });
      if (!checks.bossOk(req)) return send(res, 401, { error: 'boss token' });
      let parts;
      try { parts = url.slice('/work'.length).split('/').filter(Boolean).map(decodeURIComponent); }
      catch { return send(res, 400, { error: 'bad path' }); }
      if (parts.length === 0) return send(res, 404, { error: 'not found' });

      if (isGet) {
        const [a, b, c] = parts;
        if (a === 'projects' && parts.length === 1) return send(res, 200, { projects: reg.listProjects().map((p) => ({ id: p.id, name: p.name, prefix: p.prefix, repoPath: p.repoPath, defaultBranch: p.defaultBranch, lastActivity: p.lastActivity })), liveRegistered: liveRegistered() });
        if (parts.length === 1) {
          const hit = cache.get(a);
          if (hit && now() - hit.at < CACHE_MS) return send(res, 200, hit.value);
          const value = projectView(a);
          cache.set(a, { at: now(), value });
          return send(res, 200, value);
        }
        if (parts.length === 2 && b === 'audit') {
          const hit = auditCache.get(a);
          if (hit && now() - hit.at < CACHE_MS) return send(res, 200, hit.value);
          const value = auditView(a);
          auditCache.set(a, { at: now(), value });
          return send(res, 200, value);
        }
        if (parts.length === 3 && b === 'tasks') return send(res, 200, taskView(a, c));
        return send(res, 404, { error: 'not found' });
      }

      if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] ?? ''))) return send(res, 415, { error: 'json only' });
      const t = now();
      hits = hits.filter((x) => t - x < 60_000);
      if (hits.length >= rate) return send(res, 429, { error: 'slow down' });
      hits.push(t);
      const body = await readJson(req, bodyMax);
      if (body.tooBig) return send(res, 413, { error: 'too big' });
      const m = body.json;
      if (!m || typeof m !== 'object' || Array.isArray(m)) return send(res, 400, { error: 'bad json' });
      cache.clear(); auditCache.clear();
      reg.git.clearCache?.();                                           // after a write, the next read sees fresh Git facts too
      return await post(req, res, parts, m);
    } catch (err) {
      if (!(err instanceof WorkError) && !(err instanceof GitError) && process.env.ARGENT_DEBUG) console.error('work route failed:', err);
      return fail(res, err);
    }
  }

  return { handle };
}
