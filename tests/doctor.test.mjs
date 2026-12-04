import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runChecks, format, ready, hooksInstalled } from '../bin/doctor.mjs';
import { run } from '../bin/argent.mjs';
import { ptyReason } from '../wire/console-core.mjs';

const DOCTOR = fileURLToPath(new URL('../bin/doctor.mjs', import.meta.url));
const OUR_HOOK = { type: 'command', command: 'node "C:/Users/user/argent-safehouse/hooks/relay.mjs"', async: true };

/** A throwaway app folder and home. setup: true gives a token, our hooks and the link. */
function rig(t, { setup = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'argent-doctor-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app'), home = join(root, 'home');
  mkdirSync(app); mkdirSync(join(home, '.claude'), { recursive: true });
  if (setup) {
    writeFileSync(join(app, '.argent-token'), 'tok\n');
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [OUR_HOOK] }] } }));
    symlinkSync(app, join(home, 'argent-safehouse'), process.platform === 'win32' ? 'junction' : 'dir');
  }
  return { app, home };
}

const good = { nodeVersion: '22.4.0', platform: 'linux', whereImpl: () => '/usr/bin/claude\n', importPty: async () => ({ spawn() {} }), probeImpl: async () => true };
const byId = (rs) => Object.fromEntries(rs.map((x) => [x.id, x]));

test('a set-up machine is ready: every required check is ok, the Wire is info only', async (t) => {
  const { app, home } = rig(t, { setup: true });
  const rs = await runChecks({ ...good, env: {}, app, home });
  assert.deepEqual(rs.map((x) => x.id), ['node', 'claude', 'git', 'bash', 'curl', 'token', 'hooks', 'link', 'pty', 'wire']);
  assert.ok(ready(rs), format(rs));
  assert.equal(byId(rs).wire.level, 'info');
  assert.match(format(rs), /Ready\.$/);
});

test('a fresh machine: no token, no hooks, no link are failures with the installer as the fix', async (t) => {
  const { app, home } = rig(t);
  const rs = byId(await runChecks({ ...good, env: {}, app, home, probeImpl: async () => false }));
  for (const id of ['token', 'hooks', 'link']) { assert.equal(rs[id].level, 'fail', id); assert.match(rs[id].fix, /npm run install-hooks/); }
  assert.match(rs.wire.text, /not running/);
  const report = format(Object.values(rs));
  assert.match(report, /Not ready: 3 things to fix/);
  assert.ok(!ready(Object.values(rs)));
});

test('old Node and a missing Claude Code fail; ARGENT_TOKEN counts as a token', async (t) => {
  const { app, home } = rig(t);
  const rs = byId(await runChecks({ ...good, env: { ARGENT_TOKEN: 'x' }, app, home, nodeVersion: '18.19.0', whereImpl: () => '' }));
  assert.equal(rs.node.level, 'fail');
  assert.match(rs.node.text, /18\.19\.0 is too old/);
  assert.equal(rs.claude.level, 'fail');
  assert.equal(rs.token.level, 'ok');
});

test('Windows: claude.exe or claude.cmd is found the same way the console starts it; a .ps1 shim alone is not', async (t) => {
  const { app, home } = rig(t, { setup: true });
  const win = { ...good, platform: 'win32', env: {}, app, home };
  assert.equal(byId(await runChecks({ ...win, whereImpl: () => 'C:\\a\\claude\r\nC:\\a\\claude.cmd\r\n' })).claude.level, 'ok');
  assert.equal(byId(await runChecks({ ...win, whereImpl: () => 'C:\\b\\claude.exe\r\n' })).claude.text, 'Claude Code found (C:\\b\\claude.exe)');
  assert.equal(byId(await runChecks({ ...win, whereImpl: () => 'C:\\a\\claude.ps1\r\n' })).claude.level, 'fail');
});

test('git, bash and curl: each present is ok, each missing fails with a fix; the lookup is only asked for fixed names', async (t) => {
  const { app, home } = rig(t, { setup: true });
  const base = { ...good, env: {}, app, home };
  const asked = [];
  const only = (have) => (n) => { asked.push(n); return have.includes(n) ? `/usr/bin/${n}\n` : ''; };
  const all = byId(await runChecks({ ...base, whereImpl: only(['claude', 'git', 'bash', 'curl']) }));
  for (const id of ['git', 'bash', 'curl']) { assert.equal(all[id].level, 'ok', id); assert.equal(all[id].text, `${id} found (/usr/bin/${id})`); }
  assert.deepEqual([...new Set(asked)].sort(), ['bash', 'claude', 'curl', 'git']);
  for (const [miss, fix, why] of [['git', /git-scm\.com/, /Covers/], ['bash', /package manager/, /cover\.sh/], ['curl', /package manager/, /relay\.sh/]]) {
    const have = ['claude', 'git', 'bash', 'curl'].filter((n) => n !== miss);
    const rs = await runChecks({ ...base, whereImpl: only(have) });
    const x = byId(rs)[miss];
    assert.equal(x.level, 'fail', miss);
    assert.match(x.text, new RegExp(`^${miss} was not found on PATH`));
    assert.match(x.text, why);
    assert.match(x.fix, fix);
    assert.ok(!ready(rs), miss);
    assert.match(format(rs), /Not ready: 1 thing to fix/);
  }
});

