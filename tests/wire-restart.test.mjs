import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { freshStart, restartNow, recoverFromPage, createLock, makeRestartHandler, keptNotice, describeStop } from '../desktop/wire-control.mjs';
import { createGate } from '../desktop/shell-core.mjs';
import { wireRestartView, restartReason, mountWireRestart } from '../ops-room/wire-restart.js';

const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');

// fakes: up = does the Wire answer (a boolean, or a list of answers, one per probe, the last one repeating); stop and start record calls
const fakes = ({ up, stop = { stopped: true }, start = { ok: true } }) => {
  const calls = [], answers = Array.isArray(up) ? [...up] : [up];
  return { calls,
    probe: async () => (answers.length > 1 ? answers.shift() : answers[0]),
    stop: async () => { calls.push('stop'); return stop; },
    start: async () => { calls.push('start'); return start; } };
};

test('freshStart: a running Wire is stopped, then started', async () => {
  const f = fakes({ up: true });
  assert.deepEqual(await freshStart(f), { ok: true });
  assert.deepEqual(f.calls, ['stop', 'start']);
});

test('freshStart: a stopped Wire is only started', async () => {
  const f = fakes({ up: false });
  assert.deepEqual(await freshStart(f), { ok: true });
  assert.deepEqual(f.calls, ['start']);
});

test('freshStart: a Wire that cannot be stopped is kept, the app still opens, nothing is started', async () => {
  const f = fakes({ up: true, stop: { stopped: false, reason: 'no-pidfile' } });
  assert.deepEqual(await freshStart(f), { ok: true, kept: true, reason: 'no-pidfile' });
  assert.deepEqual(f.calls, ['stop']);
});

test('freshStart: a failed start is not ok', async () => {
  const f = fakes({ up: false, start: { ok: false, error: 'start-failed' } });
  assert.deepEqual(await freshStart(f), { ok: false, error: 'start-failed' });
});

test('restartNow: a failed stop is an error in plain words and starts nothing', async () => {
  const f = fakes({ up: true, stop: { stopped: false, reason: 'still-running' } });
  const r = await restartNow(f);
  assert.equal(r.ok, false);
  assert.match(r.error, /did not stop in time/);
  assert.deepEqual(f.calls, ['stop']);
});

test('restartNow: down -> start only; up -> stop then start', async () => {
  const a = fakes({ up: false }); assert.deepEqual(await restartNow(a), { ok: true }); assert.deepEqual(a.calls, ['start']);
  const b = fakes({ up: true }); assert.deepEqual(await restartNow(b), { ok: true }); assert.deepEqual(b.calls, ['stop', 'start']);
});

test('freshStart: the stop failed but the Wire died meanwhile -> it is started', async () => {
  const f = fakes({ up: [true, false], stop: { stopped: false, reason: 'not-running' } });
  assert.deepEqual(await freshStart(f), { ok: true });
  assert.deepEqual(f.calls, ['stop', 'start']);
});

test('freshStart: the stop failed and the Wire still answers -> kept, nothing started', async () => {
  const f = fakes({ up: [true, true], stop: { stopped: false, reason: 'not-answering' } });
  assert.deepEqual(await freshStart(f), { ok: true, kept: true, reason: 'not-answering' });
  assert.deepEqual(f.calls, ['stop']);
});

test('freshStart: no way to start it again (no Node) -> the running Wire is not stopped, it is kept', async () => {
  const f = fakes({ up: true });
  assert.deepEqual(await freshStart({ ...f, canStart: () => false }), { ok: true, kept: true, reason: 'node-missing' });
  assert.deepEqual(f.calls, []);
  const g = fakes({ up: false });                                // nothing running: the start itself reports the problem
  await freshStart({ ...g, canStart: () => false });
  assert.deepEqual(g.calls, ['start']);
});

