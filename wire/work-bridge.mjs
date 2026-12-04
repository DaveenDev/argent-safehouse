// The "wc bridge": three Wire routes for the work-continuity plugin (wc), which mirrors its local tasks and checkpoints here.
//   GET  /work/capabilities                  {workRegistry: true, ...}: wc's probe ("Argent Work Registry operational")
//   POST /work/tasks                         wc: {project, title, branch?, objective?, id?, status?}  ->  {id, ...}
//   POST /work/tasks/<id>/checkpoint         wc: its checkpoint record (kind, session, git.branch, completed, remaining, ...)  ->  {ok, ...}
// Auth is the HOOK token (x-argent-token), not the boss token: wc runs from hooks and the CLI and has no browser page. Nothing else is
// reachable with that token through /work. Every write goes through the registry core (newTask, linkBranch, setStatus, checkpoint):
// this file adds no way to write to disk. Same body cap and rate as the other /work POSTs, counted in its own window so wc cannot
// use up the boss page's budget. The bridge never registers a project, never takes a folder, never sets MERGED or a closing status.
//   wc project key  ->  Argent project: the key is the Argent project id, or "<id>-<8 hex>" (wc appends a hash of the repo).
//   wc task id      ->  stored as the task's `external`; a wc id (wc-003) or an Argent id (ARG-001) both find the task again, so a retry is safe.
//   wc checkpoint   ->  source "auto" (Git facts only) unless wc says kind "manual"; only a manual one carries narrative into the task.
import { validBranch } from './git-facts.mjs';
import { sameBranch, TERMINAL } from './work-registry.mjs';

const ID_RE = /^[A-Za-z0-9][\w.-]{0,63}$/;           // wc-003, ARG-001: no slash, no colon, so never a path
const TASK_RE = /^[A-Z]{2,5}-\d{3,6}$/;
const HASH_SUFFIX = /-[0-9a-f]{8}$/;
const PATHY = /^[\\/]{2}|^[a-zA-Z]:|\\|\0/;            // UNC, drive letter, backslash, NUL: never valid in an id, key or branch here
const LIST_MAX = 50, ITEM_MAX = 500, TEXT_MAX = 2000;
// wc statuses the bridge may create. Terminal states need a reason or Git proof, so they are refused.
const CREATE_STATUS = { planned: 'PLANNED', active: 'ACTIVE', paused: 'PAUSED', blocked: 'BLOCKED', 'review-ready': 'REVIEW_READY' };

const SESSION_OK = /^[\w.-]{1,60}$/;
// A task the bridge created but could not link to its branch is closed with this reason; lookups skip it, so a retry starts clean.
const ROLLBACK = 'wc bridge: could not link the branch';
const live = (t) => !(t.status === 'ABANDONED' && t.history?.at(-1)?.reason === ROLLBACK);

class Bad extends Error { constructor(message, code = 'invalid') { super(message); this.code = code; } }
const bad = (m) => { throw new Bad(m); };

function optText(v, max, field) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') bad(`${field} must be text`);
  if (v.length > max) bad(`${field} is over ${max} characters`);
  return v;
}
function optId(v, field) {
  const s = optText(v, 64, field);
  if (s === undefined) return undefined;
  if (PATHY.test(s) || !ID_RE.test(s)) bad(`${field} is not a usable id`);
  return s;
}
function optList(v, field) {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) bad(`${field} must be a list of text`);
  if (v.length > LIST_MAX) bad(`${field} has more than ${LIST_MAX} entries`);
  return v.map((x) => { if (typeof x !== 'string') bad(`${field} must hold text only`); if (x.length > ITEM_MAX) bad(`${field} entry is over ${ITEM_MAX} characters`); return x; });
}
function optBranch(v, field) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || PATHY.test(v) || !validBranch(v)) bad(`${field} is not a usable branch name`);
  return v;
}

