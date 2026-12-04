import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConsole } from '../wire/console.mjs';

class FakePty {
  constructor(file, args, o) { this.file = file; this.args = args; this.o = o; this.writes = []; this.sizes = []; this.killed = false; }
  onData(cb) { this.data = cb; }
  onExit(cb) { this.exit = cb; }
  write(s) { this.writes.push(s); }
  resize(c, r) { this.sizes.push([c, r]); }
  kill() { this.killed = true; }
}

function rig(over = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'con-'));
  const ptys = [], frames = [], timers = [];
  const spawn = (f, a, o) => { const p = new FakePty(f, a, o); ptys.push(p); return p; };
  const opts = {
    spawn,
    env: { PATH: 'p', ARGENT_BOSS_TOKEN: 'secret', ARGENT_TOKEN: 't' },
    where: (n) => (n === 'claude' ? 'C:\\bin\\claude.exe\r\n' : ''),
    stateFile: join(dir, 'console.json'),
    defaultCwd: dir,
    autostart: true,
    emit: (id, f) => frames.push([id, f]),
    setTimeout: (fn) => { const t = { fn }; timers.push(t); return t; },
    clearTimeout: (t) => { t.dead = true; },
    ...over,
  };
  const flush = () => { while (timers.length) { const t = timers.shift(); if (!t.dead) t.fn(); } };
  return { c: createConsole(opts), ptys, frames, flush, dir, opts, spawn };
}

const UUID = '123e4567-e89b-42d3-a456-426614174000';
/** A rig with one project folder added: c.addProject(dir). Returns the tab id as `id`. */
function rigP(over = {}) {
  const r = rig(over);
  const id = r.c.addProject(r.dir).tab.id;
  return { ...r, id };
}
const sub = (name) => mkdtempSync(join(tmpdir(), name));

test('there is no fixed handler tab; attach never starts anything', () => {
  const { c, ptys, id, dir } = rigP();
  assert.equal(id, 'handler-1');
  assert.equal(c.attach('handler'), null);
  assert.deepEqual(c.attach(id), { scrollback: '' });
  assert.equal(ptys.length, 0);
  assert.equal(c.attach('nope'), null);
  const t = c.tabs()[0];
  assert.equal(t.kind, 'handler'); assert.equal(t.project, dir); assert.equal(t.missing, false); assert.equal(t.status, 'idle');
  assert.equal(createConsole({ ...rig().opts }).tabs().length, 0);
});

test('claude not found leaves the handler idle', () => {
  const { c, ptys, id } = rigP({ where: () => '' });
  assert.deepEqual(c.startProject(id), { error: 'claude not found' });
  assert.equal(ptys.length, 0);
  assert.equal(c.tabs()[0].status, 'idle');
});

test('startProject: fresh start has no --continue; cmd shim launched via comspec; resume passes --resume', () => {
  const { c, ptys, id } = rigP({ where: () => 'C:\\npm\\claude.cmd' });
  assert.deepEqual(c.startProject(id), { ok: true });
  assert.equal(ptys[0].args[0], '/d');
  assert.ok(!ptys[0].args.includes('--continue') && !ptys[0].args.includes('--resume'));
  const r = rigP();
  r.c.startProject(r.id);
  assert.deepEqual(r.ptys[0].args, []);
  assert.equal(r.ptys[0].o.cwd, r.dir);
  assert.deepEqual(r.c.startProject(r.id), { ok: true }, 'already running: no second process');
  assert.equal(r.ptys.length, 1);
});

