// The Work hook's time budget and git-spawn count. A stand-in "git" (a copy of node.exe named git, with a preload that
// only acts inside that copy) logs every call and can hang, so the tests see what the hook really spawns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkRegistry, tmpDir, git } from './work-helpers.mjs';
import { createGitFacts } from '../wire/git-facts.mjs';
import { createWorkRegistry } from '../wire/work-registry.mjs';
import { run } from '../hooks/work.mjs';

const HOOK = fileURLToPath(new URL('../hooks/work.mjs', import.meta.url));
const ev = (name, cwd) => JSON.stringify({ hook_event_name: name, session_id: 'sess-b', cwd });

/** { env, log }: PATH starts with a fake git. mode 'log' exits 1 at once; 'hang' blocks for 10 s. */
function fakeGit(t, mode) {
  const dir = tmpDir(t, 'argent fake git ');
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  copyFileSync(process.execPath, join(bin, process.platform === 'win32' ? 'git.exe' : 'git'));
  const log = join(dir, 'calls.log');
  const pre = join(dir, 'pre.cjs');
  writeFileSync(pre, [
    "const path = require('node:path'), fs = require('node:fs');",
    "if (/^git(\\.exe)?$/i.test(path.basename(process.execPath))) {",
    "  fs.appendFileSync(process.env.FAKE_GIT_LOG, [path.basename(process.argv[1]), ...process.argv.slice(2)].join(' ') + '\\n');   // node reads the first argument as a script path",
    "  const mode = process.env.FAKE_GIT_MODE;",
    "  if (mode === 'hang') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10000);",
    // tree: like Git for Windows' launcher: a child process that hangs and holds the pipes; killing the launcher does not free them
    "  if (mode === 'tree') require('node:child_process').spawnSync(process.execPath, ['-e', '0'], { stdio: 'inherit', env: { ...process.env, FAKE_GIT_MODE: 'hang' } });",
    // real: pass the call on to the real git
    "  if (mode === 'real') { const r = require('node:child_process').spawnSync(process.env.FAKE_GIT_REAL, [require('node:path').basename(process.argv[1]), ...process.argv.slice(2)], { stdio: 'inherit' }); process.exit(r.status ?? 1); }",
    "  process.exit(1);",
    "}",
  ].join('\n'));
  const real = mode === 'real' ? spawnSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0].trim() : '';
  const env = { ...process.env, FAKE_GIT_REAL: real, FAKE_GIT_LOG: log, FAKE_GIT_MODE: mode, NODE_OPTIONS: `--require "${pre.replace(/\\/g, '/')}"` };
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  env[key] = `${bin}${delimiter}${env[key] ?? ''}`;
  // one untimed warm-up run: a fresh 80 MB exe is virus-scanned on first start, which would eat the budget being measured
  spawnSync(join(bin, process.platform === 'win32' ? 'git.exe' : 'git'), ['warm'], { env: { ...env, FAKE_GIT_LOG: join(dir, 'warm.log'), FAKE_GIT_MODE: 'log' }, timeout: 30000 });
  return { env, log, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0) };
}

/** Best of 3 for an empty Node process: how slow process start-up is right now (the suite runs under load). */
const baselineMs = () => Math.min(...[1, 2, 3].map(() => { const t0 = Date.now(); spawnSync(process.execPath, ['-e', '0']); return Date.now() - t0; }));
// a hung git must still be cut well before its own 10 s hang: 1.5 s plus 3 empty-Node start-ups (hook process, worker, fake git)
const limitMs = () => 1500 + 3 * baselineMs();

const go = (input, env) => { const t0 = Date.now(); const r = spawnSync(process.execPath, [HOOK], { input, env, encoding: 'utf8', timeout: 30000 }); return { r, ms: Date.now() - t0 }; };

test('budget: no registered project means zero git spawns, on every event', (t) => {
  const m = mkRegistry(t);
  const empty = tmpDir(t, 'argent work empty home ');
  const f = fakeGit(t, 'log');
  const env = { ...f.env, ARGENT_WORK_HOME: empty };
  for (const name of ['SessionStart', 'UserPromptSubmit', 'Stop', 'PreCompact', 'SessionEnd', 'StopFailure']) {
    const { r } = go(ev(name, m.repo), env);
    assert.equal(r.status, 0, name);
    assert.equal(r.stdout, '', name);
  }
  assert.equal(f.calls(), 0, 'git was spawned although nothing is registered');
});

