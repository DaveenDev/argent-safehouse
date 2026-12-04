// The wc bridge (wire/work-bridge.mjs) against a real Wire process, a temp store and a temp Git repo.
// Contract source: the work-continuity plugin's lib/core.mjs (detectArgent, argentCall) and bin/wc.mjs (task new, checkpoint, reconcile).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir, mkRepo, mkRegistry } from './work-helpers.mjs';
import { createWorkBridge } from '../wire/work-bridge.mjs';
import { WorkError } from '../wire/work-registry.mjs';

const SERVER = fileURLToPath(new URL('../wire/server.mjs', import.meta.url));
const HOOK = 'hook-token-test', BOSS = 'boss-token-test';
let nextPort = 22000 + Math.floor(Math.random() * 1000);

async function startWire(t, extraEnv = {}) {
  const port = nextPort++;
  const dir = tmpDir(t, 'argent bridge wire ');
  const home = join(dir, 'store');
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ARGENT_PORT: String(port), ARGENT_TOKEN: HOOK, ARGENT_BOSS_TOKEN: BOSS, ARGENT_NEWS: '0', ARGENT_CONSOLE: '0',
      ARGENT_LOGS: join(dir, 'logs') + '/', ARGENT_TODO_FILE: join(dir, 'todo.json'), ARGENT_WORK_HOME: home, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  await new Promise((res, rej) => {
    child.stdout.on('data', (d) => { if (String(d).includes('live')) res(); });
    child.on('exit', () => rej(new Error('wire exited')));
    setTimeout(() => rej(new Error('wire did not start')), 30000).unref();
  });
  const base = `http://127.0.0.1:${port}`;
  const boss = { Origin: base, 'X-Argent-Boss': BOSS };
  const call = async (method, path, body, headers = { 'x-argent-token': HOOK }) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const asBoss = (method, path, body) => call(method, path, body, boss);
  // Boss GETs also need a same-origin proof (Origin works for GET too).
  const reg = await asBoss('POST', '/work/projects', { name: 'Demo', repoPath: mkRepo(t), id: 'demo', prefix: 'DEM' });
  assert.equal(reg.status, 200, JSON.stringify(reg.body));
  return { port, base, home, call, asBoss };
}
const files = (dir) => { try { return readdirSync(dir); } catch { return []; } };
const readHandoffs = (home, id) => files(join(home, 'demo', 'handoffs', id)).map((n) => JSON.parse(readFileSync(join(home, 'demo', 'handoffs', id, n), 'utf8')));

test('GET /work/capabilities: hook token only, and the shape wc looks for', async (t) => {
  const w = await startWire(t);
  assert.equal((await w.call('GET', '/work/capabilities', undefined, {})).status, 401, 'no token');
  assert.equal((await w.call('GET', '/work/capabilities', undefined, { 'x-argent-token': 'wrong' })).status, 401, 'wrong token');
  assert.equal((await w.call('GET', '/work/capabilities', undefined, { 'x-argent-token': HOOK + 'x' })).status, 401, 'longer token');
  assert.equal((await w.call('GET', '/work/capabilities', undefined, { 'X-Argent-Boss': BOSS, Origin: w.base })).status, 401, 'boss token is not the hook token');
  const ok = await w.call('GET', '/work/capabilities');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.workRegistry, true);
  assert.equal(ok.body.registry, true);
  assert.equal(ok.body.version, 1);
  assert.equal(ok.body.limits.bodyBytes, 16 * 1024);
  assert.equal(ok.body.checkpointSource.default, 'auto');
  assert.equal(ok.body.routes.length, 3);
});

test('the hook token opens only the three bridge routes; the boss token does not open them', async (t) => {
  const w = await startWire(t);
  for (const [m, p, b] of [['GET', '/work/projects'], ['GET', '/work/demo'], ['POST', '/work/projects', { name: 'x', repoPath: '/' }], ['POST', '/work/demo/checkpoint', {}], ['POST', '/work/demo/adopt', { branch: 'a' }]]) {
    assert.equal((await w.call(m, p, b, { Origin: w.base, 'x-argent-token': HOOK })).status, 401, `${m} ${p} must not accept the hook token in place of the boss token`);
    assert.equal((await w.call(m, p, b)).status, 403, `${m} ${p} still needs the page's Origin`);
  }
  assert.equal((await w.asBoss('POST', '/work/tasks', { project: 'demo', title: 'x' })).status, 401);
  assert.equal((await w.asBoss('POST', '/work/tasks/DEM-001/checkpoint', {})).status, 401);
  assert.equal((await w.call('POST', '/work/tasks', { project: 'demo', title: 'x' }, {})).status, 401);
  assert.equal((await w.call('POST', '/work/tasks/DEM-001/checkpoint', {}, { 'x-argent-token': 'nope' })).status, 401);
  assert.deepEqual(files(join(w.home, 'demo', 'tasks')), [], 'a refused call writes nothing');
});

