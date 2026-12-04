import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkClient, createPoller, mapError, MIN_POLL_MS } from '../ops-room/work-client.js';

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => { if (body === undefined) throw new Error('empty'); return body; } });

function fake(...replies) {
  const calls = [];
  const f = async (url, init) => { calls.push({ url, init }); const r = replies.shift(); if (r instanceof Error) throw r; return r; };
  return { f, calls };
}

test('every call sends the boss token header; POST sends JSON', async () => {
  const { f, calls } = fake(reply(200, { projects: [] }), reply(200, { project: {} }), reply(200, { outcome: 'merged' }), reply(200, { task: {} }));
  const c = createWorkClient({ fetch: f, token: () => 'tok123' });
  await c.projects(); await c.project('my-proj'); await c.verify('my-proj', 'ARG-001'); await c.adopt('my-proj', 'feat/x');
  assert.deepEqual(calls.map((x) => x.url), ['/work/projects', '/work/my-proj', '/work/my-proj/tasks/ARG-001/verify', '/work/my-proj/adopt']);
  for (const x of calls) { assert.equal(x.init.headers['x-argent-boss'], 'tok123'); assert.equal(x.init.cache, 'no-store'); }
  assert.equal(calls[0].init.method, 'GET'); assert.equal(calls[0].init.body, undefined);
  assert.equal(calls[2].init.method, 'POST');
  assert.equal(calls[2].init.headers['content-type'], 'application/json');
  assert.equal(calls[2].init.body, '{}');
  assert.deepEqual(JSON.parse(calls[3].init.body), { branch: 'feat/x' });
});

test('the token is read fresh on each call', async () => {
  let t = 'a';
  const { f, calls } = fake(reply(200, {}), reply(200, {}));
  const c = createWorkClient({ fetch: f, token: () => t });
  await c.projects(); t = 'b'; await c.projects();
  assert.deepEqual(calls.map((x) => x.init.headers['x-argent-boss']), ['a', 'b']);
});

test('ids are encoded, never put raw in the path', async () => {
  const { f, calls } = fake(reply(200, {}));
  await createWorkClient({ fetch: f }).project('a/../b?x=1');
  assert.equal(calls[0].url, '/work/a%2F..%2Fb%3Fx%3D1');
});

test('success returns { ok, data }; a body that is not an object is an error', async () => {
  const c = createWorkClient({ fetch: fake(reply(200, { projects: [1] }), reply(200, undefined)).f });
  assert.deepEqual(await c.projects(), { ok: true, status: 200, data: { projects: [1] } });
  const bad = await c.projects();
  assert.equal(bad.ok, false); assert.equal(bad.kind, 'server');
});

test('error mapping: plain messages per status, never throws', async () => {
  const cases = [
    [401, {}, 'forbidden', /Reload the page/], [403, {}, 'forbidden', /origin check/],
    [404, {}, 'notfound', /Not found/], [409, { error: 'corrupt' }, 'corrupt', /damaged/],
    [409, { error: 'illegal', message: 'MERGED is set by verify' }, 'refused', /MERGED is set by verify/],
    [400, { error: 'invalid', message: 'branch is required' }, 'invalid', /branch is required/],
    [429, {}, 'busy', /Wait a minute/], [502, { error: 'git' }, 'git', /Git failed/], [500, { error: 'internal' }, 'corrupt', /work store/],
    [418, {}, 'server', /\(418\)/],
  ];
  for (const [status, body, kind, re] of cases) {
    const r = await createWorkClient({ fetch: fake(reply(status, body)).f }).project('p');
    assert.equal(r.ok, false, String(status)); assert.equal(r.kind, kind, String(status)); assert.match(r.message, re, String(status)); assert.equal(r.status, status);
  }
  assert.equal(mapError(401, null).kind, 'forbidden');
});

test('register: POSTs name and repoPath to /work/projects; 409 and 400 get plain messages; other errors pass through', async () => {
  const { f, calls } = fake(reply(201, { project: { id: 'p' } }), reply(409, { error: 'exists', message: 'project my-app already exists' }), reply(400, { error: 'invalid', message: 'repoPath must be an absolute path' }), reply(401, {}), reply(409, { error: 'corrupt' }));
  const c = createWorkClient({ fetch: f, token: () => 't' });
  const ok = await c.register('My App', 'C:\\dev\\my-app');
  assert.equal(ok.ok, true);
  assert.equal(calls[0].url, '/work/projects'); assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), { name: 'My App', repoPath: 'C:\\dev\\my-app' });
  const dup = await c.register('a', 'b');
  assert.equal(dup.ok, false); assert.equal(dup.status, 409); assert.match(dup.message, /already registered/); assert.doesNotMatch(dup.message, /leaked/);
  const bad = await c.register('a', 'b');
  assert.equal(bad.status, 400); assert.match(bad.message, /Git repository/);
  assert.equal((await c.register('a', 'b')).kind, 'forbidden');
  assert.equal((await c.register('a', 'b')).kind, 'corrupt');
});

