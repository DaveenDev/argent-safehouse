import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startWire } from '../bin/launch.mjs';
import { stopWire, readWirePid, describeStop } from '../desktop/wire-control.mjs';
import { isLocalRoom, externalUrlOk, findNode, SseParser, ClearanceNotifier, backoffMs, terminalCommand, accountNotice, createGate, hasCommand } from '../desktop/shell-core.mjs';

const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');

test('isLocalRoom: only the Wire\'s own origin on its own port', () => {
  assert.equal(isLocalRoom('http://127.0.0.1:7717/', 7717), true);
  assert.equal(isLocalRoom('http://127.0.0.1:7717/?view=tactical&project=handler-2', 7717), true);
  for (const bad of ['http://127.0.0.1:7718/', 'http://localhost:7717/', 'https://127.0.0.1:7717/', 'http://127.0.0.1.evil.com:7717/',
    'http://user:pw@127.0.0.1:7717/', 'http://evil.com/', 'file:///C:/x', 'javascript:alert(1)', 'not a url', '', undefined]) {
    assert.equal(isLocalRoom(bad, 7717), false, String(bad));
  }
});

test('externalUrlOk: https only, never file:, javascript:, http: or custom schemes', () => {
  assert.equal(externalUrlOk('https://docs.anthropic.com/x'), true);
  for (const bad of ['http://example.com', 'file:///etc/passwd', 'javascript:alert(1)', 'ms-msdt:/x', 'vscode://x', 'nope', '']) assert.equal(externalUrlOk(bad), false, bad);
});

test('findNode: picks node.exe on Windows (not a .cmd shim), node on POSIX, and "" when absent', () => {
  const ran = [];
  const win = findNode('win32', (f, a) => { ran.push([f, a]); return 'C:\\nvm\\node.cmd\r\nC:\\Program Files\\nodejs\\node.exe\r\n'; });
  assert.equal(win, 'C:\\Program Files\\nodejs\\node.exe');
  assert.deepEqual(ran[0], ['where', ['node']]);
  assert.equal(findNode('linux', () => '/usr/local/bin/node\n'), '/usr/local/bin/node');
  assert.equal(findNode('linux', () => { throw new Error('not found'); }), '');
  assert.equal(findNode('win32', () => 'C:\\x\\node.cmd\r\n'), '');
});

test('SseParser: frames split across chunks, CRLF, snapshot frames skipped, broken JSON ignored', () => {
  const p = new SseParser();
  assert.deepEqual(p.push('event: snapshot\ndata: {"events":[{"perm":true}]}\n\n'), [], 'a snapshot replays history and is never an event');
  assert.deepEqual(p.push('data: {"event":"Stop","ses'), []);
  assert.deepEqual(p.push('sion":"s1"}\n\n'), [{ event: 'Stop', session: 's1' }]);
  assert.deepEqual(p.push(': ping\n\ndata: {oops}\n\ndata: {"a":1}\r\n\r\n'), [{ a: 1 }]);
  assert.deepEqual(p.push('data: {"a":1}\n\ndata: {"b":2}\n\n'), [{ a: 1 }, { b: 2 }]);
});

test('ClearanceNotifier: permission prompts only, once per session per quiet window, no raw text shown', () => {
  let t = 0;
  const n = new ClearanceNotifier({ quietMs: 1000, now: () => t });
  assert.equal(n.onEvent({ event: 'Stop', session: 's1' }), null);
  assert.equal(n.onEvent({ event: 'Notification', session: 's1', note: 'Claude is waiting for your input' }), null);
  const a = n.onEvent({ event: 'Notification', session: 's1', perm: true, note: 'Claude needs your permission to use Bash' });
  assert.deepEqual(a, { title: 'Clearance needed', body: 'A session is waiting for your OK to use Bash.' });
  assert.equal(n.onEvent({ event: 'Notification', session: 's1', perm: true }), null, 'a repeat inside the window');
  assert.ok(n.onEvent({ event: 'Notification', session: 's2', perm: true }), 'another session is announced');
  t = 1500;
  assert.equal(n.onEvent({ event: 'Notification', session: 's1', perm: true }).body, 'A session is waiting for your OK.', 'after the window, and no tool name known');
  assert.ok(!JSON.stringify(a).includes('Claude needs'), 'the note text itself is not put on the desktop');
});

test('backoffMs: 2 s doubling, capped at 30 s', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(backoffMs), [2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});