test('startProject with a UUID resumes; anything else is refused and spawns nothing', () => {
  const { c, ptys, id } = rigP();
  assert.deepEqual(c.startProject(id, { resumeSession: 'x && calc' }), { error: 'bad session' });
  assert.deepEqual(c.startProject(id, { resumeSession: '--dangerous-skip' }), { error: 'bad session' });
  assert.deepEqual(c.startProject(id, { resumeSession: 5 }), { error: 'bad session' });
  assert.equal(ptys.length, 0);
  assert.deepEqual(c.startProject(id, { resumeSession: UUID }), { ok: true });
  assert.deepEqual(ptys[0].args.slice(-2), ['--resume', UUID]);
  assert.equal(c.tabs()[0].sessionId, UUID);
  assert.deepEqual(c.startProject('handler-99'), { error: 'no such project' });
  assert.deepEqual(c.startProject(id, { resumeSession: UUID }), { error: 'already running' }, 'a resume on a running tab is not silently dropped');
  assert.deepEqual(c.startProject(id), { ok: true }, 'no resume asked: unchanged');
  assert.equal(ptys.length, 1);
});

test('addProject: dedupes by case-insensitive path, saves { cwd, projects }, starts nothing', () => {
  const { c, ptys, opts } = rig({ isDir: () => true, platform: 'win32' });
  const a = c.addProject('C:\\A\\app');
  const b = c.addProject('c:\\a\\APP');
  assert.equal(a.tab.id, b.tab.id);
  assert.equal(c.tabs().length, 1);
  assert.deepEqual(JSON.parse(readFileSync(opts.stateFile, 'utf8')), { cwd: 'C:\\A\\app', projects: [{ cwd: 'C:\\A\\app' }] });
  assert.equal(ptys.length, 0);
  for (const bad of [undefined, '', '\\\\server\\share', '//server/share', 'relative/x', '\\foo']) assert.ok(c.addProject(bad).error, String(bad));
  const real = rig();
  assert.ok(real.c.addProject(join(real.dir, 'missing')).error);
  assert.equal(real.c.tabs().length, 0);
});

test('addProject on linux: paths differing only in case stay two tabs; slashes are not rewritten', () => {
  const { c, opts } = rig({ isDir: () => true, platform: 'linux' });
  const a = c.addProject('/a/App'), b = c.addProject('/a/app');
  assert.notEqual(a.tab.id, b.tab.id);
  assert.equal(c.addProject('/a/App').tab.id, a.tab.id, 'the same path still dedupes');
  assert.deepEqual(c.tabs().map((t) => t.project), ['/a/App', '/a/app']);
  assert.deepEqual(JSON.parse(readFileSync(opts.stateFile, 'utf8')).projects, [{ cwd: '/a/App' }, { cwd: '/a/app' }]);
});

test('a hand-edited state file: relative and UNC saved paths are skipped on load', () => {
  const { opts, spawn, dir } = rig();
  writeFileSync(opts.stateFile, JSON.stringify({ projects: [{ cwd: 'relative\\proj' }, { cwd: '\\\\srv\\share' }, { cwd: '\\foo' }, { cwd: dir }, { cwd: 7 }] }));
  assert.deepEqual(createConsole({ ...opts, spawn, platform: 'win32' }).tabs().map((t) => t.project), [dir]);
});

test('addProject: no change when the save fails', () => {
  const r = rig();
  const c = createConsole({ ...r.opts, stateFile: join(r.dir, 'nodir', 'x.json') });
  assert.match(c.addProject(r.dir).error, /cannot save/);
  assert.equal(c.tabs().length, 0);
});

test('max 4 running Handlers; a shell does not count; the 5th start is refused until one stops', () => {
  const { c, ptys } = rig({ where: (n) => (n === 'claude' ? 'C:\\bin\\claude.exe' : n === 'pwsh' ? 'pwsh' : '') });
  const ids = [1, 2, 3, 4, 5].map((i) => c.addProject(sub(`con-p${i}-`)).tab.id);
  c.openShell();
  for (const id of ids.slice(0, 4)) assert.deepEqual(c.startProject(id), { ok: true });
  assert.deepEqual(c.startProject(ids[4]), { error: 'max handlers' });
  assert.equal(ptys.length, 5, 'four handlers and one shell');
  assert.deepEqual(c.stopProject(ids[0]), { ok: true });
  assert.deepEqual(c.startProject(ids[4]), { ok: true });
});