test('restartNow: no way to start it again -> error, the running Wire is not stopped', async () => {
  const f = fakes({ up: true });
  const r = await restartNow({ ...f, canStart: () => false });
  assert.equal(r.ok, false);
  assert.match(r.error, /Node\.js/);
  assert.deepEqual(f.calls, []);
});

test('keptNotice: a kept Wire is always explained, with the reason and what to do; an update is named', () => {
  for (const reason of ['no-pidfile', 'other-port', 'still-running', 'node-missing']) {
    const n = keptNotice({ reason });
    assert.equal(n.message, 'The Wire was not restarted.');
    assert.ok(n.detail.includes(describeStop(reason)), reason);
    assert.match(n.detail, /Stop it by hand/);
    assert.doesNotMatch(n.detail, /was updated/);
  }
  const u = keptNotice({ reason: 'no-pidfile', changed: true });
  assert.equal(u.message, 'The Wire is still the previous version.');
  assert.match(u.detail, /^Argent was updated, but the Wire/);
});

test('the launch shows the kept notice whenever a Wire was kept, not only after an update', () => {
  const main = read('../desktop/main.mjs');
  assert.match(main, /if \(fresh\.kept\) await dialog\.showMessageBox\([^\n]*keptNotice\(/);
  assert.doesNotMatch(main, /fresh\.kept && prep\.changed/);
});

test('recoverFromPage: a Wire that answers is never stopped or started', async () => {
  const f = fakes({ up: true });
  assert.deepEqual(await recoverFromPage(f), { ok: true });
  assert.deepEqual(f.calls, []);
});

test('recoverFromPage: a Wire that is down is started; a failed start is an error', async () => {
  const a = fakes({ up: false });
  assert.deepEqual(await recoverFromPage(a), { ok: true });
  assert.deepEqual(a.calls, ['start']);
  const b = fakes({ up: false, start: { ok: false, error: 'start-failed' } });
  assert.deepEqual(await recoverFromPage(b), { ok: false, error: 'start-failed' });
});

test('createLock: a job asked for while another runs is not run and gets busy; free again afterwards', async () => {
  const lock = createLock();
  let release, runs = 0;
  const gate = new Promise((r) => { release = r; });
  const p1 = lock.run(async () => { runs++; await gate; return { ok: true }; });
  assert.deepEqual(await lock.run(async () => { runs++; return { ok: true }; }), { ok: false, error: 'busy' });
  release();
  assert.deepEqual(await p1, { ok: true });
  assert.equal(runs, 1);
  assert.deepEqual(await lock.run(async () => ({ ok: true })), { ok: true });
  await assert.rejects(lock.run(async () => { throw new Error('x'); }));
  assert.deepEqual(await lock.run(async () => ({ ok: true })), { ok: true });       // a throw frees the lock
});

// the page's restart handler, with fake events
const handlerWith = ({ room = true, recover = async () => ({ ok: true }), now = () => 0 } = {}) => {
  const log = { recover: 0, reload: 0, args: [] };
  const h = makeRestartHandler({
    fromRoom: () => room,
    recover: async (...a) => { log.recover++; log.args.push(a); return recover(); },
    reload: () => { log.reload++; },
    gate: createGate(5000, now),
    schedule: (f) => f(),
  });
  return { h, log };
};

test('restart handler: a sender that is not the room is refused and nothing runs', async () => {
  const { h, log } = handlerWith({ room: false });
  assert.deepEqual(await h({}), { ok: false, error: 'refused' });
  assert.deepEqual([log.recover, log.reload], [0, 0]);
});

test('restart handler: ignores whatever the page sends; ok path reloads the room', async () => {
  const { h, log } = handlerWith();
  assert.deepEqual(await h({}, 'kill', { pid: 1 }, '--flag'), { ok: true });
  assert.deepEqual(log.args, [[]]);                              // recover got no page value
  assert.equal(log.reload, 1);
});

test('restart handler: a failure is passed on without a reload; a second request within the cooldown is busy', async () => {
  let t = 0;
  const { h, log } = handlerWith({ recover: async () => ({ ok: false, error: 'start-failed' }), now: () => t });
  assert.deepEqual(await h({}), { ok: false, error: 'start-failed' });
  assert.equal(log.reload, 0);
  t = 1000;
  assert.deepEqual(await h({}), { ok: false, error: 'busy' });
  assert.equal(log.recover, 1);
  t = 6000;
  assert.deepEqual(await h({}), { ok: false, error: 'start-failed' });                // the cooldown has passed
  assert.equal(log.recover, 2);
});

test('wireRestartView: shown only when offline and the desktop bridge exists', () => {
  assert.equal(wireRestartView({ live: true, hasBridge: true }).show, false);
  assert.equal(wireRestartView({ live: false, hasBridge: false }).show, false);
  assert.match(wireRestartView({ live: false, hasBridge: false }).title, /argent/);       // plain browser: a hint only
  const v = wireRestartView({ live: false, hasBridge: true });
  assert.deepEqual([v.show, v.disabled, v.label], [true, false, 'Restart the Wire']);
});

test('wireRestartView: busy disables the button and says Restarting…', () => {
  const v = wireRestartView({ live: false, hasBridge: true, busy: true });
  assert.deepEqual([v.show, v.disabled, v.label], [true, true, 'Restarting…']);
});

test('restartReason: plain words for the shell codes', () => {
  assert.match(restartReason('busy'), /already running/);
  assert.match(restartReason('node-missing'), /Node\.js/);
  assert.match(restartReason(undefined), /could not be restarted/);
  assert.equal(restartReason('The Wire did not stop in time.'), 'The Wire did not stop in time.');
});

// a tiny DOM stand-in: enough for mountWireRestart
const el = () => ({ hidden: false, disabled: false, textContent: '', title: '', listeners: {}, attrs: {},
  addEventListener(t, f) { this.listeners[t] = f; }, setAttribute(k, v) { this.attrs[k] = v; }, after() {} });
const fakeDoc = () => ({ createElement: () => el() });

test('mountWireRestart: shows when offline, click calls the bridge once, busy then back, reason on failure', async () => {
  const doc = fakeDoc(), anchor = el();
  let calls = 0, release;
  const bridge = { restartWire: () => { calls++; return new Promise((r) => { release = () => r({ ok: false, error: 'node-missing' }); }); } };
  const made = [];
  const realCreate = doc.createElement; doc.createElement = (t) => { const x = realCreate(t); made.push(x); return x; };
  const m = mountWireRestart({ doc, anchor, bridge });
  const [btn, note] = made;
  assert.equal(btn.hidden, true);
  m.setLive(false);
  assert.equal(btn.hidden, false);
  const click = btn.listeners.click();
  btn.listeners.click();                                          // a second click while busy does nothing
  assert.equal(calls, 1);
  assert.deepEqual([btn.disabled, btn.textContent], [true, 'Restarting…']);
  release(); await click;
  assert.deepEqual([btn.disabled, btn.textContent], [false, 'Restart the Wire']);
  assert.match(note.textContent, /Node\.js/);
  m.setLive(true);
  assert.equal(btn.hidden, true);
  assert.equal(note.hidden, true);
});

test('mountWireRestart: without the desktop bridge the button never shows', () => {
  const doc = fakeDoc(), anchor = el(), made = [];
  const realCreate = doc.createElement; doc.createElement = (t) => { const x = realCreate(t); made.push(x); return x; };
  const m = mountWireRestart({ doc, anchor, bridge: undefined });
  m.setLive(false);
  assert.equal(made[0].hidden, true);
  assert.match(anchor.title, /argent/);
});

test('the preload sends one fixed request and no page value', () => {
  assert.match(read('../desktop/preload.cjs'), /restartWire: \(\) => ipcRenderer\.invoke\('argent:restart-wire'\)/);
});
