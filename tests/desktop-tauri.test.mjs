import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { encode, decode, parseArgs, run, watchClearance, restartDetail } from '../desktop-tauri/helper.mjs';

const BRIDGE = readFileSync(fileURLToPath(new URL('../desktop-tauri/src-tauri/src/bridge.js', import.meta.url)), 'utf8');

/** Run bridge.js as main.rs injects it (port put in) in a fake page; returns { win, calls }. */
function loadBridge({ href = 'http://127.0.0.1:7796/', port = 7796, framed = false, internals = true, answers = {} } = {}) {
  const calls = [];
  const loc = new URL(href);
  const win = { location: { protocol: loc.protocol, hostname: loc.hostname, port: loc.port } };
  win.top = framed ? {} : win;
  if (internals) {
    win.__TAURI_INTERNALS__ = {
      invoke: (cmd, args) => { calls.push([cmd, args]); return Promise.resolve(answers[cmd]); },
      transformCallback: (cb) => { calls.push(['callback', cb]); return 42; },
    };
  }
  runInNewContext(BRIDGE.replaceAll('__ARGENT_PORT__', String(port)), { window: win, Object, Array, String, Promise });
  return { win, calls };
}

test('bridge: defines the same four calls as the Electron preload, frozen and not replaceable', async () => {
  const { win, calls } = loadBridge({ answers: { open_terminal: [true, 'claude /login'], notify: true, restart_wire: [false, 'busy'] } });
  const d = win.argentDesktop;
  assert.deepEqual(Object.keys(d).sort(), ['notify', 'onOpenAccounts', 'openTerminal', 'restartWire']);
  assert.ok(Object.isFrozen(d));
  assert.throws(() => { 'use strict'; win.argentDesktop = {}; });
  const plain = (v) => JSON.parse(JSON.stringify(v));          // objects made in the page's realm
  assert.deepEqual(plain(await d.openTerminal('claude', 'login')), { ok: true, command: 'claude /login' });
  assert.equal(await d.notify('login-done', 'claude'), true);
  assert.deepEqual(plain(await d.restartWire()), { ok: false, error: 'busy' });
  d.onOpenAccounts('not a function');
  d.onOpenAccounts(() => {});
  assert.deepEqual(calls.map((c) => c[0]), ['open_terminal', 'notify', 'restart_wire', 'callback', 'plugin:event|listen']);
  assert.deepEqual(plain(calls[0][1]), { tool: 'claude', action: 'login' });
  assert.equal(calls[4][1].event, 'argent:open-accounts');
});

test('bridge: absent on any other origin, port, scheme, in a frame, or without Tauri', () => {
  for (const opts of [{ href: 'http://127.0.0.1:7797/' }, { href: 'http://localhost:7796/' }, { href: 'https://127.0.0.1:7796/' },
    { href: 'http://evil.com:7796/' }, { framed: true }, { internals: false }]) {
    assert.equal(loadBridge(opts).win.argentDesktop, undefined, JSON.stringify(opts));
  }
});

const base = { port: 7796, root: 'C:/argent', wireNode: 'C:/node.exe', args: [] };
const yes = () => true;

test('encode/decode: values with tabs, newlines and backslashes survive one line each', () => {
  const obj = { ok: true, detail: 'line one\nline\ttwo \\ C:\\x\r\n', n: 3 };
  const text = encode({ ...obj, skip: undefined, none: null });
  assert.equal(text.split('\n').filter(Boolean).length, 3);
  assert.deepEqual(decode(text), { ok: 'true', detail: obj.detail, n: '3' });
});

test('parseArgs: needs a command, a numeric port in range and a root', () => {
  assert.deepEqual(parseArgs(['fresh', '--port', '7796', '--root', 'C:/a', '--changed']).changed, true);
  const t = parseArgs(['terminal', '--port', '7796', '--root', 'C:/a', 'claude', 'login']);
  assert.deepEqual([t.command, t.port, t.args], ['terminal', 7796, ['claude', 'login']]);
  for (const bad of [[], ['fresh', '--root', 'r'], ['fresh', '--port', '0', '--root', 'r'], ['fresh', '--port', '70000', '--root', 'r'],
    ['fresh', '--port', '77x', '--root', 'r'], ['fresh', '--port', '7796'], ['fresh', '--port', '7796', '--root', 'r', '--evil', 'x']]) {
    assert.ok(parseArgs(bad).error, JSON.stringify(bad));
  }
});

test('fresh: a running Wire is stopped and started again (ARG-086)', async () => {
  let upNow = true; const calls = [];
  const r = await run({ ...base, command: 'fresh' }, {
    exists: yes, probeImpl: async () => upNow,
    stopImpl: async () => { calls.push('stop'); upNow = false; return { stopped: true }; },
    startImpl: async (o) => { calls.push(`start ${o.port} ${o.nodePath} ${o.appRoot}`); upNow = true; return { ok: true }; },
  });
  assert.deepEqual(calls, ['stop', 'start 7796 C:/node.exe C:/argent']);
  assert.equal(r.ok, true); assert.equal(r.kept, false); assert.equal(r.message, undefined);
});

test('fresh: a Wire that cannot be stopped is kept and the launch says why (ARG-087)', async () => {
  const r = await run({ ...base, command: 'fresh', changed: true }, {
    exists: yes, probeImpl: async () => true, stopImpl: async () => ({ stopped: false, reason: 'no-pidfile' }),
    startImpl: async () => { throw new Error('must not start'); },
  });
  assert.equal(r.ok, true); assert.equal(r.kept, true); assert.equal(r.reason, 'no-pidfile');
  assert.equal(r.message, 'The Wire is still the previous version.');
  assert.match(r.detail, /not started by the app/);
});