test('startWire: nodePath decides the binary (the desktop app must not spawn Electron as the Wire); default unchanged', async () => {
  const calls = [];
  const mk = (extra) => ({ port: 7799, spawnImpl: (cmd, args, opts) => { calls.push({ cmd, opts }); return { unref() {} }; }, probeImpl: async () => true, logDir: process.env.TMPDIR || '/tmp', waitMs: 50, pollMs: 5, ...extra });
  await startWire(mk({ nodePath: '/opt/node/bin/node' }));
  await startWire(mk({}));
  assert.equal(calls[0].cmd, '/opt/node/bin/node');
  assert.equal(calls[1].cmd, process.execPath);
  assert.ok(!('env' in calls[1].opts), 'no env option unless asked for');
});

test('the Electron window stays locked down and the Wire stays a separate process', () => {
  const main = read('../desktop/main.mjs');
  assert.match(main, /contextIsolation: true/);
  assert.match(main, /nodeIntegration: false/);
  assert.match(main, /sandbox: true/);
  assert.match(main, /preload: join\(HERE, 'preload\.cjs'\)/, 'the only preload is the narrow bridge');
  const handlers = [...main.matchAll(/ipcMain\.handle\('([^']+)', \(e[^)]*\) => \{\s*if \(!fromRoom\(e\)\)/g)].map((m) => m[1]).sort();
  assert.deepEqual(handlers, ['argent:notify', 'argent:open-terminal'], 'every inline handler checks the sender first (restart-wire: makeRestartHandler, tested in wire-restart.test.mjs)');
  assert.match(main, /ipcMain\.handle\('argent:restart-wire', makeRestartHandler\(\{\s*fromRoom,/);
  assert.equal((main.match(/ipcMain\.(handle|on)\(/g) ?? []).length, 3, 'no other IPC');
  assert.match(main, /cb\(perm === 'clipboard-sanitized-write' && isLocalRoom\(details\?\.requestingUrl, PORT\)\)/, 'only clipboard writes, only from the room');
  assert.match(main, /setWindowOpenHandler/);
  assert.match(main, /will-navigate/);
  assert.match(main, /nodePath/, 'the Wire is started with the system Node, not process.execPath');
  assert.ok(!/ELECTRON_RUN_AS_NODE/.test(main), 'the Wire runs on a real Node, never on Electron as Node');
  const pkg = JSON.parse(read('../desktop/package.json'));
  assert.equal(pkg.main, 'main.mjs');
  assert.match(pkg.devDependencies.electron, /^\d+\.\d+\.\d+$/, 'pinned exactly');
  const root = JSON.parse(read('../package.json'));
  assert.ok(!root.dependencies?.electron && !root.devDependencies?.electron, 'electron is not a root dependency');
});

test('startWire: appRoot decides the script, the working folder and the log folder', async () => {
  const seen = [];
  const dir = mkdtempSync(join(tmpdir(), 'argent-ar-'));
  try {
    await startWire({ port: 7798, nodePath: 'n', appRoot: dir, spawnImpl: (cmd, args, opts) => { seen.push({ args, opts }); return { unref() {} }; }, probeImpl: async () => true, waitMs: 50, pollMs: 5 });
    assert.equal(seen[0].args[0], join(dir, 'wire', 'server.mjs'));
    assert.equal(seen[0].opts.cwd, dir);
    assert.ok(seen[0].opts.detached, 'the Wire outlives the app');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('stopWire: only ends the process the pidfile names, on this port, alive and answering', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'argent-sw-'));
  try {
    const pid = (o) => { mkdirSync(join(dir, 'logs'), { recursive: true }); writeFileSync(join(dir, 'logs', 'wire.pid'), typeof o === 'string' ? o : JSON.stringify(o)); };
    const killed = [];
    let up = true;
    const base = { appRoot: dir, port: 7717, kill: (p) => { killed.push(p); up = false; }, alive: () => true, probeImpl: async () => up, waitMs: 500, pollMs: 5 };
    assert.deepEqual(await stopWire(base), { stopped: false, reason: 'no-pidfile' });
    pid('garbage'); assert.equal(readWirePid(dir), null);
    pid({ pid: 1, port: 7717 }); assert.equal(readWirePid(dir), null, 'pid 1 is never accepted');
    pid({ pid: 4242, port: 7000 });
    assert.equal((await stopWire(base)).reason, 'other-port');
    pid({ pid: 4242, port: 7717 });
    assert.equal((await stopWire({ ...base, alive: () => false })).reason, 'not-running', 'a stale pidfile');
    up = false; assert.equal((await stopWire(base)).reason, 'not-answering', 'a reused pid with nothing on the port');
    assert.deepEqual(killed, [], 'nothing was signalled in any refusal');
    up = true;
    assert.deepEqual(await stopWire(base), { stopped: true });
    assert.deepEqual(killed, [4242]);
    assert.equal(readWirePid(dir), null, 'the pidfile is removed once the Wire is gone');
    pid({ pid: 4242, port: 7717 }); up = true; assert.equal((await stopWire({ ...base, kill: () => {} })).reason, 'still-running');
    for (const r of ['no-pidfile', 'other-port', 'not-running', 'not-answering', 'still-running']) assert.ok(describeStop(r).length > 20);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the preload exposes four fixed requests and nothing else', () => {
  const pre = read('../desktop/preload.cjs');
  assert.match(pre, /exposeInMainWorld\('argentDesktop'/);
  const channels = [...pre.matchAll(/ipcRenderer\.(invoke|on|send|sendSync)\('([^']+)'/g)].map((m) => `${m[1]}:${m[2]}`).sort();
  assert.deepEqual(channels, ['invoke:argent:notify', 'invoke:argent:open-terminal', 'invoke:argent:restart-wire', 'on:argent:open-accounts']);
  assert.ok(!/require\('(?!electron')/.test(pre), 'only electron is required');
  assert.ok(!/[:,{]\s*ipcRenderer\s*[,}]/.test(pre.split('exposeInMainWorld')[1]), 'ipcRenderer itself is never handed to the page');
});

test('terminalCommand: the fixed LAUNCH command in a window of the user\'s own, for each OS', () => {
  const w = terminalCommand('claude', 'login', { platform: 'win32' });
  assert.equal(w.file, 'cmd.exe');
  assert.deepEqual(w.args, ['/d', '/c', 'start', 'Argent - Claude Code login', 'cmd.exe', '/k', 'claude', 'auth', 'login', '--claudeai']);
  assert.equal(w.command, 'claude auth login --claudeai');
  assert.deepEqual(terminalCommand('codex', 'loginApi', { platform: 'win32' }).args.slice(-3), ['codex', 'login', '--with-api-key']);
  const m = terminalCommand('claude', 'logout', { platform: 'darwin' });
  assert.equal(m.file, 'osascript');
  assert.deepEqual(m.args, ['-e', 'tell application "Terminal" to do script "claude auth logout"', '-e', 'tell application "Terminal" to activate']);
  const seen = [];
  const l = terminalCommand('codex', 'login', { platform: 'linux', has: (n) => { seen.push(n); return n === 'konsole'; } });
  assert.equal(l.file, 'konsole');
  assert.deepEqual(l.args.slice(0, 3), ['-e', 'sh', '-c']);
  assert.match(l.args[3], /^codex login; echo; .*read _$/);
  assert.deepEqual(seen, ['x-terminal-emulator', 'gnome-terminal', 'konsole'], 'tried in order, stops at the first');
  assert.deepEqual(terminalCommand('claude', 'login', { platform: 'linux', has: () => false }), { error: 'no terminal' });
  for (const [t, a] of [['claude', 'rm'], ['bash', 'login'], ['claude', 'constructor'], ['__proto__', 'login'], [1, 'login'], ['claude', undefined]]) {
    assert.deepEqual(terminalCommand(t, a, { platform: 'win32' }), { error: 'bad tool or action' }, `${t} ${a}`);
  }
  assert.equal(hasCommand('x', 'linux', () => 'ok'), true);
  assert.equal(hasCommand('x', 'linux', () => { throw new Error('no'); }), false);
});

test('accountNotice and createGate', () => {
  assert.deepEqual(Object.keys(accountNotice('login-done', 'claude')), ['title', 'body']);
  assert.match(accountNotice('logged-out', 'claude').title, /Claude Code is logged out/);
  assert.match(accountNotice('logout-done', 'codex').title, /^Codex/);
  for (const [k, t] of [['login-done', 'gemini'], ['hack', 'claude'], ['logged-out', '__proto__'], [undefined, undefined]]) assert.equal(accountNotice(k, t), null, `${k} ${t}`);
  let t = 0;
  const g = createGate(1000, () => t);
  assert.equal(g.allow('a'), true);
  assert.equal(g.allow('a'), false);
  assert.equal(g.allow('b'), true);
  t = 1000; assert.equal(g.allow('a'), true);
});