/** deps: reg, checks { hookOk }, readJson(req, max), send(res, code, obj), fail(res, err) (maps WorkError/GitError), clean(text). */
export function createWorkBridge({ reg, checks, readJson, send, fail, rate, bodyMax, now = Date.now, manualOk = () => process.env.ARGENT_WC_MANUAL === '1' }) {
  let hits = [];

  /** The Argent project for a wc key. Exact id first, then the key without wc's 8-hex hash. Never creates one. */
  function resolveProject(key) {
    const k = optId(key, 'project');
    if (!k) bad('project is required');
    const all = reg.listProjects();
    const p = all.find((x) => x.id === k) ?? all.find((x) => HASH_SUFFIX.test(k) && x.id === k.replace(HASH_SUFFIX, ''));
    if (!p) throw new Bad('no registered Argent project for that key', 'not found');
    return p.id;
  }

  /** The task wc created under this wc id: matched by the task's `external` only. A live task beats an abandoned one. null when none. */
  function findByExternal(pid, id) {
    const all = reg.listTasks(pid).tasks.filter((t) => t.external === id && live(t));
    return all.find((t) => t.status !== 'ABANDONED') ?? all[0] ?? null;
  }

  /**
   * The task a checkpoint may go to: the wc id through `external`, or the Argent id wc was given back, but only for a task the bridge
   * created (it has an `external`). A task made by the boss or the CLI has none, so the token holder cannot write to it: same 404 as unknown.
   */
  function findForCheckpoint(pid, id) {
    const ext = findByExternal(pid, id);
    if (ext) return ext;
    if (!TASK_RE.test(id)) return null;
    try { const t = reg.getTask(pid, id); return live(t) && t.external ? t : null; } catch (e) { if (e?.code !== 'not found') throw e; return null; }
  }

  /** Scrub every registered repo folder (any slash style) out of text that goes back to the caller. */
  function scrubRepos(text) {
    let out = String(text);
    try {
      const forms = reg.listProjects().flatMap((p) => [p.repoPath, p.repoPath.replace(/\\/g, '/'), p.repoPath.replace(/\//g, '\\')]).filter(Boolean).sort((a, b) => b.length - a.length);
      for (const f of forms) out = out.split(f).join('<repo>');
    } catch { /* the message goes out unscrubbed only if the registry cannot be listed, which also means no paths to leak */ }
    return out;
  }

  function createTask(m) {
    const pid = resolveProject(m.project ?? m.projectKey);
    const id = optId(m.id, 'id');
    const title = optText(m.title, 200, 'title');
    if (!title || !title.trim()) bad('title is required');
    const objective = optText(m.objective, TEXT_MAX, 'objective');
    const branch = optBranch(m.branch, 'branch');
    const want = m.status === undefined || m.status === null ? 'active' : typeof m.status === 'string' ? m.status.trim().toLowerCase().replace(/[\s_]+/g, '-') : bad('status must be text');
    if (!CREATE_STATUS[want]) bad(`status must be one of ${Object.keys(CREATE_STATUS).join(', ')}`);
    // A retry (reconcile) must not duplicate: the same wc id, or a branch that already has a task, answers with that task.
    // This whole function is synchronous (the registry's lock waits with Atomics), so two requests in this Wire never interleave.
    const links = branch ? reg.listBranches(pid) : [];
    const linked = branch ? links.find((b) => sameBranch(b.branch, branch)) : null;       // the registry's own case rule
    let task = id ? findByExternal(pid, id) : null;
    // An id in Argent form that names an existing task which wc did not create under that id is never touched (no repair, no link).
    if (!task && id && TASK_RE.test(id)) {
      let other = null;
      try { other = reg.getTask(pid, id); } catch (e) { if (e?.code !== 'not found') throw e; }
      if (other) throw new Bad('no such task', 'not found');
    }
    if (task) {
      // A task an earlier call left without its branch: repair it now (a failure here is a clear 409 from the registry).
      if (branch && !linked && !TERMINAL.includes(task.status) && !reg.listBranches(pid).some((b) => b.taskId === task.id)) reg.linkBranch(pid, task.id, branch, { by: 'wc' });
      return { id: task.id, projectId: pid, title: task.title, status: task.status, existed: true };
    }
    if (linked) { task = reg.getTask(pid, linked.taskId); return { id: task.id, projectId: pid, title: task.title, status: task.status, existed: true }; }
    const first = CREATE_STATUS[want] === 'PLANNED' ? 'PLANNED' : 'ACTIVE';
    task = reg.newTask(pid, { title, objective, status: first, ...(id ? { external: id } : {}) }, { by: 'wc' });
    if (branch) {
      try { reg.linkBranch(pid, task.id, branch, { by: 'wc' }); }
      catch (e) { try { reg.setStatus(pid, task.id, 'ABANDONED', { reason: ROLLBACK, by: 'wc' }); } catch { /* the task stays; the repair path above finishes it on retry */ } throw e; }
    }
    if (CREATE_STATUS[want] !== first) task = reg.setStatus(pid, task.id, CREATE_STATUS[want], { reason: 'created by wc', by: 'wc' });
    return { id: task.id, projectId: pid, title: task.title, status: task.status, existed: false };
  }

  function checkpoint(urlId, m) {
    const tid = optId(urlId, 'task id');
    const pid = resolveProject(m.projectKey ?? m.project);
    const task = findForCheckpoint(pid, tid);
    if (!task) throw new Bad('no such task', 'not found');
    const kind = m.kind === undefined || m.kind === null ? 'auto' : m.kind;
    if (kind !== 'auto' && kind !== 'manual') bad('kind must be auto or manual');
    if (kind === 'manual' && !manualOk()) throw new Bad('manual checkpoints are off on this Wire (set ARGENT_WC_MANUAL=1 to allow them); send kind auto', 'manual off');
    if (m.git !== undefined && m.git !== null && (typeof m.git !== 'object' || Array.isArray(m.git))) bad('git must be an object');
    const branch = optBranch(m.git?.branch, 'git.branch') ?? reg.listBranches(pid).find((b) => b.taskId === task.id)?.branch;
    if (!branch) bad('the checkpoint has no branch and the task has none linked');
    const session = optText(m.session, 64, 'session');
    if (session !== undefined && !SESSION_OK.test(session)) bad('session may only use letters, digits, dot, dash, underscore (max 60)');
    // The registry records this id as the author ("by") of every item. Always prefixed, so a caller cannot pose as wire, cli or verify.
    const o = { taskId: task.id, branch, sessionId: `wc-${session ?? 'session'}`, source: kind };
    const completed = optList(m.completed, 'completed'), remaining = optList(m.remaining, 'remaining'), blockers = optList(m.blockers, 'blockers');
    const decisions = optList(m.decisions, 'decisions');
    const nextAction = optText(m.nextAction, TEXT_MAX, 'nextAction');
    let tests;
    if (m.tests !== undefined && m.tests !== null) {
      if (typeof m.tests !== 'object' || Array.isArray(m.tests)) bad('tests must be an object');
      const executed = optList(m.tests.executed, 'tests.executed') ?? [], passed = optList(m.tests.passed, 'tests.passed') ?? [], failed = optList(m.tests.failed, 'tests.failed') ?? [];
      tests = executed.map((command) => ({ command, result: failed.includes(command) ? 'failed' : passed.includes(command) ? 'passed' : 'run' }));
    }
    if (completed) o.completed = completed;
    if (remaining) o.incomplete = remaining;
    if (blockers) o.blockers = blockers;
    if (decisions) o.decisions = decisions.map((text) => ({ text }));
    if (tests) o.tests = tests;
    if (nextAction) o.nextAction = nextAction;
    const r = reg.checkpoint(pid, o);                       // no cwd: Git facts come from the registered repo, never from the caller
    return { ok: true, taskId: task.id, projectId: pid, source: r.handoff.source, handoff: { at: r.handoff.at, branch: r.handoff.branch, sessionId: r.handoff.sessionId } };
  }

  /** Which bridge route is this? { op, id? } or null (not ours: the normal /work handler takes it). parts are decoded path segments. */
  function match(method, parts) {
    if (method === 'GET' && parts.length === 1 && parts[0] === 'capabilities') return { op: 'capabilities' };
    if (method !== 'POST') return null;
    if (parts.length === 1 && parts[0] === 'tasks') return { op: 'task' };
    if (parts.length === 3 && parts[0] === 'tasks' && parts[2] === 'checkpoint') return { op: 'checkpoint', id: parts[1] };
    return null;
  }

  async function handle(req, res, route, onWrite) {
    try {
      if (!checks.hookOk?.(req)) return send(res, 401, { error: 'hook token' });
      if (route.op === 'capabilities') {
        return send(res, 200, {
          workRegistry: true, registry: true, bridge: 'wc', version: 1,
          routes: ['GET /work/capabilities', 'POST /work/tasks', 'POST /work/tasks/<id>/checkpoint'],
          limits: { bodyBytes: bodyMax, perMinute: rate }, checkpointSource: { default: 'auto', manual: manualOk() },
        });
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
      onWrite();
      return send(res, 200, route.op === 'task' ? createTask(m) : checkpoint(route.id, m));
    } catch (err) {
      if (err instanceof Bad) return send(res, err.code === 'not found' ? 404 : err.code === 'manual off' ? 403 : 400, { error: err.code, message: scrubRepos(err.message) });
      if (process.env.ARGENT_DEBUG && !(err?.name === 'WorkError' || err?.name === 'GitError')) console.error('wc bridge failed:', err);
      if (err?.message) err.message = scrubRepos(err.message);
      return fail(res, err);
    }
  }

  return { match, handle };
}