test('POST /work/tasks: creates through the registry, links the branch, and a retry returns the same task', async (t) => {
  const w = await startWire(t);
  const body = { project: 'demo-0123abcd', id: 'wc-003', title: 'Add the login page', branch: 'feat/login', objective: 'Users can sign in', status: 'active' };
  const a = await w.call('POST', '/work/tasks', body);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.id, 'DEM-001');
  assert.equal(a.body.existed, false);
  assert.equal(a.body.status, 'ACTIVE');
  const b = await w.call('POST', '/work/tasks', body);                                   // reconcile sends it again
  assert.equal(b.status, 200);
  assert.equal(b.body.id, 'DEM-001');
  assert.equal(b.body.existed, true);
  const c = await w.call('POST', '/work/tasks', { project: 'demo', title: 'Other title', branch: 'feat/login' });   // the branch already has a task
  assert.equal(c.body.id, 'DEM-001');
  assert.equal(files(join(w.home, 'demo', 'tasks')).length, 1);
  const view = await w.asBoss('GET', '/work/demo/tasks/DEM-001');
  assert.equal(view.status, 200);
  assert.equal(view.body.task.title, 'Add the login page');
  assert.equal(view.body.task.external, 'wc-003');
  assert.equal(view.body.task.history.at(-1).by, 'wc');
  assert.deepEqual(view.body.branches.map((x) => x.branch), ['feat/login']);
  const p = await w.call('POST', '/work/tasks', { project: 'demo', title: 'Paused one', status: 'paused' });
  assert.equal(p.body.status, 'PAUSED');
});

test('POST /work/tasks: bad input is refused and nothing is written', async (t) => {
  const w = await startWire(t);
  const bads = [
    [{ project: 'demo' }, 400, 'no title'],
    [{ project: 'demo', title: 5 }, 400, 'title not text'],
    [{ project: 'demo', title: 'x'.repeat(201) }, 400, 'title too long'],
    [{ project: 'demo', title: 'x', objective: 'y'.repeat(2001) }, 400, 'objective too long'],
    [{ project: 'demo', title: 'x', branch: 'a..b' }, 400, 'bad branch'],
    [{ project: 'demo', title: 'x', branch: '-rf' }, 400, 'option-like branch'],
    [{ project: 'demo', title: 'x', branch: '\\\\host\\share' }, 400, 'UNC branch'],
    [{ project: 'demo', title: 'x', branch: 7 }, 400, 'branch not text'],
    [{ project: 'demo', title: 'x', id: '../etc' }, 400, 'id with path'],
    [{ project: 'demo', title: 'x', id: 'C:\\x' }, 400, 'id with drive'],
    [{ project: '\\\\host\\share', title: 'x' }, 400, 'UNC project'],
    [{ project: 'C:\\repo', title: 'x' }, 400, 'drive project'],
    [{ title: 'x' }, 400, 'no project'],
    [{ project: 'demo', title: 'x', status: 'merged' }, 400, 'merged refused'],
    [{ project: 'demo', title: 'x', status: 'abandoned' }, 400, 'abandoned refused'],
    [{ project: 'demo', title: 'x', status: 3 }, 400, 'status not text'],
    [{ project: 'nobody', title: 'x' }, 404, 'unregistered project is not created'],
    [[], 400, 'array body'],
    ['not json', 400, 'not json'],
  ];
  for (const [b, code, why] of bads) assert.equal((await w.call('POST', '/work/tasks', b)).status, code, why);
  const wrongType = await fetch(`${w.base}/work/tasks`, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'x-argent-token': HOOK }, body: '{}' });
  assert.equal(wrongType.status, 415);
  assert.deepEqual(files(join(w.home, 'demo', 'tasks')), []);
  assert.deepEqual(files(w.home).sort(), ['demo']);
});