test('Windows: git is checked, bash and curl are skipped (hooks run through Node there)', async (t) => {
  const { app, home } = rig(t, { setup: true });
  const win = { ...good, platform: 'win32', env: {}, app, home };
  const asked = [];
  const rs = await runChecks({ ...win, whereImpl: (n) => { asked.push(n); return n === 'git' ? 'C:\\Git\\cmd\\git.exe\r\n' : n === 'claude' ? 'C:\\b\\claude.exe\r\n' : ''; } });
  assert.deepEqual(rs.map((x) => x.id), ['node', 'claude', 'git', 'token', 'hooks', 'link', 'pty', 'wire']);
  assert.equal(byId(rs).git.text, 'git found (C:\\Git\\cmd\\git.exe)');
  assert.ok(!asked.includes('bash') && !asked.includes('curl'), asked.join());
  const none = byId(await runChecks({ ...win, whereImpl: (n) => (n === 'claude' ? 'C:\\b\\claude.exe\r\n' : '') }));
  assert.equal(none.git.level, 'fail');
  assert.match(none.git.fix, /git-scm\.com/);
});

test('node-pty missing is a warning, not a failure, with a fix that names the folder', async (t) => {
  const { app, home } = rig(t, { setup: true });
  const missing = Object.assign(new Error("Cannot find package 'node-pty' imported from x"), { code: 'ERR_MODULE_NOT_FOUND' });
  const rs = await runChecks({ ...good, env: {}, app, home, importPty: async () => { throw missing; } });
  const pty = byId(rs).pty;
  assert.equal(pty.level, 'warn');
  assert.ok(pty.fix.includes(`npm install node-pty" in ${app}`), pty.fix);
  assert.ok(ready(rs), 'a missing optional terminal does not block');
});

test('hooksInstalled: missing file, bad JSON, someone else\'s hooks only, and ours', (t) => {
  const { home } = rig(t);
  assert.deepEqual(hooksInstalled(home), { ok: false, why: 'missing' });
  const f = join(home, '.claude', 'settings.json');
  writeFileSync(f, '{ nope');
  assert.equal(hooksInstalled(home).why, 'bad json');
  writeFileSync(f, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node other.mjs' }] }] } }));
  assert.equal(hooksInstalled(home).why, 'not installed');
  writeFileSync(f, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }, OUR_HOOK] }] } }));
  assert.deepEqual(hooksInstalled(home), { ok: true });
});

test('a link that points somewhere else is a failure that is not auto-fixed', async (t) => {
  const { app, home } = rig(t);
  const other = join(home, 'elsewhere'); mkdirSync(other);
  symlinkSync(other, join(home, 'argent-safehouse'), process.platform === 'win32' ? 'junction' : 'dir');
  const link = byId(await runChecks({ ...good, env: {}, app, home })).link;
  assert.equal(link.level, 'fail');
  assert.match(link.text, /another folder/);
  assert.match(link.fix, /move that folder or link away/);
});

test('ptyReason: not installed, built for another Node, anything else', () => {
  const at = { appDir: 'C:\\Argent\\', nodeVersion: 'v22.4.0' };
  assert.equal(ptyReason(Object.assign(new Error('x'), { code: 'ERR_MODULE_NOT_FOUND' }), at),
    'node-pty is not installed. Run "npm install node-pty" in C:\\Argent, then restart the Wire.');
  assert.match(ptyReason(new Error('The module pty.node was compiled against a different Node.js version using NODE_MODULE_VERSION 115'), at),
    /built for another Node version \(this is v22\.4\.0\)\. Run "npm rebuild node-pty" in C:\\Argent/);
  assert.match(ptyReason(new Error('boom\nstack'), {}), /^node-pty did not load \(boom\)\. Run "npm install node-pty", then restart the Wire\.$/);
});

// ── argent: first run ────────────────────────────────────────────────────
const harness = () => {
  const o = { out: [], err: [], asked: 0, installed: 0 };
  return { o, deps: { out: (s) => o.out.push(s), err: (s) => o.err.push(s) } };
};
const freshChecks = async () => [
  { id: 'node', level: 'ok', text: 'Node' }, { id: 'claude', level: 'ok', text: 'Claude' },
  { id: 'token', level: 'fail', text: 'No hook token yet', fix: 'run the installer' },
];