test('stopProject stops only that Handler; removeProject stops and forgets it', () => {
  const { c, ptys, opts } = rig();
  const [a, b] = [sub('con-a-'), sub('con-b-')].map((d) => c.addProject(d).tab.id);
  c.startProject(a); c.startProject(b);
  c.stopProject(a);
  assert.equal(ptys[0].killed, true); assert.equal(ptys[1].killed, false);
  ptys[0].exit({ exitCode: 0 });
  const st = Object.fromEntries(c.tabs().map((t) => [t.id, t.status]));
  assert.deepEqual(st, { [a]: 'stopped', [b]: 'running' });
  assert.deepEqual(c.removeProject(b), { ok: true });
  assert.equal(ptys[1].killed, true);
  assert.deepEqual(c.tabs().map((t) => t.id), [a]);
  assert.equal(JSON.parse(readFileSync(opts.stateFile, 'utf8')).projects.length, 1);
  assert.equal(c.consoleIdOf(b), undefined);
  assert.ok(c.stopProject(b).error && c.removeProject(b).error);
});

test('saved projects come back idle after a restart and spawn nothing; a deleted folder shows as missing', () => {
  const { c, ptys, opts, spawn } = rig();
  const [d1, d2] = [sub('con-r1-'), sub('con-r2-')];
  const id1 = c.addProject(d1).tab.id; c.addProject(d2);
  c.startProject(id1);
  assert.equal(ptys.length, 1);
  const c2 = createConsole({ ...opts, spawn });
  assert.deepEqual(c2.tabs().map((t) => [t.project, t.status, t.missing]), [[d1, 'idle', false], [d2, 'idle', false]]);
  assert.equal(ptys.length, 1, 'nothing spawned on load');
  rmSync(d2, { recursive: true, force: true });
  const c3 = createConsole({ ...opts, spawn });
  const t2 = c3.tabs()[1];
  assert.equal(t2.missing, true);
  assert.deepEqual(c3.startProject(t2.id), { error: 'folder missing' });
  assert.equal(ptys.length, 1);
  writeFileSync(opts.stateFile, JSON.stringify({ cwd: d1 }));
  assert.deepEqual(createConsole({ ...opts, spawn }).tabs().map((t) => t.project), [d1], 'a legacy { cwd } file is one project');
});

test('a project path with spaces and an accent reaches spawn cwd intact', () => {
  const { c, ptys, dir } = rig();
  const p = join(dir, 'my proj [x]', 'caf\u00e9');
  mkdirSync(p, { recursive: true });
  const id = c.addProject(p).tab.id;
  c.startProject(id);
  assert.equal(ptys[0].o.cwd, p);
  assert.equal(c.tabs()[0].project, p);
});

test('noteSession records the session id on its Handler', () => {
  const { c, id } = rigP();
  c.noteSession(id, 's1'); c.noteSession('nope', 'x');
  assert.equal(c.tabs()[0].sessionId, 's1');
});

test('pty env is sanitised and carries a fresh console id per spawn', () => {
  const { c, ptys, id } = rigP();
  c.startProject(id);
  c.stopProject(id);
  c.startProject(id);
  const [a, b] = ptys.map((p) => p.o.env);
  assert.ok(a.ARGENT_CONSOLE_ID && b.ARGENT_CONSOLE_ID);
  assert.notEqual(a.ARGENT_CONSOLE_ID, b.ARGENT_CONSOLE_ID);
  assert.equal('ARGENT_BOSS_TOKEN' in a, false);
  assert.equal('ARGENT_TOKEN' in a, false);
  assert.equal(c.consoleIdOf(id), b.ARGENT_CONSOLE_ID);
  assert.equal(ptys[0].killed, true);
});