test('POST /work/tasks/<id>/checkpoint: auto by default (git facts only), manual only when wc says so and the Wire allows it', async (t) => {
  const w = await startWire(t, { ARGENT_WC_MANUAL: '1' });
  await w.call('POST', '/work/tasks', { project: 'demo', id: 'wc-001', title: 'Feature', branch: 'feat/x' });
  const rec = { project: 'Demo', projectKey: 'demo-0123abcd', taskId: 'wc-001', session: 'sess-1', git: { branch: 'feat/x', commit: 'abc', staged: [], modified: ['a.txt'], untracked: [] },
    completed: ['wrote the form'], remaining: ['tests'], decisions: ['use fetch'], blockers: [], nextAction: 'write tests', tests: { executed: ['npm test'], passed: ['npm test'], failed: [], required: [] }, summary: 'x', files: ['C:\\secret\\a.txt'] };
  const auto = await w.call('POST', '/work/tasks/wc-001/checkpoint', { ...rec, kind: 'auto' });
  assert.equal(auto.status, 200, JSON.stringify(auto.body));
  assert.equal(auto.body.source, 'auto');
  assert.equal(auto.body.taskId, 'DEM-001');
  assert.equal(JSON.stringify(auto.body).includes(w.home), false, 'no store path in the answer');
  const noKind = await w.call('POST', '/work/tasks/DEM-001/checkpoint', rec);          // an Argent id works too; no kind means auto
  assert.equal(noKind.body.source, 'auto');
  let task = (await w.asBoss('GET', '/work/demo/tasks/DEM-001')).body.task;
  assert.deepEqual(task.completed, [], 'an auto checkpoint does not touch the narrative');
  const manual = await w.call('POST', '/work/tasks/wc-001/checkpoint', { ...rec, kind: 'manual' });
  assert.equal(manual.status, 200, JSON.stringify(manual.body));
  assert.equal(manual.body.source, 'manual');
  task = (await w.asBoss('GET', '/work/demo/tasks/DEM-001')).body.task;
  assert.deepEqual(task.completed.map((x) => x.text), ['wrote the form']);
  assert.deepEqual(task.remaining.map((x) => x.text), ['tests']);
  assert.equal(task.nextAction, 'write tests');
  assert.deepEqual(task.tests.map((x) => [x.command, x.result]), [['npm test', 'passed']]);
  const hs = readHandoffs(w.home, 'DEM-001');
  assert.deepEqual(hs.map((h) => h.source).sort(), ['auto', 'auto', 'manual']);
  assert.ok(hs.every((h) => h.branch === 'feat/x' && h.sessionId === 'wc-sess-1'));
  assert.ok(task.completed.every((x) => x.by === 'wc-sess-1') && task.decisions.every((x) => x.by === 'wc-sess-1') && task.tests.every((x) => x.by === 'wc-sess-1'));
  const raw = JSON.stringify(hs);
  assert.equal(raw.includes('secret'), false, 'caller file lists are never stored');
});

test('POST /work/tasks/<id>/checkpoint: bad input is refused', async (t) => {
  const w = await startWire(t, { ARGENT_WC_MANUAL: '1' });
  await w.call('POST', '/work/tasks', { project: 'demo', id: 'wc-001', title: 'Feature', branch: 'feat/x' });
  const ok = { projectKey: 'demo', git: { branch: 'feat/x' } };
  const bads = [
    ['wc-001', { ...ok, projectKey: undefined }, 400, 'no project'],
    ['wc-001', { ...ok, projectKey: 'nobody' }, 404, 'unknown project'],
    ['wc-999', ok, 404, 'unknown task'],
    ['..%2Fx', ok, 400, 'task id with path'],
    ['wc-001', { ...ok, kind: 'sneaky' }, 400, 'unknown kind'],
    ['wc-001', { ...ok, kind: 'manual', completed: 'done' }, 400, 'completed not a list'],
    ['wc-001', { ...ok, kind: 'manual', completed: [1] }, 400, 'completed holds a number'],
    ['wc-001', { ...ok, kind: 'manual', completed: Array(51).fill('x') }, 400, 'too many items'],
    ['wc-001', { ...ok, kind: 'manual', nextAction: 'y'.repeat(2001) }, 400, 'nextAction too long'],
    ['wc-001', { ...ok, kind: 'manual', tests: ['npm test'] }, 400, 'tests not an object'],
    ['wc-001', { ...ok, git: 'main' }, 400, 'git not an object'],
    ['wc-001', { ...ok, git: { branch: 'a..b' } }, 400, 'bad branch'],
    ['wc-001', { ...ok, git: { branch: '\\\\h\\s' } }, 400, 'UNC branch'],
    ['wc-001', { ...ok, session: 'a b/c' }, 400, 'bad session'],
    ['wc-001', { ...ok, session: 5 }, 400, 'session not text'],
  ];
  for (const [id, b, code, why] of bads) assert.equal((await w.call('POST', `/work/tasks/${id}/checkpoint`, b)).status, code, why);
  assert.deepEqual(files(join(w.home, 'demo', 'handoffs')), [], 'nothing was written');
});

