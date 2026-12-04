// The Work Registry Wire routes (wire/work-routes.mjs) against a real Wire process, a temp store and temp Git repos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { readFileSync, writeFileSync, existsSync, readdirSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir, mkRepo, git, commitFile } from './work-helpers.mjs';

/** Does any string in the parsed body contain the store path (plain, or with forward slashes)? Searching the parsed strings avoids JSON's doubled backslashes. */
function leaks(value, home) {
  const forms = [home, home.replace(/\\/g, '/')];
  const walk = (v) => (typeof v === 'string' ? forms.some((f) => v.includes(f)) : v && typeof v === 'object' ? Object.values(v).some(walk) : false);
  return walk(value);
}

const SERVER = fileURLToPath(new URL('../wire/server.mjs', import.meta.url));
const HOOK_TOKEN = 'hook-token-test', BOSS = 'boss-token-test';

/** A port the OS says is free right now (listen on 0, read it, close). Fixed ranges collided with other test files running in parallel. */
const freePort = () => new Promise((res, rej) => {
  const srv = createServer();
  srv.on('error', rej);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)); });
});

async function startWire(t, extraEnv = {}) {
  const port = await freePort();
  const dir = tmpDir(t, 'argent work wire ');
  const home = join(dir, 'store');
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ARGENT_PORT: String(port), ARGENT_TOKEN: HOOK_TOKEN, ARGENT_BOSS_TOKEN: BOSS, ARGENT_NEWS: '0', ARGENT_CONSOLE: '0',
      ARGENT_LOGS: join(dir, 'logs') + '/', ARGENT_TODO_FILE: join(dir, 'todo.json'), ARGENT_WORK_HOME: home, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += String(d); });
  await new Promise((res, rej) => {
    child.stdout.on('data', (d) => { if (String(d).includes('live')) res(); });
    child.on('exit', (code) => rej(new Error(`wire exited (code ${code}) on port ${port}; stderr: ${stderr.slice(-1500) || '(empty)'}`)));
    setTimeout(() => rej(new Error(`wire did not start on port ${port}; stderr: ${stderr.slice(-1500) || '(empty)'}`)), 15000).unref();
  });
  const base = `http://127.0.0.1:${port}`;
  const good = { Origin: base, 'X-Argent-Boss': BOSS };
  let first = true;   // the first request retries once on a connection error (a TypeError from fetch) under heavy load
  // Cause (ARG-023, 'fetch failed' on a later request in a 12-process load run): fetch reuses a kept-alive socket, and the Wire
  // closes idle sockets after a few seconds; a test that spends that long between two requests (spawning Git on a loaded
  // machine) sends the next one down a socket the server just closed. The request never reached the server, so a read
  // (GET, HEAD) may retry once on a connection error at any point, and a write only when the socket was reset.
  const RESET = new Set(['ECONNRESET', 'UND_ERR_SOCKET', 'EPIPE']);
  const req = async (method, path, body, headers = good) => {
    const go = () => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    // A POST retried after ECONNRESET may already have been handled: the repeat shows up as a 409, 413 or a changed status, never as a silent pass.
    const retryable = (err) => err instanceof TypeError && (first || method === 'GET' || method === 'HEAD' || RESET.has(err.cause?.code));
    try { return await go(); } catch (err) {
      if (!retryable(err)) throw err;
      t.diagnostic(`${method} ${path}: connection error (${err.cause?.code ?? err.message}), retried once`);
      await new Promise((r) => setTimeout(r, 500));
      return go();
    } finally { first = false; }
  };
  const json = async (method, path, body) => { const r = await req(method, path, body); return { status: r.status, body: await r.json() }; };
  return { port, base, home, good, req, json };
}
const withHost = (port, method, path, host, headers) => new Promise((res, rej) => {
  const r = request({ host: '127.0.0.1', port, method, path, headers: { ...headers, Host: host } }, (x) => { x.resume(); res(x.statusCode); });
  r.on('error', rej); r.end();
});