test('output is coalesced and kept in scrollback', () => {
  const { c, ptys, frames, flush, id } = rigP();
  c.startProject(id);
  ptys[0].data('a'); ptys[0].data('b'); ptys[0].data('c');
  assert.equal(frames.filter(([, f]) => f.type === 'data').length, 0);
  flush();
  const d = frames.filter(([, f]) => f.type === 'data');
  assert.equal(d.length, 1);
  assert.deepEqual(d[0], [id, { type: 'data', data: 'abc' }]);
  assert.equal(c.attach(id).scrollback, 'abc');
});

test('exit is reported, flushed first, never auto-restarted', async () => {
  const { c, ptys, frames, id } = rigP();
  c.startProject(id);
  ptys[0].data('bye');
  ptys[0].exit({ exitCode: 3 });
  ptys[0].data('late');
  const t = c.tabs()[0];
  assert.equal(t.status, 'exited');
  assert.equal(t.exitCode, 3);
  const kinds = frames.map(([, f]) => f.type);
  assert.ok(kinds.indexOf('data') < kinds.indexOf('exit'));
  assert.deepEqual(frames.find(([, f]) => f.type === 'exit'), [id, { type: 'exit', code: 3 }]);
  assert.equal(frames.filter(([, f]) => f.type === 'data').length, 1);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(ptys.length, 1);
  assert.equal(c.attach(id).scrollback, 'bye');
});

test('stop then start keeps scrollback and ignores the old pty', () => {
  const { c, ptys, flush, id } = rigP();
  c.startProject(id);
  ptys[0].data('old');
  c.stopProject(id);
  c.startProject(id);
  ptys[0].exit({ exitCode: 1 });
  ptys[0].data('zombie');
  ptys[1].data('new');
  flush();
  assert.equal(c.attach(id).scrollback, 'oldnew');
  assert.equal(c.tabs()[0].status, 'running');
});

test('stopProject stops without exit status', () => {
  const { c, ptys, id } = rigP();
  c.startProject(id);
  c.stopProject(id);
  assert.equal(ptys[0].killed, true);
  ptys[0].exit({ exitCode: 0 });
  assert.equal(c.tabs()[0].status, 'stopped');
});

test('shells: max 4, open in the first project folder (else the default), closable; handlers not closable', () => {
  const { c, ptys, dir, id } = rigP({ where: (n) => (n === 'pwsh' ? 'C:\\pwsh.exe' : '') });
  const s = [1, 2, 3, 4].map(() => c.openShell());
  assert.ok(s.every((t) => t.kind === 'shell' && t.cwd === dir));
  assert.equal(new Set(s.map((t) => t.id)).size, 4);
  assert.deepEqual(c.openShell(), { error: 'max shells' });
  assert.equal(ptys[0].file, 'pwsh');
  assert.deepEqual(ptys[0].args, ['-NoLogo']);
  c.closeShell(s[0].id);
  assert.equal(ptys[0].killed, true);
  assert.equal(c.tabs().length, 4);
  assert.ok(c.openShell().id);
  assert.ok(c.closeShell(id).error);
  assert.equal(c.tabs()[0].id, id);
  const w = rig();
  assert.equal(w.c.openShell().cwd, w.dir, 'no project: the default folder');
  assert.equal(w.ptys[0].file, 'powershell.exe');
});

test('input and resize reach the pty; resize is clamped', () => {
  const { c, ptys, id } = rigP();
  c.startProject(id);
  c.input(id, 'hi');
  c.resize(id, 1, 9999);
  c.resize(id, 100, 40);
  assert.deepEqual(ptys[0].writes, ['hi']);
  assert.deepEqual(ptys[0].sizes, [[20, 200], [100, 40]]);
  c.input('nope', 'x');
});

test('killAll kills every pty', () => {
  const { c, ptys, id } = rigP();
  c.startProject(id);
  c.openShell();
  c.killAll();
  assert.ok(ptys.length === 2 && ptys.every((p) => p.killed));
});

