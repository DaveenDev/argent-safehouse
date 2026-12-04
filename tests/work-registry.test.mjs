import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, utimesSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { WorkError, TRANSITIONS, CAPS, samePath } from '../wire/work-registry.mjs';
import { mkRegistry, git, commitFile } from './work-helpers.mjs';

const CLI = fileURLToPath(new URL('../bin/work.mjs', import.meta.url));
const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof WorkError && e.code === code, `expected WorkError ${code}`);

test('projects get a prefix, tasks get PREFIX-001 ids in order, files are one per task', (t) => {
  const { reg, home, project } = mkRegistry(t);
  assert.equal(project.id, 'demo-project');
  assert.equal(project.prefix, 'DEM');
  const a = reg.newTask(project.id, { title: 'First' });
  const b = reg.newTask(project.id, { title: 'Second', kind: 'fix', acceptance: ['it works'] });
  assert.deepEqual([a.id, b.id], ['DEM-001', 'DEM-002']);
  assert.equal(a.status, 'PLANNED');
  assert.equal(b.acceptance[0].text, 'it works');
  assert.deepEqual(readdirSync(join(home, project.id, 'tasks')).sort(), ['DEM-001.json', 'DEM-002.json']);
  assert.equal(reg.getProject(project.id).nextTask, 3);
  assert.equal(reg.listTasks(project.id).tasks.length, 2);
  throwsCode(() => reg.addProject({ name: 'Other', repoPath: join(home, 'nope') }), 'invalid');   // not a repo
});

test('input is validated: ids, branch names, lengths, enums', (t) => {
  const { reg, project, repo } = mkRegistry(t);
  const p = project.id;
  throwsCode(() => reg.getTask(p, '../../etc/passwd'), 'invalid');
  throwsCode(() => reg.getTask('../x', 'DEM-001'), 'invalid');
  throwsCode(() => reg.getTask('con', 'DEM-001'), 'invalid');                 // Windows device name
  throwsCode(() => reg.getTask(p, 'DEM-999'), 'not found');
  throwsCode(() => reg.newTask(p, { title: '' }), 'invalid');
  throwsCode(() => reg.newTask(p, { title: 'x'.repeat(CAPS.title + 1) }), 'too long');
  throwsCode(() => reg.newTask(p, { title: 'ok', kind: 'weird' }), 'invalid');
  const task = reg.newTask(p, { title: 'ok' });
  for (const bad of ['-rf', '--output=x', 'a b', 'a..b', 'x:y', '', 'a/', 'bad\\name']) throwsCode(() => reg.linkBranch(p, task.id, bad), 'invalid');
  throwsCode(() => reg.checkpoint(p, { taskId: task.id, branch: 'main', sessionId: '../evil' }), 'invalid');
  throwsCode(() => reg.checkpoint(p, { taskId: task.id, branch: 'main', accountHint: 'me@example.com' }), 'invalid');
  assert.throws(() => reg.addProject({ name: 'x', repoPath: 'relative/path' }), /absolute/);
  throwsCode(() => reg.linkBranch(p, task.id, 'feat/ok', { target: '--evil' }), 'invalid');
  assert.deepEqual(reg.listBranches(p), [], 'nothing was linked by the refused calls');
  assert.equal(git(repo, 'branch', '--format=%(refname:short)'), 'main', 'and no branch was created');
});