/** A Wire plus one registered project (id "demo", tasks DEM-nnn). */
async function withProject(t, extraEnv) {
  const w = await startWire(t, extraEnv);
  const repo = mkRepo(t);
  const r = await w.json('POST', '/work/projects', { name: 'Demo', repoPath: repo, id: 'demo', prefix: 'DEM' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { ...w, repo };
}
const branchWithWork = (repo, name) => { git(repo, 'checkout', '-q', '-b', name); commitFile(repo, `${name.replace(/\W/g, '-')}.txt`, 'x\n', `work ${name}`); git(repo, 'checkout', '-q', 'main'); };
/** Create a task through the files (the Wire has no "new task" route) by adopting a branch, which makes an ACTIVE task. */
const adopt = async (w, branch, extra = {}) => { branchWithWork(w.repo, branch); return w.json('POST', '/work/demo/adopt', { branch, ...extra }); };

test('every GET needs the boss token and a same-origin proof; wrong Host is refused', async (t) => {
  const w = await withProject(t);
  for (const p of ['/work/projects', '/work/demo', '/work/demo/audit', '/work/demo/tasks/DEM-001']) {
    assert.equal((await w.req('GET', p, undefined, { Origin: w.base })).status, 401, `${p} no boss`);
    assert.equal((await w.req('GET', p, undefined, { Origin: w.base, 'X-Argent-Boss': 'wrong' })).status, 401, `${p} bad boss`);
    assert.equal((await w.req('GET', p, undefined, { 'X-Argent-Boss': BOSS })).status, 403, `${p} no origin`);
    assert.equal((await w.req('GET', p, undefined, { Origin: 'http://evil.example', 'X-Argent-Boss': BOSS })).status, 403, `${p} evil origin`);
    assert.equal((await w.req('GET', p, undefined, { 'Sec-Fetch-Site': 'cross-site', 'X-Argent-Boss': BOSS })).status, 403, `${p} cross-site`);
    assert.equal(await withHost(w.port, 'GET', p, 'evil.example', w.good), 421, `${p} host`);
  }
  const ok = await w.req('GET', '/work/projects', undefined, { 'Sec-Fetch-Site': 'same-origin', 'X-Argent-Boss': BOSS });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal((await w.req('GET', '/work')).status, 404);
  assert.equal((await w.req('PUT', '/work/projects', {})).status, 405);
});

test('every POST refuses a missing token, a bad Origin, a bad Host and a non-JSON body, and writes nothing', async (t) => {
  const w = await startWire(t);
  const repo = mkRepo(t);
  const paths = [['/work/projects', { name: 'X', repoPath: repo }], ['/work/demo/tasks/DEM-001', { title: 'x' }], ['/work/demo/tasks/DEM-001/status', { status: 'PAUSED' }],
    ['/work/demo/tasks/DEM-001/verify', {}], ['/work/demo/checkpoint', {}], ['/work/demo/adopt', { branch: 'main' }]];
  for (const [p, b] of paths) {
    assert.equal((await w.req('POST', p, b, { Origin: w.base })).status, 401, `${p} no boss`);
    assert.equal((await w.req('POST', p, b, { Origin: w.base, 'X-Argent-Boss': 'wrong' })).status, 401, `${p} bad boss`);
    assert.equal((await w.req('POST', p, b, { Origin: 'http://evil.example', 'X-Argent-Boss': BOSS })).status, 403, `${p} origin`);
    assert.equal((await w.req('POST', p, b, { 'X-Argent-Boss': BOSS })).status, 403, `${p} no origin`);
    assert.equal((await w.req('POST', p, b, { ...w.good, 'Content-Type': 'text/plain' })).status, 415, `${p} content type`);
    assert.equal(await withHost(w.port, 'POST', p, 'evil.example', w.good), 421, `${p} host`);
  }
  assert.equal(existsSync(w.home), false, 'nothing was written');
});

test('project registration: absolute, existing, with .git; no duplicates; reserved id', async (t) => {
  const w = await startWire(t);
  const repo = mkRepo(t), plain = tmpDir(t);
  assert.equal((await w.json('POST', '/work/projects', { name: 'A', repoPath: 'relative/path' })).status, 400);
  assert.equal((await w.json('POST', '/work/projects', { name: 'A', repoPath: join(plain, 'missing') })).status, 400);
  assert.equal((await w.json('POST', '/work/projects', { name: 'A', repoPath: plain })).status, 400, 'a folder with no .git');
  assert.equal((await w.json('POST', '/work/projects', { name: 'A', repoPath: join(repo, 'a.txt') })).status, 400, 'a file, not a folder');
  assert.equal((await w.json('POST', '/work/projects', { name: 'A', repoPath: 5 })).status, 400);
  assert.equal((await w.json('POST', '/work/projects', { name: 'A', repoPath: repo, id: 'projects' })).status, 400);
  assert.equal((await w.json('POST', '/work/projects', { name: 'A', repoPath: repo, id: '../evil' })).status, 400);
  assert.equal((await w.json('POST', '/work/projects', { name: '', repoPath: repo })).status, 400);
  const ok = await w.json('POST', '/work/projects', { name: 'Alpha', repoPath: repo, prefix: 'ALP' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.project.id, 'alpha');
  assert.equal((await w.json('POST', '/work/projects', { name: 'Alpha', repoPath: repo })).status, 409);
  const list = await w.json('GET', '/work/projects');
  assert.deepEqual(list.body.projects.map((p) => p.id), ['alpha']);
});

test('project view: tasks, branches with live Git facts, unregistered branches and the audit', async (t) => {
  const w = await withProject(t);
  const a = await adopt(w, 'feat/dem-001-first');
  assert.equal(a.status, 200);
  assert.equal(a.body.task.id, 'DEM-001');
  branchWithWork(w.repo, 'feat/loose');
  const v = await w.json('GET', '/work/demo');
  assert.equal(v.status, 200);
  assert.equal(v.body.project.id, 'demo');
  assert.deepEqual(v.body.tasks.map((x) => x.id), ['DEM-001']);
  assert.equal(v.body.branches[0].branch, 'feat/dem-001-first');
  assert.equal(v.body.branches[0].exists, true);
  assert.equal(v.body.branches[0].verdict, 'unmerged');
  assert.deepEqual(v.body.unregistered, ['feat/loose']);
  assert.ok(v.body.audit.findings.some((f) => f.id === 'A1' && f.branch === 'feat/loose'));
  assert.equal(leaks(v.body, w.home), false, 'no path of the store leaks');
  const audit = await w.json('GET', '/work/demo/audit');
  assert.equal(audit.body.findings.length, v.body.audit.findings.length);
});

test('task detail, update, status, verify, checkpoint and adopt', async (t) => {
  const w = await withProject(t);
  const a = await adopt(w, 'feat/dem-001-first');
  const tid = a.body.task.id;

  const up = await w.json('POST', `/work/demo/tasks/${tid}`, { title: 'Renamed', nextAction: 'write tests', completed: ['wired'], status: 'MERGED', id: 'ZZZ-999' });
  assert.equal(up.status, 200);
  assert.equal(up.body.task.title, 'Renamed');
  assert.equal(up.body.task.status, 'ACTIVE', 'status is not an update field');
  assert.equal(up.body.task.id, tid);
  assert.equal((await w.json('POST', `/work/demo/tasks/${tid}`, { kind: 'bogus' })).status, 400);

  assert.equal((await w.json('POST', `/work/demo/tasks/${tid}/status`, { status: 'MERGED' })).status, 409, 'only verify sets MERGED');
  assert.equal((await w.json('POST', `/work/demo/tasks/${tid}/status`, { status: 'sideways' })).status, 400);
  assert.equal((await w.json('POST', `/work/demo/tasks/${tid}/status`, {})).status, 400);
  assert.equal((await w.json('POST', `/work/demo/tasks/${tid}/status`, { status: 'abandoned' })).status, 400, 'needs a reason');
  const paused = await w.json('POST', `/work/demo/tasks/${tid}/status`, { status: 'paused' });
  assert.equal(paused.body.task.status, 'PAUSED');

  const cp = await w.json('POST', '/work/demo/checkpoint', { taskId: tid, branch: 'feat/dem-001-first', sessionId: 'sess-1', objective: 'o', nextAction: 'next', cwd: 'C:/Windows', source: 'manual' });
  assert.equal(cp.status, 200, JSON.stringify(cp.body));
  assert.equal(cp.body.handoff.sessionId, 'sess-1');
  assert.equal(cp.body.handoff.branch, 'feat/dem-001-first');
  assert.equal(cp.body.handoff.gitAtCheckpoint, null, 'the checkout is on main, not the branch: facts are not recorded for another branch');
  assert.equal((await w.json('POST', '/work/demo/checkpoint', { sessionId: 'bad session!' })).status, 400);
  assert.equal((await w.json('POST', '/work/demo/checkpoint', { taskId: 'nope' })).status, 400);

  const d = await w.json('GET', `/work/demo/tasks/${tid}`);
  assert.equal(d.status, 200);
  assert.equal(d.body.task.nextAction, 'next');
  assert.equal(d.body.branches.length, 1);
  assert.equal(d.body.latestHandoff.sessionId, 'sess-1');
  assert.equal(d.body.latestHandoff.file, undefined, 'no path on disk');
  assert.equal(d.body.handoffs.length, 1);

  const bad = await w.json('POST', '/work/demo/adopt', { branch: 'does-not-exist' });
  assert.equal(bad.status, 404);
  assert.equal((await w.json('POST', '/work/demo/adopt', {})).status, 400);
  assert.equal((await w.json('POST', '/work/demo/adopt', { branch: '--exec=evil' })).status, 400);
  assert.equal((await w.json('POST', '/work/demo/adopt', { branch: 'feat/dem-001-first' })).status, 409, 'already linked');

  await w.json('POST', `/work/demo/tasks/${tid}/status`, { status: 'ACTIVE' });
  const unmerged = await w.json('POST', `/work/demo/tasks/${tid}/verify`, {});
  assert.equal(unmerged.body.outcome, 'unmerged');
  assert.equal(unmerged.body.changed, false);
  git(w.repo, 'merge', '--no-ff', '-q', '-m', 'merge it', 'feat/dem-001-first');
  const merged = await w.json('POST', `/work/demo/tasks/${tid}/verify`, {});
  assert.equal(merged.body.outcome, 'merged');
  assert.equal(merged.body.task.status, 'MERGED');
  assert.equal((await w.json('POST', '/work/demo/tasks/DEM-099/verify', {})).status, 404);
});

test('bad ids, unknown projects and path traversal never reach the disk', async (t) => {
  const w = await withProject(t);
  // raw requests: fetch() would normalise "/work/.." and "%2e%2e" away before they reach the Wire
  for (const p of ['/work/..', '/work/%2e%2e', '/work/..%2f..%2fetc', '/work/demo%2f..%2f..', '/work/DEMO', '/work/demo/tasks/..%2f..%2fproject', '/work/demo/tasks/%2e%2e', '/work/demo/tasks/bad%20id',
    '/work/demo/tasks/DEM-001%00', '/work/con', '/work/%E0%A4%A']) {
    const status = await withHost(w.port, 'GET', p, `127.0.0.1:${w.port}`, w.good);
    assert.ok([400, 404].includes(status), `${p} -> ${status}`);
  }
  assert.equal((await w.req('GET', '/work/nope')).status, 404);
  assert.equal((await w.req('GET', '/work/demo/tasks/DEM-001')).status, 404);
  assert.equal((await w.req('GET', '/work/demo/tasks')).status, 404);
  assert.equal((await w.req('GET', '/work/demo/whatever/x/y')).status, 404);
  assert.equal((await w.req('POST', '/work/..%2fx/adopt', { branch: 'main' })).status, 400);
  assert.equal((await w.req('POST', '/work/demo/tasks/..%2f..%2fproject', { title: 'x' })).status, 400);
  assert.equal((await w.req('POST', '/work/demo/nowhere', {})).status, 404);
  assert.equal((await w.req('POST', '/work/demo/tasks/DEM-001/other', {})).status, 404);
  assert.deepEqual(readdirSync(join(w.home, 'demo')).sort(), ['project.json'], 'nothing was created for the bad requests');
});

test('body limits: over 16 KB, not JSON, wrong shape', async (t) => {
  const w = await withProject(t);
  assert.equal((await w.req('POST', '/work/demo/checkpoint', { objective: 'x'.repeat(17000) })).status, 413);
  assert.equal((await w.req('POST', '/work/demo/checkpoint', '{ nope')).status, 400);
  assert.equal((await w.req('POST', '/work/demo/checkpoint', '[1]')).status, 400);
  assert.equal((await w.req('POST', '/work/demo/checkpoint', '')).status, 400);
  assert.equal((await w.req('POST', '/work/demo/tasks/DEM-001', 'null')).status, 400);
  const big = await w.req('POST', '/work/demo/adopt', { branch: 'x'.repeat(5000) });
  assert.equal(big.status, 400, 'under the cap but not a usable branch name');
});

test('POST /work/* is rate limited', async (t) => {
  const w = await startWire(t, { ARGENT_WORK_RATE: '3' });
  for (let i = 0; i < 3; i++) assert.equal((await w.req('POST', '/work/projects', { repoPath: 'rel' })).status, 400);
  assert.equal((await w.req('POST', '/work/projects', { repoPath: 'rel' })).status, 429);
  assert.equal((await w.req('GET', '/work/projects')).status, 200, 'reads are not limited');
});

test('a corrupt store answers a clear error and the Wire keeps running', async (t) => {
  const w = await withProject(t);
  const a = await adopt(w, 'feat/dem-001-first');
  const tid = a.body.task.id;
  const taskFile = join(w.home, 'demo', 'tasks', `${tid}.json`);
  writeFileSync(taskFile, '{ broken');
  const d = await w.req('GET', `/work/demo/tasks/${tid}`);
  assert.equal(d.status, 409);
  const body = await d.json();
  assert.equal(body.error, 'corrupt');
  assert.match(body.message, /not valid JSON/);
  assert.ok(!body.message.includes(w.home), 'never the path on disk');
  const w2 = await w.req('POST', `/work/demo/tasks/${tid}`, { title: 'must not clobber' });
  assert.equal(w2.status, 409);
  assert.equal(readFileSync(taskFile, 'utf8'), '{ broken');
  // the project view still answers: the bad file is a problem and an audit error, not a crash
  const v = await w.json('GET', '/work/demo');
  assert.equal(v.status, 200);
  assert.equal(v.body.problems.length, 1);
  assert.equal(leaks(v.body, w.home), false, 'the problem list and the audit are scrubbed');
  const a0 = v.body.audit.findings.find((f) => f.id === 'A0' && f.severity === 'error');
  assert.ok(a0);
  assert.match(a0.message, /not valid JSON/);
  assert.match(a0.message, /<work store>/, 'the scrub ran (the raw message holds the store path)');
  const only = await w.json('GET', '/work/demo/audit');
  assert.equal(leaks(only.body, w.home), false, 'the audit route is scrubbed too');
  // a corrupt project.json
  writeFileSync(join(w.home, 'demo', 'project.json'), 'garbage');
  await w.req('POST', '/work/demo/adopt', {});                          // any POST drops the 3 s view cache
  const p = await w.json('GET', '/work/demo');
  assert.equal(p.status, 409);
  assert.equal(p.body.error, 'corrupt');
  assert.equal((await w.json('POST', '/work/demo/adopt', { branch: 'feat/x' })).status, 409);
  assert.deepEqual((await w.json('GET', '/work/projects')).body.projects, [], 'a corrupt project is skipped in the list');
  // and the Wire still serves everything else
  assert.equal((await w.req('GET', '/todo')).status, 200);
});

test('an unusable store folder fails soft', async (t) => {
  const dir = tmpDir(t);
  const blocker = join(dir, 'file');
  writeFileSync(blocker, 'a file where the store folder should be');
  const w = await startWire(t, { ARGENT_WORK_HOME: blocker });
  assert.deepEqual((await w.json('GET', '/work/projects')).body, { projects: [], liveRegistered: [] });
  const repo = mkRepo(t);
  const r = await w.req('POST', '/work/projects', { name: 'X', repoPath: repo });
  assert.ok([400, 409, 500].includes(r.status));
  assert.equal((await w.req('GET', '/work/projects')).status, 200, 'the Wire is still up');
});

test('the project view is cached for a moment, and a POST clears the cache', async (t) => {
  // Cause (ARG-023): the 3 s cache expired while branchWithWork below spawned Git on a loaded machine, so the second GET was
  // rebuilt and saw the new branch. Same remedy as the audit test: a long cache for this Wire (the POST still clears it).
  const w = await withProject(t, { ARGENT_TEST: '1', ARGENT_WORK_CACHE_MS: '120000' });
  const first = await w.json('GET', '/work/demo');
  branchWithWork(w.repo, 'feat/late');
  assert.deepEqual((await w.json('GET', '/work/demo')).body.unregistered, first.body.unregistered, 'served from the cache');
  await w.json('POST', '/work/demo/adopt', { branch: 'does-not-exist' });
  assert.deepEqual((await w.json('GET', '/work/demo')).body.unregistered, ['feat/late'], 'a POST clears it');
});

test('GET /work/<p>/audit shares the 3 s cache and a POST clears it', async (t) => {
  // Creating the branch below spawns several git processes and can take longer than 3 s on a loaded machine, so the cache is lengthened for this Wire.
  const w = await withProject(t, { ARGENT_TEST: '1', ARGENT_WORK_CACHE_MS: '120000' });
  const first = await w.json('GET', '/work/demo/audit');
  assert.equal(first.body.findings.length, 0);
  branchWithWork(w.repo, 'feat/late');
  assert.equal((await w.json('GET', '/work/demo/audit')).body.findings.length, 0, 'served from the cache');
  await w.json('POST', '/work/demo/adopt', {});
  assert.equal((await w.json('GET', '/work/demo/audit')).body.findings.length, 1, 'a POST clears it');
});

test('the audit cache cannot be reached through an encoded id', async (t) => {
  const w = await withProject(t);
  assert.equal((await w.req('GET', '/work/demo/audit')).status, 200);       // fills the audit cache for "demo"
  assert.equal((await w.req('GET', '/work/audit%2Fdemo')).status, 400, 'decoded id "audit/demo" is not a project id');
  assert.equal((await w.req('GET', '/work/audit%2Fdemo/audit')).status, 400);
});

test('the path scrub works when ARGENT_WORK_HOME is written with forward slashes', async (t) => {
  const dir = tmpDir(t);
  const fwd = `${dir.replace(/\\/g, '/')}/store`;
  const w = await startWire(t, { ARGENT_WORK_HOME: fwd });
  const repo = mkRepo(t);
  assert.equal((await w.json('POST', '/work/projects', { name: 'Demo', repoPath: repo, id: 'demo', prefix: 'DEM' })).status, 200);
  branchWithWork(repo, 'feat/dem-001-first');
  const a = await w.json('POST', '/work/demo/adopt', { branch: 'feat/dem-001-first' });
  const file = join(dir, 'store', 'demo', 'tasks', `${a.body.task.id}.json`);
  writeFileSync(file, '{ broken');
  const d = await w.json('GET', `/work/demo/tasks/${a.body.task.id}`);
  assert.equal(d.status, 409);
  assert.match(d.body.message, /<work store>/, 'the scrub ran');
  for (const home of [fwd, join(dir, 'store'), dir.replace(/\\/g, '/')]) assert.equal(leaks(d.body, home), false, home);
  const v = await w.json('GET', '/work/demo');
  for (const home of [fwd, join(dir, 'store')]) assert.equal(leaks(v.body, home), false, home);
});

test('registration refuses network paths before touching them, and stores the resolved path', async (t) => {
  const w = await startWire(t);
  for (const p of ['\\\\server\\share\\repo', '//server/share/repo', '\\\\?\\UNC\\server\\share\\repo', '\\\\?\\C:\\repo', '\\\\.\\C:\\repo']) {
    const r = await w.json('POST', '/work/projects', { name: 'Net', repoPath: p });
    assert.equal(r.status, 400, p);
    assert.match(r.body.message, /network path/, p);
  }
  assert.equal(existsSync(w.home), false, 'nothing was written');
  // a link (junction on Windows, symlink elsewhere) to a repo: the real folder is what gets stored
  const repo = mkRepo(t);
  const holder = tmpDir(t);
  const link = join(holder, 'link');
  try { symlinkSync(repo, link, 'junction'); } catch (err) { t.diagnostic(`link not possible here (${err.code}): resolved-path check skipped`); return; }
  const ok = await w.json('POST', '/work/projects', { name: 'Linked', repoPath: link });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.project.repoPath, realpathSync.native(repo));
  rmSync(link, { force: true });
});

test('the verify answer scrubs branch reasons', async (t) => {
  const w = await withProject(t);
  const a = await adopt(w, 'feat/dem-001-first');
  const v = await w.json('POST', `/work/demo/tasks/${a.body.task.id}/verify`, {});
  assert.equal(v.status, 200);
  assert.equal(leaks(v.body, w.home), false);
});