test('status frames and tab views never carry the console id', () => {
  const { c, frames, id } = rigP();
  c.startProject(id);
  c.openShell();
  assert.ok(c.consoleIdOf(id));
  assert.equal(JSON.stringify(c.tabs()).includes('consoleId'), false);
  assert.ok(frames.some(([, f]) => f.type === 'status'));
  assert.equal(JSON.stringify(frames).includes(c.consoleIdOf(id)), false);
});

test('a shell that fails to spawn leaves no ghost tab and no ghost status frame', () => {
  const { c, frames } = rig({ spawn: () => { throw new Error('boom'); } });
  assert.match(c.openShell().error, /spawn failed/);
  assert.equal(c.tabs().length, 0);
  assert.equal(frames.some(([, f]) => f.type === 'status' && f.tabs.some((t) => t.kind === 'shell')), false);
});

test('a start that finds no claude after a stop announces the tab state', () => {
  let found = true;
  const { c, frames, id } = rigP({ where: (n) => (n === 'claude' && found ? 'C:\\bin\\claude.exe' : '') });
  c.startProject(id);
  found = false;
  frames.length = 0;
  c.stopProject(id);
  assert.deepEqual(c.startProject(id), { error: 'claude not found' });
  const st = frames.filter(([, f]) => f.type === 'status').pop();
  assert.equal(st[1].tabs[0].status, 'stopped');
});

test('per-tab data isolation: output of one tab never reaches another tab or its scrollback', () => {
  const { c, ptys, frames, flush, id } = rigP();
  c.startProject(id);
  const sh = c.openShell();
  ptys[0].data('handler-only');
  ptys[1].data('shell-only');
  flush();
  const forTab = (t) => frames.filter(([x, f]) => x === t && f.type === 'data').map(([, f]) => f.data).join('');
  assert.equal(forTab(id), 'handler-only');
  assert.equal(forTab(sh.id), 'shell-only');
  assert.equal(c.attach(id).scrollback, 'handler-only');
  assert.equal(c.attach(sh.id).scrollback, 'shell-only');
  c.input(sh.id, 'ls');
  assert.deepEqual(ptys[0].writes, []);
  assert.deepEqual(ptys[1].writes, ['ls']);
});
const whereMap = (m) => (n) => m[n] ?? '';
const CODEX_WIN = 'C:\\npm\\codex\r\nC:\\npm\\codex.cmd\r\nC:\\npm\\codex.ps1\r\n';

test('openTask: starts the resolved CLI directly (no PowerShell -Command), .cmd through cmd.exe, real exit code kept', () => {
  const { c, ptys, frames } = rig({ autostart: false, platform: 'win32', where: whereMap({ codex: CODEX_WIN, claude: 'C:\\bin\\claude.exe\r\n' }) });
  const t = c.openTask({ title: 'Codex login (API)', argv: ['codex', 'login', '--with-api-key'] });
  assert.equal(t.kind, 'shell'); assert.equal(t.title, 'Codex login (API)'); assert.equal(t.status, 'running');
  assert.equal(ptys[0].file, 'cmd.exe');
  assert.deepEqual(ptys[0].args, ['/d', '/c', 'C:\\npm\\codex.cmd', 'login', '--with-api-key'], 'the .cmd shim, never the .ps1');
  const e = c.openTask({ title: 'Claude login', argv: ['claude', 'auth', 'login', '--claudeai'] });
  assert.equal(ptys[1].file, 'C:\\bin\\claude.exe');
  assert.deepEqual(ptys[1].args, ['auth', 'login', '--claudeai']);
  for (const p of ptys) assert.ok(!/powershell|pwsh/i.test(p.file) && !p.args.includes('-Command'));
  assert.deepEqual(c.tabs().map((x) => [x.id, x.title]), [[t.id, 'Codex login (API)'], [e.id, 'Claude login']]);
  assert.equal(c.openShell().title, undefined, 'a plain shell has no title');
  ptys[1].exit({ exitCode: 3 });
  assert.deepEqual(c.tabs().find((x) => x.id === e.id), { id: e.id, kind: 'shell', cwd: t.cwd, status: 'exited', exitCode: 3, title: 'Claude login' });
  assert.ok(frames.some(([id, f]) => id === e.id && f.type === 'exit' && f.code === 3));
  const un = rig({ autostart: false, platform: 'linux', where: whereMap({ codex: '/usr/bin/codex\n' }) });
  un.c.openTask({ title: 'T', argv: ['codex', 'logout'] });
  assert.equal(un.ptys[0].file, '/usr/bin/codex');
  assert.deepEqual(un.ptys[0].args, ['logout']);
});