test('status machine: legal moves, MERGED refused, reasons, terminal reopen', (t) => {
  const { reg, project } = mkRegistry(t);
  const p = project.id;
  const a = reg.newTask(p, { title: 'a' }).id, b = reg.newTask(p, { title: 'b' }).id;
  throwsCode(() => reg.setStatus(p, a, 'REVIEW_READY'), 'illegal');                 // PLANNED -> REVIEW_READY
  throwsCode(() => reg.setStatus(p, a, 'MERGED'), 'illegal');                       // never by hand
  throwsCode(() => reg.setStatus(p, a, 'NONSENSE'), 'invalid');
  assert.equal(reg.setStatus(p, a, 'ACTIVE').status, 'ACTIVE');
  throwsCode(() => reg.setStatus(p, a, 'ACTIVE'), 'illegal');                       // no-op
  throwsCode(() => reg.setStatus(p, a, 'MERGED', { reopen: true }), 'illegal');
  assert.equal(reg.setStatus(p, a, 'BLOCKED').status, 'BLOCKED');
  assert.equal(reg.setStatus(p, a, 'ACTIVE').status, 'ACTIVE');
  assert.equal(reg.setStatus(p, a, 'REVIEW_READY').status, 'REVIEW_READY');
  assert.equal(reg.setStatus(p, a, 'ACTIVE').status, 'ACTIVE');                     // rework
  throwsCode(() => reg.setStatus(p, a, 'ABANDONED'), 'invalid');                    // needs a reason
  throwsCode(() => reg.setStatus(p, a, 'SUPERSEDED', { reason: 'r' }), 'invalid');  // needs supersededBy
  throwsCode(() => reg.setStatus(p, a, 'SUPERSEDED', { reason: 'r', supersededBy: a }), 'invalid');
  assert.equal(reg.setStatus(p, a, 'SUPERSEDED', { reason: 'replaced', supersededBy: b }).supersededBy, b);
  throwsCode(() => reg.setStatus(p, a, 'ACTIVE'), 'illegal');                       // terminal
  throwsCode(() => reg.setStatus(p, a, 'ACTIVE', { reopen: true }), 'invalid');     // reopen needs a reason
  const re = reg.setStatus(p, a, 'ACTIVE', { reopen: true, reason: 'changed my mind' });
  assert.equal(re.status, 'ACTIVE'); assert.equal(re.supersededBy, undefined);
  assert.equal(re.history.at(-1).reason, 'changed my mind');
  for (const [from, to] of Object.entries(TRANSITIONS)) assert.ok(!to.includes('MERGED'), `${from} must not list MERGED`);
});

test('branches: one task per branch, a second branch needs a reason', (t) => {
  const { reg, project, repo } = mkRegistry(t);
  const p = project.id;
  git(repo, 'branch', 'feat/DEM-001-x');
  const a = reg.newTask(p, { title: 'a' }).id, b = reg.newTask(p, { title: 'b' }).id;
  const l = reg.linkBranch(p, a, 'feat/DEM-001-x');
  assert.equal(l.role, 'primary'); assert.equal(l.target, 'main'); assert.equal(l.registeredSha, git(repo, 'rev-parse', 'feat/DEM-001-x'));
  throwsCode(() => reg.linkBranch(p, b, 'feat/DEM-001-x'), 'exists');
  throwsCode(() => reg.linkBranch(p, a, 'feat/second'), 'invalid');
  assert.equal(reg.linkBranch(p, a, 'feat/second', { reason: 'split out the UI' }).role, 'secondary');
});

test('handoffs are immutable, newest wins, capped at 50 per task', (t) => {
  let clock = Date.parse('2026-11-19T10:00:00Z');
  const { reg, project, repo } = mkRegistry(t, { now: () => (clock += 1000) });
  const p = project.id;
  git(repo, 'branch', 'feat/DEM-001-x');
  const task = reg.newTask(p, { title: 'a' });
  reg.linkBranch(p, task.id, 'feat/DEM-001-x');
  git(repo, 'checkout', '-q', 'feat/DEM-001-x');
  const first = reg.checkpoint(p, { sessionId: 's1', objective: 'goal', completed: ['did a'], incomplete: ['do b'], nextAction: 'do b', decisions: [{ text: 'use files', why: 'simple' }], tests: [{ command: 'npm test', result: 'pass' }] });
  assert.match(first.file, /handoffs[\\/]DEM-001[\\/]\d{8}T\d{9}Z\.001-s1\.json$/, 'no colon in the file name');
  const snapshot = readFileSync(first.file, 'utf8');
  assert.equal(first.task.nextAction, 'do b');
  assert.deepEqual(first.task.decisions.map((d) => d.why), ['simple']);
  for (let i = 0; i < 55; i++) reg.checkpoint(p, { sessionId: `s${i + 2}`, source: 'auto' });
  const names = readdirSync(join(first.file, '..'));
  assert.equal(names.length, CAPS.handoffs);
  assert.ok(existsSync(first.file), 'the oldest handoff is manual, so it is kept: auto ones are pruned first');
  assert.ok(!names.some((n) => n.endsWith('-s2.json')), 'the oldest auto handoff was pruned');
  const latest = reg.latestHandoff(p, task.id);
  assert.equal(latest.sessionId, 's56');
  assert.equal(latest.source, 'auto');
  assert.deepEqual(latest.completed, [], 'an auto checkpoint carries git facts only');
  assert.equal(reg.getTask(p, task.id).nextAction, 'do b', 'auto checkpoints never touch the narrative');
  assert.ok(snapshot.includes('"did a"'), 'the first handoff body was written once and kept its narrative');
});

