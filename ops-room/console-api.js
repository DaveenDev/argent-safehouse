// Browser side of the Wire's /console/* routes. Plain ES module, no DOM: fetch is injected so it can be tested.
// Every call carries the boss token (X-Argent-Boss). A 401 means the Wire restarted (new token): WireRestartedError.

export class WireRestartedError extends Error {
  constructor() { super('The Wire restarted, reload'); this.name = 'WireRestartedError'; }
}

const DISABLED = { enabled: false, reason: 'not available', tabs: [], projects: [] };

export function consoleApi(fetchImpl, token) {
  async function call(path, body) {
    const init = { headers: { 'X-Argent-Boss': token } };
    if (body !== undefined) {
      init.method = 'POST';
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await fetchImpl(path, init);
    if (res.status === 401) throw new WireRestartedError();
    return res;
  }

  /** Fail with the server's message (e.g. "max shells") so the panel can show it as a toast. */
  async function check(res) {
    if (res.ok) return;
    let msg = '';
    try { msg = String((await res.json())?.error ?? ''); } catch { /* no body */ }
    const err = new Error(msg || `request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }

  async function post(path, body) {
    const res = await call(path, body);
    await check(res);
    if (res.status === 204) return undefined;
    try { return await res.json(); } catch { return undefined; }
  }

  return {
    async tabs() {
      const res = await call('/console/tabs');
      if (res.status === 404) return { ...DISABLED };      // no console routes on this Wire (older, or ARGENT_CONSOLE=0)
      await check(res);
      return res.json();
    },
    /** Recent Claude sessions: [{ sessionId, folder, lastActive }]. A Wire without the route gives []. */
    async recents() {
      const res = await call('/console/recents');
      if (res.status === 404) return [];
      await check(res);
      const r = await res.json();
      return Array.isArray(r?.recents) ? r.recents : [];
    },
    /** Recent project folders for the New session pop-up: { folders: [{ folder, lastActive }], appRoot }. A Wire without the route gives an empty list. */
    async recentFolders() {
      const res = await call('/console/recent-folders');
      if (res.status === 404) return { folders: [], appRoot: '' };
      await check(res);
      const r = await res.json();
      return { folders: Array.isArray(r?.folders) ? r.folders : [], appRoot: typeof r?.appRoot === 'string' ? r.appRoot : '' };
    },
    projectAdd: (path) => post('/console/action', { action: 'project_add', path }),
    projectStart: (tab, resumeSession) => post('/console/action',
      resumeSession ? { action: 'project_start', tab, resumeSession } : { action: 'project_start', tab }),
    projectStop: (tab) => post('/console/action', { action: 'project_stop', tab }),
    projectRemove: (tab) => post('/console/action', { action: 'project_remove', tab }),
    async ticket(tab) { return (await post('/console/ticket', { tab })).ticket; },
    input: (tab, data) => post('/console/input', { tab, data }),
    resize: (tab, cols, rows) => post('/console/resize', { tab, cols, rows }),
    action: (body) => post('/console/action', body),
    shutdown: () => post('/console/shutdown', {}),
  };
}