test('the bridge keeps the 16 KB cap and the per-minute rate, and its window is separate from the boss page', async (t) => {
  const w = await startWire(t, { ARGENT_WORK_RATE: '3' });
  const big = await w.call('POST', '/work/tasks', { project: 'demo', title: 'x', objective: 'y'.repeat(17 * 1024) });
  assert.equal(big.status, 413);
  assert.equal((await w.call('POST', '/work/tasks', { project: 'demo', title: 'one' })).status, 200);
  assert.equal((await w.call('POST', '/work/tasks', { project: 'demo', title: 'two' })).status, 200);
  assert.equal((await w.call('POST', '/work/tasks', { project: 'demo', title: 'three' })).status, 429, 'the 413 counted as the first');
  assert.equal((await w.call('POST', '/work/tasks/DEM-001/checkpoint', { projectKey: 'demo', git: { branch: 'x' } })).status, 429);
  assert.equal((await w.call('GET', '/work/capabilities')).status, 200, 'the probe is not rate counted');
  assert.equal((await w.call('POST', '/work/tasks', { project: 'demo', title: 'x' }, { 'x-argent-token': 'wrong' })).status, 401, 'a wrong token is refused before it can use the budget');
  const boss = await w.asBoss('POST', '/work/demo/adopt', { branch: 'nope' });
  assert.notEqual(boss.status, 429, 'the boss page has its own budget');
});

test('a project cannot take the path words of the bridge routes', async (t) => {
  const ids = ['capabilities', 'tasks', 'projects'];
  const repos = ids.map(() => mkRepo(t));   // built first: sync git work between fetches outlasts the Wire's keep-alive and the next POST reuses a closed socket
  const w = await startWire(t);
  for (const [i, id] of ids.entries()) {
    const r = await w.asBoss('POST', '/work/projects', { name: 'X', repoPath: repos[i], id });
    assert.equal(r.status, 400, id);
  }
  const { reg, repo } = mkRegistry(t);                                                       // the registry itself refuses them too (CLI path)
  for (const id of ['capabilities', 'tasks', 'projects']) assert.throws(() => reg.addProject({ name: 'Other', repoPath: repo, id, prefix: 'OTH' }), /not a project id/, id);
});

test('concurrent creates of one wc id make one task', async (t) => {
  const w = await startWire(t);
  const rs = await Promise.all(Array.from({ length: 6 }, () => w.call('POST', '/work/tasks', { project: 'demo', id: 'wc-009', title: 'Same', branch: 'feat/same' })));
  assert.ok(rs.every((r) => r.status === 200 && r.body.id === 'DEM-001'), JSON.stringify(rs.map((r) => r.body)));
  assert.equal(rs.filter((r) => !r.body.existed).length, 1);
  assert.equal(files(join(w.home, 'demo', 'tasks')).length, 1);
});

test('a case-variant branch finds the existing task by the registry case rule (no orphan)', async (t) => {
  const w = await startWire(t);
  const a = await w.call('POST', '/work/tasks', { project: 'demo', id: 'wc-001', title: 'One', branch: 'Feat/Login' });
  const b = await w.call('POST', '/work/tasks', { project: 'demo', id: 'wc-002', title: 'Two', branch: 'feat/login' });
  if (process.platform === 'win32') {
    assert.equal(b.status, 200);
    assert.equal(b.body.id, a.body.id, 'Feat/Login and feat/login are one branch on Windows');
    assert.equal(files(join(w.home, 'demo', 'tasks')).length, 1);
  } else {
    assert.notEqual(b.body.id, a.body.id, 'different branches elsewhere');
  }
  const tasks = (await w.asBoss('GET', '/work/demo')).body.tasks;
  assert.ok(tasks.every((x) => x.status !== 'ABANDONED'));
});