test('budget: UserPromptSubmit on a registered repo spawns git exactly twice (root lookup + one branch/HEAD read) and still notices a branch change', (t) => {
  const m = mkRegistry(t);
  const f = fakeGit(t, 'real');
  const env = { ...f.env, ARGENT_WORK_HOME: m.home };
  // In-process with the fake git on this process's PATH: the count is exact and no wall-clock budget can cut it
  // (a spawned hook plus the doubled fake is too slow for 800 ms on a loaded machine).
  const saved = {};
  for (const k of Object.keys(f.env)) { saved[k] = process.env[k]; process.env[k] = f.env[k]; }
  try { assert.equal(run(ev('UserPromptSubmit', m.repo), { registry: m.reg }).stdout, '', 'first sight is silent'); }
  finally { for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
  assert.equal(f.calls(), 2, 'one root lookup plus one branch/HEAD read');
  // and the real hook process still exits 0 with the fake in place (the budget may cut it on a loaded machine, so only the exit is checked)
  assert.equal(go(ev('UserPromptSubmit', m.repo), env).r.status, 0);
  git(m.repo, 'checkout', '-q', '-b', 'other/branch');
  // the change itself is checked in-process (no wall-clock budget): a loaded machine can cut a spawned hook at 800 ms
  const out = run(ev('UserPromptSubmit', m.repo), { registry: m.reg });
  assert.match(JSON.parse(out.stdout).hookSpecificOutput.additionalContext, /branch or HEAD changed.*now other\/branch@/);
});

test('budget: a git launcher whose child hangs and holds the pipes cannot hold the prompt past its deadline', (t) => {
  const m = mkRegistry(t);
  const f = fakeGit(t, 'tree');
  const { r, ms } = go(ev('UserPromptSubmit', m.repo), { ...f.env, ARGENT_WORK_HOME: m.home });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.ok(ms < limitMs(), `took ${ms} ms with a launcher whose child hangs (limit ${limitMs()})`);
});

test('budget: an unborn repo (no commit yet) gives no false branch-changed note', (t) => {
  const repo = tmpDir(t, 'argent work unborn ');
  git(repo, 'init', '-q');
  git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  const home = tmpDir(t, 'argent work home ');
  const g = createGitFacts({ ttlMs: 0, timeoutMs: 30000 });
  const reg = createWorkRegistry({ home, git: g });
  reg.addProject({ name: 'Unborn', repoPath: repo });
  assert.deepEqual(g.branchAndHead(repo), { head: null, branch: 'main' });
  assert.deepEqual(g.snapshot(repo).branch, 'main');
  mkdirSync(join(home, '.sessions'), { recursive: true });
  writeFileSync(join(home, '.sessions', 'sess-b.json'), JSON.stringify({ seen: { branch: 'main', head: null } }));   // what SessionStart stores (from the status snapshot)
  const r = run(ev('UserPromptSubmit', repo), { registry: reg });
  assert.equal(r.stdout, '');
});

test('budget: a hanging git cannot hold UserPromptSubmit past its deadline; exit 0, no output', (t) => {
  const m = mkRegistry(t);
  const f = fakeGit(t, 'hang');
  const { r, ms } = go(ev('UserPromptSubmit', m.repo), { ...f.env, ARGENT_WORK_HOME: m.home });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.ok(ms < limitMs(), `took ${ms} ms with a hanging git (budget is 800 ms plus Node start-up; limit ${limitMs()})`);
});

test('git-facts: a deadline in the past spawns no git; branchAndHead reads branch and HEAD in one call', (t) => {
  const m = mkRegistry(t);
  const late = createGitFacts({ ttlMs: 0, deadlineAt: Date.now() - 1 });
  assert.throws(() => late.branchAndHead(m.repo), { code: 'ETIMEDOUT' });
  const g = createGitFacts({ ttlMs: 0 });
  const bh = g.branchAndHead(m.repo);
  assert.equal(bh.branch, 'main');
  assert.equal(bh.head, g.snapshot(m.repo).head);
  const rr = g.repoRoot(m.repo);
  assert.ok(rr.top && rr.main);
});
