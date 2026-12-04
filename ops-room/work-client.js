// Work drawer client: talks to the Wire's /work/* routes. No DOM. `fetch` and the token are injected (tests pass fakes).
// Every method resolves to { ok: true, data } or { ok: false, kind, status, message }: it never throws, and `message` is plain text
// for the page (the Wire's own message is used only for 400/409 rules, and it never holds a store path).

export const MIN_POLL_MS = 10_000;     // the Wire runs Git inside its process: a drawer must not ask faster than this

/** Pure: error answer -> { kind, message }. `body` is the parsed JSON error body or null. */
export function mapError(status, body) {
  const said = typeof body?.message === 'string' ? body.message : '';
  if (status === 401) return { kind: 'forbidden', message: 'The Wire restarted or this page lost its token. Reload the page.' };
  if (status === 403) return { kind: 'forbidden', message: 'The Wire refused this page (origin check). Reload the page from the Wire\'s own address.' };
  if (status === 404) return { kind: 'notfound', message: said || 'Not found: the project, task or branch is gone. Refresh the list.' };
  if (status === 409 && body?.error === 'corrupt') return { kind: 'corrupt', message: 'A file in the work store is damaged, so changes are refused. Restore it from its backup with the command below, then refresh.' };
  if (status === 409) return { kind: 'refused', message: said || 'The registry refused that change.' };
  if (status === 400) return { kind: 'invalid', message: said || 'The Wire did not accept that request.' };
  if (status === 413 || status === 415) return { kind: 'invalid', message: 'The Wire did not accept that request.' };
  if (status === 429) return { kind: 'busy', message: 'Too many requests. Wait a minute, then try again.' };
  if (status === 502) return { kind: 'git', message: 'Git failed on the Wire\'s side. Check the repository folder, then refresh.' };
  if (status === 500) return { kind: 'corrupt', message: 'The Wire could not read the work store. A file may be damaged: restore it with the command below, then refresh.' };
  return { kind: 'server', message: `The Wire refused (${status}).` };
}

export const NETWORK_ERROR = Object.freeze({ kind: 'network', message: 'Cannot reach the Wire.' });

/** `token` is a function returning the boss token (read fresh each call). Ids are encoded, never concatenated raw. */
export function createWorkClient({ fetch: f = globalThis.fetch?.bind(globalThis), token = () => '' } = {}) {
  async function call(method, path, body) {
    const headers = { 'x-argent-boss': token() };
    const init = { method, headers, cache: 'no-store' };
    if (method === 'POST') { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body ?? {}); }
    let r;
    try { r = await f(path, init); } catch { return { ok: false, status: 0, ...NETWORK_ERROR }; }
    let json = null;
    try { json = await r.json(); } catch { /* an empty or non-JSON body */ }
    if (!r.ok) return { ok: false, status: r.status, ...mapError(r.status, json) };
    if (!json || typeof json !== 'object') return { ok: false, status: r.status, kind: 'server', message: 'The Wire sent an answer the page cannot read.' };
    return { ok: true, status: r.status, data: json };
  }
  const e = encodeURIComponent;
  return {
    projects: () => call('GET', '/work/projects'),
    project: (pid) => call('GET', `/work/${e(pid)}`),
    task: (pid, tid) => call('GET', `/work/${e(pid)}/tasks/${e(tid)}`),
    verify: (pid, tid) => call('POST', `/work/${e(pid)}/tasks/${e(tid)}/verify`, {}),
    adopt: (pid, branch) => call('POST', `/work/${e(pid)}/adopt`, { branch }),
    /** Register a repo. The Wire's 409 'exists' is either a taken project id or a taken prefix: told apart by its message. */
    register: async (name, repoPath) => {
      const r = await call('POST', '/work/projects', { name, repoPath });
      if (r.ok) return r;
      return { ...r, message: registerMessage(r.status, r.kind, r.message, name) };
    },
  };
}

/** Pure: plain text for a refused register. `said` is the Wire's own message (never holds a store path). */
export function registerMessage(status, kind, said, name = '') {
  if (status === 409 && kind === 'refused') {
    const pre = /prefix ([A-Z]{2,5}) is already used/.exec(said ?? '');
    if (pre) return `The prefix ${pre[1]} is already used by another project, so "${name}" was not registered. Register it with the CLI and pick a free prefix: ${REGISTER_PREFIX_HINT}`;
    if (/already exists/.test(said ?? '')) return 'That project is already registered (same name or id). Press Refresh.';
    return said || 'The registry refused that change.';
  }
  if (status === 400 && /repoPath|Git repository/.test(said ?? '')) return 'That folder cannot be registered: it must be an existing local folder that holds a Git repository.';
  return said;
}
const REGISTER_PREFIX_HINT = 'node bin/work.mjs project add "My project" --path "C:\\path\\to\\your\\repo" --prefix ABC';

/**
 * Poller: runs `run` every `ms` (never below MIN_POLL_MS) only while started and `visible()` is true. A tick that finds the page hidden
 * is skipped (not queued); `kick()` runs now when allowed. Timers are injected so tests can read the delay that was asked for.
 */
export function createPoller({ run, visible = () => true, ms = MIN_POLL_MS, setTimer = setInterval, clearTimer = clearInterval, now = Date.now } = {}) {
  const every = Math.max(MIN_POLL_MS, Number.isFinite(ms) ? ms : MIN_POLL_MS);
  let id = null, started = false, last = -Infinity;
  const go = () => { last = now(); run(); };
  return {
    every,
    get running() { return started; },
    start() { if (started) return; started = true; id = setTimer(() => { if (started && visible() && now() - last >= every) go(); }, every); },
    stop() { started = false; if (id != null) clearTimer(id); id = null; },
    /** Back on the page: read now, but still never sooner than MIN_POLL_MS after the last automatic read. */
    kick() { if (started && visible() && now() - last >= MIN_POLL_MS) go(); },
    /** Tell the poller a read just happened (the open, a Refresh press), so kick() counts from it. */
    mark() { last = now(); },
  };
}