test('openTask with reuse: a running task tab with the same command is returned, not duplicated; an exited one is replaced', () => {
  const { c, ptys } = rig({ autostart: false, platform: 'linux', where: whereMap({ claude: '/usr/bin/claude\n' }) });
  const spec = { title: 'Claude login', argv: ['claude', 'auth', 'login', '--claudeai'], reuse: true };
  const a = c.openTask(spec);
  const b = c.openTask(spec);
  assert.equal(b.id, a.id); assert.equal(b.reused, true);
  assert.equal(ptys.length, 1, 'no second process');
  assert.equal(c.tabs().filter((x) => x.kind === 'shell').length, 1);
  const other = c.openTask({ ...spec, title: 'Claude login (API)', argv: ['claude', 'auth', 'login', '--console'] });
  assert.notEqual(other.id, a.id, 'a different command gets its own tab');
  const plain = c.openTask({ title: 'x', argv: spec.argv });
  assert.notEqual(plain.id, a.id, 'without reuse a second tab opens');
  c.closeShell(plain.id);
  ptys[0].exit({ exitCode: 1 });
  const again = c.openTask(spec);
  assert.notEqual(again.id, a.id); assert.ok(!again.reused);
  c.closeShell(again.id);
  assert.ok(!c.tabs().some((x) => x.id === again.id), 'a stuck login tab can be closed');
});

test('openTask: CLI not found, bad argv and a full terminal spawn nothing and evict nothing', () => {
  const r = rig({ autostart: false, platform: 'win32', where: whereMap({ claude: 'C:\\bin\\claude.exe\r\n', codex: 'C:\\npm\\codex.ps1\r\n' }) });
  assert.deepEqual(r.c.openTask({ title: 'x', argv: ['codex', 'login'] }), { error: 'cli not found' }, 'a .ps1 alone is not usable');
  assert.deepEqual(r.c.openTask({ title: 'x', argv: ['nope'] }), { error: 'cli not found' });
  for (const bad of [undefined, [], [''], ['claude', 5], 'claude auth login']) assert.deepEqual(r.c.openTask({ title: 'x', argv: bad }), { error: 'no command' });
  assert.equal(r.ptys.length, 0);
  assert.equal(r.c.tabs().length, 0);
  const full = rig({ autostart: false, platform: 'win32', where: whereMap({ claude: 'C:\\bin\\claude.exe\r\n' }) });
  for (let i = 0; i < 4; i++) full.c.openTask({ title: `T${i}`, argv: ['claude', 'auth', 'status'] });
  assert.deepEqual(full.c.openTask({ title: 'C', argv: ['claude', 'auth', 'status'] }), { error: 'max shells' }, 'all running: nothing to evict');
  assert.equal(full.ptys.length, 4);
  full.ptys[0].exit({ exitCode: 0 });
  assert.deepEqual(full.c.openTask({ title: 'nope', argv: ['codex', 'login'] }), { error: 'cli not found' });
  assert.equal(full.c.tabs().filter((x) => x.kind === 'shell').length, 4, 'a missing CLI evicts nothing');
});