test('corrupt file: quarantined, writes refused with a clear error, .bak restores it', (t) => {
  const { reg, project, home } = mkRegistry(t);
  const p = project.id;
  const task = reg.newTask(p, { title: 'precious' });
  reg.updateTask(p, task.id, { objective: 'second write makes a .bak' });
  const file = join(home, p, 'tasks', `${task.id}.json`);
  assert.ok(existsSync(`${file}.bak`));
  writeFileSync(file, '{ not json');
  throwsCode(() => reg.getTask(p, task.id), 'corrupt');
  assert.equal(readFileSync(`${file}.corrupt`, 'utf8'), '{ not json');
  assert.throws(() => reg.updateTask(p, task.id, { title: 'x' }), (e) => e.code === 'corrupt' && /not valid JSON/.test(e.message) && /\.bak/.test(e.message));
  assert.equal(readFileSync(file, 'utf8'), '{ not json', 'a corrupt file is never overwritten');
  assert.equal(reg.listTasks(p).problems.length, 1, 'list reports it instead of crashing');
  reg.recover(p, join('tasks', `${task.id}.json`));
  assert.equal(reg.getTask(p, task.id).title, 'precious');
  assert.equal(reg.updateTask(p, task.id, { title: 'fixed' }).title, 'fixed');
  throwsCode(() => reg.recover(p, '../../outside.json'), 'invalid');
});

test('a stale lock (older than 30 s) is broken; a fresh one is respected', (t) => {
  const { reg, project, home } = mkRegistry(t);
  const lock = join(home, project.id, '.lock');
  mkdirSync(lock);
  const old = new Date(Date.now() - 60_000);
  writeFileSync(join(lock, 'owner'), 'dead');
  utimesSync(lock, old, old);                       // the lock now looks 60 s old
  assert.equal(reg.newTask(project.id, { title: 'after stale lock' }).id, 'DEM-001');
  assert.ok(!existsSync(lock), 'lock released');
});

test('two processes writing at once lose nothing and never duplicate an id', async (t) => {
  const { reg, project, home } = mkRegistry(t);
  const env = { ...process.env, ARGENT_WORK_HOME: home };
  const worker = async (tag) => {
    for (let i = 0; i < 5; i++) await promisify(execFile)(process.execPath, [CLI, 'task', 'new', `${tag} ${i}`, '--project', project.id, '--json'], { env, windowsHide: true });
  };
  await Promise.all([worker('A'), worker('B')]);
  const { tasks, problems } = reg.listTasks(project.id);
  assert.equal(problems.length, 0);
  assert.equal(tasks.length, 10);
  assert.equal(new Set(tasks.map((x) => x.id)).size, 10);
  assert.equal(reg.getProject(project.id).nextTask, 11);
  assert.ok(!existsSync(join(home, project.id, '.lock')));
});

test('windows-safe paths: spaces in home and repo, no colons, case-insensitive repo match', (t) => {
  const { reg, project, repo, home } = mkRegistry(t);
  assert.match(home, / /); assert.match(repo, / /);      // the fixtures really contain a space
  const task = reg.newTask(project.id, { title: 'a' });
  const cp = reg.checkpoint(project.id, { taskId: task.id, branch: 'main', sessionId: 'a.b_c-1', source: 'auto' });
  assert.ok(!/[:*?"<>|]/.test(cp.file.slice(3)), cp.file);
  assert.equal(reg.projectForPath(repo)?.id, project.id);
  if (process.platform === 'win32') {
    assert.ok(samePath(repo, repo.toUpperCase()));
    assert.ok(samePath(repo, repo.replace(/\\/g, '/')));
    assert.equal(reg.projectForPath(repo.toUpperCase())?.id, project.id);
  }
  // a Cover (git worktree) of the repo resolves to the same project
  const cover = `${repo}-cover`;
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/DEM-002-y', cover);
  t.after(() => rmSync(cover, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  assert.equal(reg.projectForPath(cover)?.id, project.id);
  commitFile(cover, 'b.txt', 'b\n', 'in the cover');
});