test('fresh: no Node keeps a running Wire and never stops it; a Wire that does not start reports its log', async () => {
  const kept = await run({ ...base, command: 'fresh' }, { exists: () => false, probeImpl: async () => true,
    stopImpl: async () => { throw new Error('must not stop'); } });
  assert.equal(kept.kept, true); assert.equal(kept.reason, 'node-missing');
  const failed = await run({ ...base, command: 'fresh' }, { exists: yes, probeImpl: async () => false,
    startImpl: async () => ({ ok: false, logPath: 'C:/argent/logs/wire-x.log' }) });
  assert.deepEqual([failed.ok, failed.error, failed.logPath], [false, 'start-failed', 'C:/argent/logs/wire-x.log']);
});

test('restart: a failed stop is an error with plain words; recover never stops a running Wire', async () => {
  const r = await run({ ...base, command: 'restart' }, { exists: yes, probeImpl: async () => true,
    stopImpl: async () => ({ stopped: false, reason: 'other-port' }) });
  assert.equal(r.ok, false); assert.match(r.detail, /different port/);
  assert.match(restartDetail('start-failed'), /logs folder/);
  const rec = await run({ ...base, command: 'recover' }, { exists: yes, probeImpl: async () => true,
    stopImpl: async () => { throw new Error('must not stop'); } });
  assert.equal(rec.ok, true);
});

test('stop: the tray dialog text for both outcomes', async () => {
  const ok = await run({ ...base, command: 'stop' }, { stopImpl: async () => ({ stopped: true }) });
  assert.equal(ok.message, 'The Wire stopped.');
  const no = await run({ ...base, command: 'stop' }, { stopImpl: async () => ({ stopped: false, reason: 'not-answering' }) });
  assert.equal(no.stopped, false); assert.match(no.detail, /Nothing answers/);
});

test('terminal: only LAUNCH-table tools and actions, run detached with a fixed argv', async () => {
  const spawned = [];
  const spawnImpl = (file, args, opts) => { spawned.push({ file, args, opts }); return { on() {}, unref() {} }; };
  const bad = await run({ ...base, command: 'terminal', args: ['claude', 'rm -rf'] }, { spawnImpl });
  assert.deepEqual(bad, { ok: false, error: 'bad tool or action' });
  assert.equal(spawned.length, 0);
  const good = await run({ ...base, command: 'terminal', args: ['claude', 'login'] }, { spawnImpl });
  assert.equal(good.ok, true);
  assert.equal(spawned[0].opts.detached, true);
});

test('notice: fixed text for known kinds and tools only', async () => {
  assert.equal((await run({ ...base, command: 'notice', args: ['login-done', 'codex'] })).title, 'Codex: logged in');
  assert.deepEqual(await run({ ...base, command: 'notice', args: ['<img>', 'claude'] }), { none: true });
  assert.deepEqual(await run({ ...base, command: 'notice', args: ['login-done', 'evil'] }), { none: true });
});

test('sync and setup: refuse a foreign folder with the Electron wording; setup passes the shipped Node', async () => {
  const refused = await run({ ...base, command: 'sync', home: 'C:/h', src: 'C:/s', version: '1' },
    { sync: () => ({ ok: false, reason: 'checkout', detail: 'C:/h' }) });
  assert.equal(refused.ok, false); assert.match(refused.message, /git checkout/);
  const synced = await run({ ...base, command: 'sync', home: 'C:/h', src: 'C:/s', version: '1' },
    { sync: () => ({ ok: true, changed: true, warnings: [] }), hooks: () => false });
  assert.deepEqual(synced, { ok: true, changed: true, warnings: 0, hooks: false });
  let seen;
  const setup = await run({ ...base, command: 'setup', home: 'C:/h', dry: true }, { installer: (o) => { seen = o; return { ok: true, output: 'x'.repeat(5000) }; } });
  assert.deepEqual(seen, { home: 'C:/h', nodePath: 'C:/node.exe', dry: true });
  assert.equal(setup.output.length, 3000);
});

test('unknown commands are refused', async () => {
  assert.deepEqual(await run({ ...base, command: 'rm' }), { ok: false, error: 'unknown command rm' });
});

test('watchClearance: token from the page, /stream with Origin and token, one note per Clearance prompt', async () => {
  const seen = [];
  const server = createServer((req, res) => {
    if (req.url === '/') { res.end('<html><meta name="argent-boss" content="tok123"></html>'); return; }
    seen.push({ origin: req.headers.origin, boss: req.headers['x-argent-boss'] });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: snapshot\ndata: {"note":"needs your permission"}\n\n');
    res.write('data: {"session":"s1","note":"Claude needs your permission to use Bash"}\n\n');
    res.write('data: {"session":"s1","note":"Claude needs your permission to use Bash"}\n\n');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const notes = [];
  let stop;
  await new Promise((done) => { stop = watchClearance({ port, onNote: (n) => { notes.push(n); done(); } }); });
  await new Promise((r) => setTimeout(r, 100));
  stop(); server.closeAllConnections(); server.close();
  assert.deepEqual(seen[0], { origin: `http://127.0.0.1:${port}`, boss: 'tok123' });
  assert.deepEqual(notes, [{ title: 'Clearance needed', body: 'A session is waiting for your OK to use Bash.' }]);
});