test('register: 409 prefix taken is told apart from project exists; 400 maps by reason, otherwise the Wire message shows', async () => {
  const { f } = fake(
    reply(409, { error: 'exists', message: 'prefix ARG is already used by another project (pass --prefix)' }),
    reply(409, { error: 'exists', message: 'project argent-x already exists' }),
    reply(409, { error: 'busy', message: 'the registry is busy, try again' }),
    reply(400, { error: 'invalid', message: 'C:\\dev\\x is not a Git repository (no .git)' }),
    reply(400, { error: 'invalid', message: 'repoPath must be a local folder, not a network path' }),
    reply(400, { error: 'invalid', message: 'invalid project id' }),
  );
  const c = createWorkClient({ fetch: f });
  const pre = await c.register('argent-x', 'C:\\dev\\x');
  assert.match(pre.message, /prefix ARG is already used/); assert.match(pre.message, /--prefix/); assert.doesNotMatch(pre.message, /already registered/);
  const ex = await c.register('argent-x', 'C:\\dev\\x');
  assert.match(ex.message, /already registered/);
  assert.equal((await c.register('a', 'b')).message, 'the registry is busy, try again');
  assert.match((await c.register('a', 'b')).message, /Git repository/);
  assert.match((await c.register('a', 'b')).message, /existing local folder/);
  assert.equal((await c.register('???', 'b')).message, 'invalid project id');
});

test('an error body that is not JSON still maps; a network failure is its own kind', async () => {
  const r = await createWorkClient({ fetch: fake(reply(500, undefined)).f }).projects();
  assert.equal(r.kind, 'corrupt');
  const n = await createWorkClient({ fetch: fake(new TypeError('failed')).f }).projects();
  assert.deepEqual([n.ok, n.kind, n.message], [false, 'network', 'Cannot reach the Wire.']);
});

function clock() {
  const t = { now: 0, timers: [] };
  t.setTimer = (fn, ms) => { t.timers.push({ fn, ms }); return t.timers.length; };
  t.clearTimer = () => { t.cleared = true; };
  return t;
}

test('poller never asks faster than the floor, however small the request', () => {
  assert.equal(MIN_POLL_MS, 10_000);
  for (const ms of [1, 500, 9999, NaN, undefined]) {
    const k = clock();
    const p = createPoller({ run() {}, ms, setTimer: k.setTimer, clearTimer: k.clearTimer });
    p.start();
    assert.equal(k.timers[0].ms, 10_000, String(ms));
    assert.equal(p.every, 10_000);
  }
  const k = clock();
  createPoller({ run() {}, ms: 30_000, setTimer: k.setTimer }).start();
  assert.equal(k.timers[0].ms, 30_000);
});

test('poller runs only while started and the page is visible; stop clears the timer', () => {
  const k = clock(); let runs = 0, hidden = false;
  const p = createPoller({ run: () => { runs++; }, visible: () => !hidden, setTimer: k.setTimer, clearTimer: k.clearTimer });
  assert.equal(p.running, false);
  p.start(); p.start();
  assert.equal(k.timers.length, 1);                      // starting twice does not double the timer
  k.timers[0].fn(); assert.equal(runs, 1);
  hidden = true; k.timers[0].fn(); assert.equal(runs, 1);   // hidden: tick skipped
  hidden = false;
  p.stop(); assert.equal(k.cleared, true); assert.equal(p.running, false);
  k.timers[0].fn(); assert.equal(runs, 1);               // a stray tick after stop does nothing
});

test('the interval tick does not double a read that kick() just made', () => {
  const k = clock(); let runs = 0, now = 50_000;
  const p = createPoller({ run: () => { runs++; }, setTimer: k.setTimer, clearTimer: k.clearTimer, now: () => now });
  p.start();
  p.kick(); assert.equal(runs, 1);
  now += 2000; k.timers[0].fn(); assert.equal(runs, 1);       // tick 2 s after the kick: skipped
  now += 8000; k.timers[0].fn(); assert.equal(runs, 2);       // a full interval after the last read: runs
});

test('kick (back on the page) still respects the floor after the last read', () => {
  const k = clock(); let runs = 0, now = 100_000;
  const p = createPoller({ run: () => { runs++; }, setTimer: k.setTimer, clearTimer: k.clearTimer, now: () => now });
  p.start();
  p.kick(); assert.equal(runs, 1);                       // nothing read yet: allowed
  now += 3000; p.kick(); assert.equal(runs, 1);          // 3 s later: refused
  now += 7000; p.kick(); assert.equal(runs, 2);          // 10 s after the last read: allowed
  p.mark(); now += 1000; p.kick(); assert.equal(runs, 2);   // a manual read counts too
  p.stop(); now += 60_000; p.kick(); assert.equal(runs, 2); // stopped: never
});