test('first run, not a terminal: the setup check is shown and the installer is never run', async (t) => {
  const { app } = rig(t);
  const { o, deps } = harness();
  const code = await run([app], { ...deps, env: {}, tokenFile: join(app, 'none'), interactive: false, doctorImpl: freshChecks,
    askImpl: async () => { o.asked++; return true; }, installImpl: async () => { o.installed++; return true; } });
  assert.equal(code, 1);
  assert.equal(o.asked + o.installed, 0);
  assert.match(o.err.join('\n'), /No hook token found: Argent is not set up/);
  assert.match(o.out.join('\n'), /✗ No hook token yet/);
  assert.match(o.err.join('\n'), /npm run install-hooks/);
});

test('first run in a terminal: no is the default and changes nothing', async (t) => {
  const { app } = rig(t);
  const { o, deps } = harness();
  const code = await run([app], { ...deps, env: {}, tokenFile: join(app, 'none'), interactive: true, doctorImpl: freshChecks,
    askImpl: async (q) => { o.asked++; assert.match(q, /\[y\/N\]/); return false; }, installImpl: async () => { o.installed++; return true; } });
  assert.equal(code, 1);
  assert.equal(o.asked, 1);
  assert.equal(o.installed, 0);
  assert.match(o.out.join('\n'), /--dry-run/, 'the preview command is offered before the question');
  assert.match(o.err.join('\n'), /Nothing was changed/);
});

test('first run in a terminal: yes runs the installer, then carries on with the new token', async (t) => {
  const { app } = rig(t);
  const tokenFile = join(app, '.argent-token');
  const { o, deps } = harness();
  let connected = null;
  const fetchImpl = async (url, init) => { connected = init.headers['X-Argent-Token']; return { status: 200, ok: true, json: async () => ({ ok: true, started: true, tab: { id: 'handler-1' } }) }; };
  const code = await run([app], { ...deps, env: {}, tokenFile, interactive: true, doctorImpl: freshChecks, askImpl: async () => true,
    installImpl: async () => { o.installed++; writeFileSync(tokenFile, 'new-token\n'); return true; },
    probeImpl: async () => true, fetchImpl, openImpl: async () => true });
  assert.equal(code, 0, o.err.join('\n'));
  assert.equal(o.installed, 1);
  assert.equal(connected, 'new-token');
  assert.match(o.out.join('\n'), /Set up\. Restart any Claude Code session/);
});

test('first run: a failed installer, or Claude Code missing, stops with exit 1', async (t) => {
  const { app } = rig(t);
  const a = harness();
  assert.equal(await run([app], { ...a.deps, env: {}, tokenFile: join(app, 'none'), interactive: true, doctorImpl: freshChecks, askImpl: async () => true, installImpl: async () => false }), 1);
  assert.match(a.o.err.join('\n'), /did not finish/);
  const b = harness();
  const noClaude = async () => [{ id: 'claude', level: 'fail', text: 'Claude Code was not found on PATH', fix: 'install it' }];
  assert.equal(await run([app], { ...b.deps, env: {}, tokenFile: join(app, 'none'), interactive: true, doctorImpl: noClaude,
    askImpl: async () => { throw new Error('must not ask'); } }), 1);
  assert.match(b.o.err.join('\n'), /Fix the items marked ✗ above first/);
});

test('a token but no hooks: argent still connects and says why sessions will not show', async (t) => {
  const { app, home } = rig(t);
  const { o, deps } = harness();
  const fetchImpl = async () => ({ status: 200, ok: true, json: async () => ({ ok: true, started: false, tab: { id: 'handler-2' } }) });
  assert.equal(await run([app], { ...deps, env: { ARGENT_TOKEN: 't' }, home, probeImpl: async () => true, fetchImpl, openImpl: async () => true }), 0);
  assert.match(o.out.join('\n'), /hooks are not in ~\/\.claude\/settings\.json/);
});

test('argent doctor and bin/doctor.mjs report without connecting anything', async (t) => {
  const { o, deps } = harness();
  const code = await run(['doctor'], { ...deps, doctorImpl: freshChecks, fetchImpl: async () => { throw new Error('must not connect'); } });
  assert.equal(code, 1);
  assert.match(o.out.join('\n'), /setup check[\s\S]*Not ready: 1 thing to fix/);
  const real = spawnSync(process.execPath, [DOCTOR], { encoding: 'utf8', env: { ...process.env, ARGENT_PORT: '1' } });
  assert.ok(real.status === 0 || real.status === 1, real.stderr);
  assert.match(real.stdout, /Argent Safehouse setup check[\s\S]*(Ready\.|Not ready)/);
});