test('a task id in Argent form that is not registered yet is stored as external and found again', async (t) => {
  const w = await startWire(t);
  const a = await w.call('POST', '/work/tasks', { project: 'demo', id: 'DEM-007', title: 'Odd id' });
  assert.equal(a.status, 200);
  assert.equal(a.body.id, 'DEM-001', 'the registry mints its own id');
  assert.equal((await w.call('POST', '/work/tasks', { project: 'demo', id: 'DEM-007', title: 'Odd id' })).body.existed, true);
  assert.equal((await w.call('POST', '/work/tasks', { project: 'demo', id: 'DEM-001', title: 'Odd id' })).status, 404, 'an Argent id is not a wc id: no match, no write');
  const viaArgent = await w.call('POST', '/work/tasks/DEM-001/checkpoint', { projectKey: 'demo', git: { branch: 'main' } });
  assert.equal(viaArgent.status, 200, 'wc is given the Argent id back and checkpoints with it: allowed for a task the bridge created');
  const cp = await w.call('POST', '/work/tasks/DEM-007/checkpoint', { projectKey: 'demo', git: { branch: 'main' } });
  assert.equal(cp.status, 200, JSON.stringify(cp.body));
  assert.equal(cp.body.taskId, 'DEM-001');
});

test('manual checkpoints are refused unless ARGENT_WC_MANUAL=1, and cannot pose as another author', async (t) => {
  const off = await startWire(t);
  await off.call('POST', '/work/tasks', { project: 'demo', id: 'wc-001', title: 'F', branch: 'feat/x' });
  assert.equal((await off.call('GET', '/work/capabilities')).body.checkpointSource.manual, false);
  const refused = await off.call('POST', '/work/tasks/wc-001/checkpoint', { projectKey: 'demo', kind: 'manual', completed: ['x'], git: { branch: 'feat/x' } });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, 'manual off');
  assert.deepEqual(files(join(off.home, 'demo', 'handoffs')), [], 'nothing stored, not even as auto');
  assert.equal((await off.call('POST', '/work/tasks/wc-001/checkpoint', { projectKey: 'demo', kind: 'auto', git: { branch: 'feat/x' } })).status, 200);

  const on = await startWire(t, { ARGENT_WC_MANUAL: '1' });
  await on.call('POST', '/work/tasks', { project: 'demo', id: 'wc-001', title: 'F', branch: 'feat/x' });
  assert.equal((await on.call('GET', '/work/capabilities')).body.checkpointSource.manual, true);
  const ok = await on.call('POST', '/work/tasks/wc-001/checkpoint', { projectKey: 'demo', kind: 'manual', session: 'wire', completed: ['x'], decisions: ['d'], git: { branch: 'feat/x' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const task = (await on.asBoss('GET', '/work/demo/tasks/DEM-001')).body.task;
  assert.deepEqual([...task.completed, ...task.decisions].map((x) => x.by), ['wc-wire', 'wc-wire'], 'session "wire" is stored as wc-wire');
  assert.equal((await on.call('POST', '/work/tasks/wc-001/checkpoint', { projectKey: 'demo', session: 'a/b', git: { branch: 'feat/x' } })).status, 400);
});

/** The bridge without a Wire: a fake request and response, a real registry, so a failing core call can be injected. */
function unit(reg, extra = {}) {
  const sent = [];
  const bridge = createWorkBridge({ reg, checks: { hookOk: () => true }, readJson: async (req) => ({ json: req.body }), send: (res, code, obj) => { sent.push({ code, obj }); },
    fail: (res, err) => { sent.push({ code: 500, obj: { message: err.message } }); }, rate: 60, bodyMax: 16384, manualOk: () => true, ...extra });
  const post = async (path, body) => {
    const parts = path.split('/').filter(Boolean);
    await bridge.handle({ method: 'POST', headers: { 'content-type': 'application/json' }, body }, {}, bridge.match('POST', parts), () => {});
    return sent.at(-1);
  };
  return { post, sent };
}

test('if linking the branch fails, no live task is left, and a retry starts clean', async (t) => {
  const { reg } = mkRegistry(t);
  const failing = { ...reg, linkBranch: () => { throw new WorkError('conflict', 'branch is taken'); } };
  const bad = unit(failing);
  const first = await bad.post('/tasks', { project: 'demo-project', id: 'wc-001', title: 'T', branch: 'feat/a' });
  assert.equal(first.code, 500);
  const after = reg.listTasks('demo-project').tasks;
  assert.equal(after.length, 1);
  assert.equal(after[0].status, 'ABANDONED');
  assert.match(after[0].history.at(-1).reason, /could not link/);
  const good = unit(reg);
  const retry = await good.post('/tasks', { project: 'demo-project', id: 'wc-001', title: 'T', branch: 'feat/a' });
  assert.equal(retry.code, 200, JSON.stringify(retry.obj));
  assert.equal(retry.obj.existed, false, 'a rolled-back task is not reused');
  assert.notEqual(retry.obj.id, after[0].id);
  assert.deepEqual(reg.listBranches('demo-project').map((b) => b.taskId), [retry.obj.id]);
  assert.equal(reg.getTask('demo-project', retry.obj.id).external, 'wc-001');
});

test('a task left without its branch (rollback also failed) is repaired by the retry', async (t) => {
  const { reg } = mkRegistry(t);
  const task = reg.newTask('demo-project', { title: 'Half', status: 'ACTIVE', external: 'wc-005' }, { by: 'wc' });
  assert.deepEqual(reg.listBranches('demo-project'), []);
  const u = unit(reg);
  const r = await u.post('/tasks', { project: 'demo-project', id: 'wc-005', title: 'Half', branch: 'feat/half' });
  assert.equal(r.code, 200);
  assert.equal(r.obj.id, task.id);
  assert.deepEqual(reg.listBranches('demo-project').map((b) => b.branch), ['feat/half']);
});

test('a boss-created task is never linked or checkpointed by the bridge, even when its Argent id is sent', async (t) => {
  const { reg } = mkRegistry(t);
  const boss = reg.newTask('demo-project', { title: 'Boss task', status: 'ACTIVE' }, { by: 'boss' });
  const u = unit(reg);
  const create = await u.post('/tasks', { project: 'demo-project', id: boss.id, title: 'x', branch: 'feat/steal' });
  assert.equal(create.code, 404);
  assert.deepEqual(reg.listBranches('demo-project'), [], 'the branch was not linked');
  const cp = await u.post(`/tasks/${boss.id}/checkpoint`, { projectKey: 'demo-project', kind: 'manual', completed: ['x'], git: { branch: 'feat/steal' } });
  assert.equal(cp.code, 404);
  assert.deepEqual(reg.listHandoffs('demo-project', boss.id), [], 'no handoff was written');
  assert.deepEqual(reg.getTask('demo-project', boss.id).completed, []);
  assert.equal(reg.listTasks('demo-project').tasks.length, 1, 'no task was created either');
});

test('the repair still works for a task whose external matches, and a live task beats an abandoned one with the same wc id', async (t) => {
  const { reg } = mkRegistry(t);
  const old = reg.newTask('demo-project', { title: 'Old', status: 'ACTIVE', external: 'wc-007' }, { by: 'someone' });
  reg.setStatus('demo-project', old.id, 'ABANDONED', { reason: 'dropped by the boss', by: 'boss' });
  const live = reg.newTask('demo-project', { title: 'Live', status: 'ACTIVE', external: 'wc-007' }, { by: 'wc' });
  const u = unit(reg);
  const r = await u.post('/tasks', { project: 'demo-project', id: 'wc-007', title: 'Live', branch: 'feat/live' });
  assert.equal(r.code, 200, JSON.stringify(r.obj));
  assert.equal(r.obj.id, live.id, 'the live task wins');
  assert.deepEqual(reg.listBranches('demo-project').map((b) => b.taskId), [live.id]);
  const cp = await u.post('/tasks/wc-007/checkpoint', { projectKey: 'demo-project', git: { branch: 'feat/live' } });
  assert.equal(cp.obj.taskId, live.id);
});

test('error text returned to the caller has the repo folder scrubbed', async (t) => {
  const { reg, repo } = mkRegistry(t);
  const task = reg.newTask('demo-project', { title: 'T', status: 'ACTIVE', external: 'wc-001' }, { by: 'wc' });
  const leaky = { ...reg, checkpoint: () => { throw new WorkError('git', `git failed in ${repo} and ${repo.replace(/\\/g, '/')}`); } };
  const r = await unit(leaky).post(`/tasks/${task.id}/checkpoint`, { projectKey: 'demo-project', kind: 'auto', git: { branch: 'feat/a' } });
  assert.equal(r.code, 500);
  assert.equal(r.obj.message.includes(repo), false);
  assert.equal(r.obj.message.includes(repo.replace(/\\/g, '/')), false);
  assert.match(r.obj.message, /<repo>/);
});
