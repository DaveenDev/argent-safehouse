import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, parseArgs } from '../bin/work.mjs';
import { mkRegistry, git, commitFile } from './work-helpers.mjs';

test('parseArgs: flags, repeated lists, booleans, inline values', () => {
  const { pos, flags } = parseArgs(['task', 'new', 'a title', '--completed', 'x', '--completed=y', '--next-action', 'go', '--json', '--reopen']);
  assert.deepEqual(pos, ['task', 'new', 'a title']);
  assert.deepEqual(flags.completed, ['x', 'y']);
  assert.equal(flags.nextAction, 'go'); assert.equal(flags.json, true); assert.equal(flags.reopen, true);
  assert.throws(() => parseArgs(['--project']), /needs a value/);
});

test('CLI: project, task, branch, checkpoint (flags and stdin), resume, verify, all with the Wire down', (t) => {
  const { reg, repo } = mkRegistry(t);
  const ctx = { registry: reg, cwd: repo, env: {} };
  const go = (...argv) => run(argv, ctx);
  assert.match(go('project', 'list').out, /demo-project\s+DEM/);
  assert.equal(JSON.parse(go('project', 'list', '--json').out)[0].id, 'demo-project');

  let r = go('task', 'new', 'Build the thing', '--kind', 'feat', '--objective', 'ship it', '--accept', 'tests pass', '--active');
  assert.equal(r.code, 0); assert.match(r.out, /created DEM-001/);
  assert.match(go('task', 'list').out, /DEM-001\s+ACTIVE\s+feat\s+Build the thing/);
  assert.match(go('task', 'show', 'DEM-001').out, /acceptance:\n\s+- tests pass/);
  assert.match(go('task', 'update', 'DEM-001', '--next-action', 'start').out, /updated/);

  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-build');
  assert.match(go('branch', 'adopt', '--task', 'DEM-001').out, /adopted feat\/DEM-001-build as DEM-001/);
  assert.match(go('branch', 'list').out, /feat\/DEM-001-build\s+DEM-001\s+primary/);

  r = go('checkpoint', '--session', 'sess1', '--completed', 'scaffold', '--incomplete', 'tests', '--decision', 'files|simple', '--test', 'npm test|pass', '--next-action', 'write tests');
  assert.match(r.out, /checkpoint saved: .*sess1\.json/);
  r = run(['checkpoint', '--stdin', '--session', 'sess2'], { ...ctx, readStdin: () => JSON.stringify({ completed: ['via stdin'], nextAction: 'ship', blockers: ['none'] }) });
  assert.equal(r.code, 0, r.err);
  const out = go('resume').out;
  assert.match(out, /RECONCILIATION/); assert.match(out, /handoff and Git agree/);
  assert.match(out, /last verified next action: ship/);
  assert.equal(JSON.parse(go('resume', '--json').out).nextAction.verified, true);
  assert.equal(run(['checkpoint', '--stdin'], { ...ctx, readStdin: () => '{nope' }).code, 1);

  assert.match(go('task', 'status', 'DEM-001', 'review_ready').out, /REVIEW_READY/);
  r = go('task', 'status', 'DEM-001', 'MERGED');
  assert.equal(r.code, 1); assert.match(r.err, /illegal: MERGED is set only by/);
  commitFile(repo, 'w.txt', 'w\n', 'work');
  assert.match(go('verify', 'DEM-001').out, /unmerged/);
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', 'feat/DEM-001-build');
  assert.match(go('verify', 'DEM-001').out, /DEM-001: merged \(task is now MERGED\)/);
  assert.match(go('task', 'list', '--all').out, /MERGED/);
  assert.equal(go('task', 'list').out.includes('MERGED'), false);
  assert.equal(JSON.parse(go('task', 'show', 'DEM-001', '--json').out).task.status, 'MERGED');
});

test('CLI: errors are plain text with a non-zero exit, never a stack trace', (t) => {
  const { reg, repo } = mkRegistry(t);
  const go = (...argv) => run(argv, { registry: reg, cwd: repo, env: {} });
  assert.equal(go().code, 2);
  assert.equal(go('bogus').code, 2);
  let r = go('task', 'show', 'DEM-404');
  assert.equal(r.code, 1); assert.match(r.err, /not found/);
  r = go('task', 'show', 'nope');
  assert.match(r.err, /invalid: not a task id/);
  r = run(['task', 'list'], { registry: reg, cwd: process.env.TEMP ?? '/', env: {} });
  assert.match(r.err, /no registered project owns this folder/);
  r = go('checkpoint');
  assert.match(r.err, /unregistered: branch main has no task/);
  r = go('project', 'add', 'x', '--path', 'relative');
  assert.match(r.err, /absolute/);
});
