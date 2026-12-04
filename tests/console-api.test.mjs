import { test } from 'node:test';
import assert from 'node:assert/strict';
import { consoleApi, WireRestartedError } from '../ops-room/console-api.js';

/** A fake fetch that records calls and answers with a queued response. */
function fake(...replies) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    const r = replies.length > 1 ? replies.shift() : replies[0];
    const status = r?.status ?? 200;
    return {
      ok: status >= 200 && status < 300, status,
      json: async () => { if (r?.badJson) throw new Error('bad json'); return r?.body ?? {}; },
    };
  };
  return { fetchImpl, calls };
}

test('every call sends X-Argent-Boss, and POSTs also send Content-Type: application/json', async () => {
  const { fetchImpl, calls } = fake({ body: { ticket: 'tk' } });
  const api = consoleApi(fetchImpl, 'secret');
  await api.tabs();
  await api.ticket('handler');
  assert.equal(calls[0].url, '/console/tabs');
  assert.equal(calls[0].init.headers['X-Argent-Boss'], 'secret');
  assert.ok(!calls[0].init.method || calls[0].init.method === 'GET');
  assert.equal(calls[1].url, '/console/ticket');
  assert.equal(calls[1].init.method, 'POST');
  assert.equal(calls[1].init.headers['X-Argent-Boss'], 'secret');
  assert.equal(calls[1].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[1].init.body), { tab: 'handler' });
});

test('401 on any call throws WireRestartedError', async () => {
  const { fetchImpl } = fake({ status: 401, body: { error: 'boss token' } });
  const api = consoleApi(fetchImpl, 't');
  for (const call of [() => api.tabs(), () => api.ticket('handler'), () => api.input('handler', 'x'),
    () => api.resize('handler', 80, 24), () => api.action({ action: 'project_start', tab: 'handler-1' }), () => api.recents(), () => api.recentFolders(),
    () => api.projectAdd('C:/x'), () => api.projectStart('handler-1'), () => api.projectStop('handler-1'),
    () => api.projectRemove('handler-1'), () => api.shutdown()]) {
    await assert.rejects(call, (e) => e instanceof WireRestartedError && /restarted/i.test(e.message));
  }
});

test('input posts {tab, data} to /console/input', async () => {
  const { fetchImpl, calls } = fake({ status: 204 });
  await consoleApi(fetchImpl, 't').input('shell-1', 'ls\r');
  assert.equal(calls[0].url, '/console/input');
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), { tab: 'shell-1', data: 'ls\r' });
});

test('resize posts {tab, cols, rows}; action posts the body as given; shutdown posts {}', async () => {
  const { fetchImpl, calls } = fake({ status: 204 });
  const api = consoleApi(fetchImpl, 't');
  await api.resize('handler', 100, 30);
  await api.action({ action: 'project_add', path: 'C:/x' });
  await api.shutdown();
  assert.equal(calls[0].url, '/console/resize');
  assert.deepEqual(JSON.parse(calls[0].init.body), { tab: 'handler', cols: 100, rows: 30 });
  assert.equal(calls[1].url, '/console/action');
  assert.deepEqual(JSON.parse(calls[1].init.body), { action: 'project_add', path: 'C:/x' });
  assert.equal(calls[2].url, '/console/shutdown');
  assert.equal(calls[2].init.method, 'POST');
});

test('tabs returns the parsed body; ticket returns the ticket string', async () => {
  const body = { enabled: true, tabs: [{ id: 'handler-1', kind: 'handler', cwd: 'C:/a', status: 'running' }], projects: [{ tab: 'handler-1', project: 'a', waiting: false }] };
  assert.deepEqual(await consoleApi(fake({ body }).fetchImpl, 't').tabs(), body);
  assert.equal(await consoleApi(fake({ body: { ticket: 'abc' } }).fetchImpl, 't').ticket('handler'), 'abc');
});