test('an exited task tab is evicted by openTask and by openShell; an exited plain shell never is', () => {
  const W = whereMap({ claude: 'C:\\bin\\claude.exe\r\n' });
  const A = ['claude', 'auth', 'login'];
  const full = rig({ autostart: false, platform: 'win32', where: W });
  const a = full.c.openTask({ title: 'A', argv: A });
  full.c.openTask({ title: 'B', argv: A }); full.c.openShell(); full.c.openShell();
  full.ptys[2].exit({ exitCode: 0 });                          // a plain shell that exited: kept
  assert.deepEqual(full.c.openTask({ title: 'C', argv: A }), { error: 'max shells' });
  assert.deepEqual(full.c.openShell(), { error: 'max shells' });
  full.ptys[0].exit({ exitCode: 0 });                          // task A finished
  const before = full.frames.length;
  const c = full.c.openTask({ title: 'C', argv: A });
  const ids = full.c.tabs().filter((x) => x.kind === 'shell').map((x) => x.id);
  assert.equal(ids.length, 4);
  assert.ok(!ids.includes(a.id) && ids.includes(c.id), 'the oldest exited task tab was closed');
  assert.ok(full.frames.length > before, 'the page is told about the new list');
  // + shell: a stale login tab must not block it
  const sh = rig({ autostart: false, platform: 'win32', where: W });
  const t1 = sh.c.openTask({ title: 'A', argv: A });
  sh.c.openShell(); sh.c.openShell(); sh.c.openShell();
  assert.deepEqual(sh.c.openShell(), { error: 'max shells' });
  sh.ptys[0].exit({ exitCode: 1 });
  const s = sh.c.openShell();
  assert.ok(s.id && !s.title);
  assert.ok(!sh.c.tabs().some((x) => x.id === t1.id), 'the stale login tab made room');
  // a failed spawn after an eviction: no ghost tab, the new list is sent
  const mine = []; let failNext = false;
  const bad = rig({ autostart: false, platform: 'win32', where: W, spawn: (f, a, o) => { if (failNext) throw new Error('no pty'); const p = new FakePty(f, a, o); mine.push(p); return p; } });
  bad.c.openTask({ title: 'A', argv: A }); bad.c.openShell(); bad.c.openShell(); bad.c.openShell();
  mine[0].exit({ exitCode: 0 });
  failNext = true;
  const n = bad.frames.length;
  assert.match(bad.c.openShell().error, /spawn failed/);
  assert.equal(bad.c.tabs().filter((x) => x.kind === 'shell').length, 3, 'the evicted tab is gone, no ghost tab for the new one');
  assert.ok(bad.frames.slice(n).some(([, f]) => f.type === 'status'), 'the list change is announced');
});

test('a task tab drops its scrollback on exit: a pasted key echoed by the CLI is not replayed to later attaches', () => {
  const { c, ptys, frames, flush } = rig({ autostart: false, platform: 'win32', where: whereMap({ codex: 'C:\\npm\\codex.exe\r\n' }) });
  const t = c.openTask({ title: 'Codex login (API)', argv: ['codex', 'login', '--with-api-key'] });
  const plain = c.openShell();
  ptys[0].data('Paste key: sk-PLANTED-123'); ptys[1].data('ls output');
  flush();
  assert.match(c.attach(t.id).scrollback, /sk-PLANTED-123/, 'while it runs the page can catch up');
  ptys[0].exit({ exitCode: 0 }); ptys[1].exit({ exitCode: 0 });
  const after = c.attach(t.id).scrollback;
  assert.ok(!after.includes('sk-PLANTED-123'), 'the echoed key is gone');
  assert.match(after, /process exited with code 0/);
  assert.equal(c.attach(plain.id).scrollback, 'ls output', 'a plain shell keeps its scrollback');
  assert.ok(frames.some(([id, f]) => id === t.id && f.type === 'exit' && f.code === 0), 'the exit frame still goes out');
  assert.ok(!frames.some(([, f]) => f.type === 'status' && JSON.stringify(f).includes('PLANTED')));
});