test('a 404 on tabs reads as disabled (the Wire has no console routes)', async () => {
  const api = consoleApi(fake({ status: 404 }).fetchImpl, 't');
  assert.deepEqual(await api.tabs(), { enabled: false, reason: 'not available', tabs: [], projects: [] });
});

test('project methods post the right action bodies; recents unwraps the list', async () => {
  const { fetchImpl, calls } = fake({ body: { ok: true } });
  const api = consoleApi(fetchImpl, 'secret');
  await api.projectAdd('C:/x');
  await api.projectStart('handler-1');
  await api.projectStart('handler-2', 'sess-9');
  await api.projectStop('handler-1');
  await api.projectRemove('handler-1');
  const bodies = calls.map((c) => JSON.parse(c.init.body));
  assert.deepEqual(bodies, [
    { action: 'project_add', path: 'C:/x' },
    { action: 'project_start', tab: 'handler-1' },
    { action: 'project_start', tab: 'handler-2', resumeSession: 'sess-9' },
    { action: 'project_stop', tab: 'handler-1' },
    { action: 'project_remove', tab: 'handler-1' },
  ]);
  for (const c of calls) { assert.equal(c.url, '/console/action'); assert.equal(c.init.headers['X-Argent-Boss'], 'secret'); }
  const rec = fake({ body: { recents: [{ sessionId: 's', folder: 'C:/a', lastActive: 1 }] } });
  assert.deepEqual(await consoleApi(rec.fetchImpl, 't').recents(), [{ sessionId: 's', folder: 'C:/a', lastActive: 1 }]);
  assert.equal(rec.calls[0].url, '/console/recents');
  assert.deepEqual(await consoleApi(fake({ status: 404 }).fetchImpl, 't').recents(), []);
});

test('recentFolders unwraps { folders, appRoot }; a Wire without the route gives an empty list; pickFolder is gone', async () => {
  const body = { folders: [{ folder: 'C:/a', lastActive: 1 }], appRoot: 'C:/app' };
  const a = fake({ body });
  assert.deepEqual(await consoleApi(a.fetchImpl, 'secret').recentFolders(), body);
  assert.equal(a.calls[0].url, '/console/recent-folders');
  assert.equal(a.calls[0].init.headers['X-Argent-Boss'], 'secret');
  assert.deepEqual(await consoleApi(fake({ status: 404 }).fetchImpl, 't').recentFolders(), { folders: [], appRoot: '' });
  assert.deepEqual(await consoleApi(fake({ body: { folders: 'x', appRoot: 5 } }).fetchImpl, 't').recentFolders(), { folders: [], appRoot: '' });
  assert.equal(consoleApi(a.fetchImpl, 't').pickFolder, undefined);
});

test('other failures throw an Error carrying the server message', async () => {
  const api = consoleApi(fake({ status: 400, body: { error: 'max shells' } }).fetchImpl, 't');
  await assert.rejects(() => api.action({ action: 'shell' }), (e) => !(e instanceof WireRestartedError) && e.message === 'max shells' && e.status === 400);
  const api2 = consoleApi(fake({ status: 500, badJson: true }).fetchImpl, 't');
  await assert.rejects(() => api2.input('handler', 'x'), (e) => e.status === 500 && /500/.test(e.message));
});

test('action returns the parsed body (ok / new tab), input returns nothing on 204', async () => {
  const { fetchImpl } = fake({ body: { ok: true, tab: { id: 'shell-1' } } });
  assert.deepEqual(await consoleApi(fetchImpl, 't').action({ action: 'shell' }), { ok: true, tab: { id: 'shell-1' } });
  assert.equal(await consoleApi(fake({ status: 204 }).fetchImpl, 't').input('handler', 'x'), undefined);
});

test('a network error propagates as is (not a restart)', async () => {
  const api = consoleApi(async () => { throw new TypeError('Failed to fetch'); }, 't');
  await assert.rejects(() => api.tabs(), (e) => e instanceof TypeError);
});
