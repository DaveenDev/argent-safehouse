// Work Registry audit rules A1..A10 (wire/work-audit.mjs) with temp registries and temp Git repos, plus the CLI command.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { auditProject, formatAudit, RULES } from '../wire/work-audit.mjs';
import { run } from '../bin/work.mjs';
import { git, commitFile, mkRegistry } from './work-helpers.mjs';

const ids = (r, rule) => r.findings.filter((f) => f.id === rule);

/** A branch with one commit of its own, back on main afterwards. */
function branchWithWork(repo, name, file = `${name.replace(/\W/g, '-')}.txt`) {
  git(repo, 'checkout', '-q', '-b', name);
  commitFile(repo, file, `${name}\n`, `work on ${name}`);
  git(repo, 'checkout', '-q', 'main');
}
const activeTask = (reg, pid, title = 'A task') => reg.newTask(pid, { title, status: 'ACTIVE' });

test('a clean project has no findings, and every rule has an id and a title', (t) => {
  const { reg, project } = mkRegistry(t);
  const r = auditProject(reg, project.id);
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.summary, { error: 0, warn: 0, info: 0, total: 0 });
  assert.deepEqual(Object.keys(RULES), ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10']);
});

test('A1: a branch with no task is reported with an adopt command', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  branchWithWork(repo, 'feat/loose-end');
  const f = ids(auditProject(reg, project.id), 'A1');
  assert.equal(f.length, 1);
  assert.equal(f[0].branch, 'feat/loose-end');
  assert.equal(f[0].severity, 'warn');
  assert.match(f[0].suggest, /branch adopt feat\/loose-end/);
});

test('A2: an open task whose branch is gone from Git; a finished task is left alone', (t) => {
  const { reg, project } = mkRegistry(t);
  const task = activeTask(reg, project.id);
  reg.linkBranch(project.id, task.id, 'feat/dem-001-gone');
  const f = ids(auditProject(reg, project.id), 'A2');
  assert.equal(f.length, 1);
  assert.equal(f[0].taskId, task.id);
  reg.setStatus(project.id, task.id, 'ABANDONED', { reason: 'dropped' });
  assert.equal(ids(auditProject(reg, project.id), 'A2').length, 0);
});

test('A3: merged branch but the task is still open; verify (not the audit) is what closes it', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  branchWithWork(repo, 'feat/dem-001-a');
  const task = activeTask(reg, project.id);
  reg.linkBranch(project.id, task.id, 'feat/dem-001-a');
  assert.equal(ids(auditProject(reg, project.id), 'A3').length, 0, 'not merged yet');
  git(repo, 'merge', '--no-ff', '-q', '-m', 'merge a', 'feat/dem-001-a');
  const r = auditProject(reg, project.id);
  const f = ids(r, 'A3');
  assert.equal(f.length, 1);
  assert.match(f[0].suggest, /verify DEM-001/);
  assert.equal(reg.getTask(project.id, task.id).status, 'ACTIVE', 'the audit changed nothing');
});

test('A3 (info): a branch already inside the target when linked is flagged only as a confirmation hint', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  commitFile(repo, 'b.txt', 'b\n', 'second');
  git(repo, 'branch', 'feat/dem-001-old', 'HEAD~1');
  const task = activeTask(reg, project.id);
  reg.linkBranch(project.id, task.id, 'feat/dem-001-old');
  const f = ids(auditProject(reg, project.id), 'A3');
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, 'info');
  assert.match(f[0].suggest, /confirm-merged/);
});

test('A4: REVIEW_READY with an unmerged branch is a warning; an abandoned task with a live branch is info', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  branchWithWork(repo, 'feat/dem-001-r');
  branchWithWork(repo, 'feat/dem-002-x');
  const a = activeTask(reg, project.id, 'ready');
  const b = activeTask(reg, project.id, 'dropped');
  reg.linkBranch(project.id, a.id, 'feat/dem-001-r');
  reg.linkBranch(project.id, b.id, 'feat/dem-002-x');
  reg.setStatus(project.id, a.id, 'REVIEW_READY');
  reg.setStatus(project.id, b.id, 'ABANDONED', { reason: 'no longer needed' });
  const f = ids(auditProject(reg, project.id), 'A4');
  assert.deepEqual(f.map((x) => [x.taskId, x.severity]).sort(), [[a.id, 'warn'], [b.id, 'info']].sort());
});

test('A5: a MERGED task whose branch Git says is not merged is an error', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  branchWithWork(repo, 'feat/dem-001-m');
  const task = activeTask(reg, project.id);
  reg.linkBranch(project.id, task.id, 'feat/dem-001-m');
  git(repo, 'merge', '--no-ff', '-q', '-m', 'merge m', 'feat/dem-001-m');
  assert.equal(reg.verify(project.id, task.id).task.status, 'MERGED');
  assert.equal(ids(auditProject(reg, project.id), 'A5').length, 0, 'Git agrees');
  git(repo, 'reset', '--hard', '-q', 'HEAD~1');                           // the merge is undone: the claim is now contradicted
  const f = ids(auditProject(reg, project.id), 'A5');
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, 'error');
  assert.equal(auditProject(reg, project.id).findings[0].id, 'A5', 'errors sort first');
});

test('A6: ACTIVE with no activity for staleDays (14); a recent handoff counts as activity', (t) => {
  const base = Date.now();
  const { reg, repo, project } = mkRegistry(t, { now: () => base });
  branchWithWork(repo, 'feat/dem-001-s');
  const task = activeTask(reg, project.id);
  reg.linkBranch(project.id, task.id, 'feat/dem-001-s');
  const day = 86_400_000;
  assert.equal(ids(auditProject(reg, project.id, { now: () => base + 13 * day }), 'A6').length, 0);
  const late = auditProject(reg, project.id, { now: () => base + 20 * day });
  assert.equal(ids(late, 'A6').length, 1);
  assert.match(ids(late, 'A6')[0].suggest, /PAUSED/);
  reg.checkpoint(project.id, { taskId: task.id, sessionId: 's1', source: 'auto' });   // writes a handoff stamped "base"
  assert.equal(ids(auditProject(reg, project.id, { now: () => base + 13 * day }), 'A6').length, 0);
});

test('A7: a second branch without a reason (edited into the file) is reported', (t) => {
  const { reg, repo, home, project } = mkRegistry(t);
  branchWithWork(repo, 'feat/dem-001-a');
  branchWithWork(repo, 'feat/dem-001-b');
  const task = activeTask(reg, project.id);
  reg.linkBranch(project.id, task.id, 'feat/dem-001-a');
  reg.linkBranch(project.id, task.id, 'feat/dem-001-b', { reason: 'split' });
  assert.equal(ids(auditProject(reg, project.id), 'A7').length, 0);
  const file = join(home, project.id, 'branches.json');
  const bf = JSON.parse(readFileSync(file, 'utf8'));
  delete bf.branches.find((b) => b.role === 'secondary').reason;
  writeFileSync(file, JSON.stringify(bf));
  assert.equal(ids(auditProject(reg, project.id), 'A7').length, 1);
});

test('A8: a branch name that is not <kind>/<task-id>-slug is info; a good one is silent', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  branchWithWork(repo, 'wip-stuff');
  branchWithWork(repo, 'feat/dem-002-good');
  const a = activeTask(reg, project.id, 'one');
  const b = activeTask(reg, project.id, 'two');
  reg.linkBranch(project.id, a.id, 'wip-stuff');
  reg.linkBranch(project.id, b.id, 'feat/dem-002-good');
  const f = ids(auditProject(reg, project.id), 'A8');
  assert.deepEqual(f.map((x) => [x.branch, x.severity]), [['wip-stuff', 'info']]);
});

test('A9: ACTIVE task with uncommitted files and no handoff; a checkpoint clears it', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  git(repo, 'checkout', '-q', '-b', 'feat/dem-001-d');
  const task = activeTask(reg, project.id);
  reg.linkBranch(project.id, task.id, 'feat/dem-001-d');
  assert.equal(ids(auditProject(reg, project.id), 'A9').length, 0, 'clean tree');
  writeFileSync(join(repo, 'wip.txt'), 'half done\n');
  const f = ids(auditProject(reg, project.id), 'A9');
  assert.equal(f.length, 1);
  assert.match(f[0].suggest, /checkpoint --task DEM-001/);
  reg.checkpoint(project.id, { taskId: task.id, sessionId: 's1', objective: 'o' });
  assert.equal(ids(auditProject(reg, project.id), 'A9').length, 0);
});

test('A10: a rewritten branch (reset and redo) no longer contains the sha a checkpoint saw', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  git(repo, 'checkout', '-q', '-b', 'feat/dem-001-w');
  commitFile(repo, 'w.txt', 'w\n', 'w');
  const task = activeTask(reg, project.id);
  reg.linkBranch(project.id, task.id, 'feat/dem-001-w');
  assert.equal(ids(auditProject(reg, project.id), 'A10').length, 0);
  commitFile(repo, 'w2.txt', 'w2\n', 'more');                              // moving forward is fine
  assert.equal(ids(auditProject(reg, project.id), 'A10').length, 0);
  git(repo, 'reset', '--hard', '-q', 'main');                              // back to the fork point, then different work: the saw-sha is gone
  commitFile(repo, 'other.txt', 'other\n', 'rewritten');
  const f = ids(auditProject(reg, project.id), 'A10');
  assert.equal(f.length, 1);
  assert.equal(f[0].branch, 'feat/dem-001-w');
});

test('the audit never changes the store', (t) => {
  const { reg, repo, home, project } = mkRegistry(t);
  branchWithWork(repo, 'wip-x');
  const task = activeTask(reg, project.id);
  reg.linkBranch(project.id, task.id, 'wip-x');
  const snap = () => ['project.json', 'branches.json', `tasks/${task.id}.json`].map((f) => readFileSync(join(home, project.id, f), 'utf8')).join('|');
  const before = snap();
  assert.ok(auditProject(reg, project.id).findings.length > 0);
  assert.equal(snap(), before);
});

test('Git trouble does not throw: Git rules are skipped and gitError says why; a bad task file is an A0 error', (t) => {
  const { reg, repo, home, project } = mkRegistry(t);
  const task = activeTask(reg, project.id);
  writeFileSync(join(home, project.id, 'tasks', 'DEM-009.json'), '{ nope');
  rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  const r = auditProject(reg, project.id);
  assert.ok(r.gitError);
  assert.equal(r.findings.find((f) => f.id === 'A0').severity, 'error');
  assert.ok(task);
});

test('A1: a branch name full of shell metacharacters never reaches a suggested command', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const evil = 'feat/x;touch-pwned&echo$(id)';
  try { branchWithWork(repo, evil); } catch (err) { t.diagnostic(`Git refused the name here: ${err.message.split('\n')[0]}`); return; }
  const f = ids(auditProject(reg, project.id), 'A1');
  assert.equal(f.length, 1);
  assert.equal(f[0].unsafeName, true);
  assert.equal(f[0].suggest, 'rename the branch in Git (its name has characters that are not safe in a command)');
  assert.ok(!formatAudit(auditProject(reg, project.id)).includes('suggest: node bin/work.mjs branch adopt feat/x;'), 'not in the text report either');
  branchWithWork(repo, 'feat/plain-one');
  const plain = ids(auditProject(reg, project.id), 'A1').find((x) => x.branch === 'feat/plain-one');
  assert.equal(plain.unsafeName, undefined);
  assert.match(plain.suggest, /branch adopt feat\/plain-one/);
});

test('a task id taken from a store file never goes into a suggested command', (t) => {
  const { reg, home, project } = mkRegistry(t);
  const file = join(home, project.id, 'branches.json');
  const evil = 'DEM-001; rm -rf x';
  writeFileSync(file, JSON.stringify({ rev: 1, branches: [{ branch: 'feat/dem-001-x', taskId: evil, target: 'main', role: 'primary' }] }));
  const r = auditProject(reg, project.id);
  const bad = r.findings.filter((f) => f.taskId === evil);
  assert.ok(bad.length >= 1);
  for (const f of bad) {
    assert.equal(f.unsafeId, true);
    assert.ok(!f.suggest.includes('rm -rf'), f.suggest);
  }
  assert.ok(!formatAudit(r).includes('suggest: node bin/work.mjs branch unlink'), 'the text report has no command built from it');
});

test('A6: a missing or bad updatedAt is unknown, not thousands of days stale', (t) => {
  const { reg, home, project } = mkRegistry(t);
  const task = activeTask(reg, project.id);
  const file = join(home, project.id, 'tasks', `${task.id}.json`);
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  for (const bad of [undefined, 'not a date']) {
    if (bad === undefined) delete raw.updatedAt; else raw.updatedAt = bad;
    writeFileSync(file, JSON.stringify(raw));
    assert.equal(ids(auditProject(reg, project.id), 'A6').length, 0, String(bad));
  }
});

test('CLI: work audit prints the report and --json the findings', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  branchWithWork(repo, 'feat/loose-end');
  const text = run(['audit', '--project', project.id], { registry: reg });
  assert.equal(text.code, 0);
  assert.match(text.out, /A1 {2}branch feat\/loose-end has no task/);
  assert.match(text.out, /Nothing was changed/);
  const j = JSON.parse(run(['audit', '--project', project.id, '--json'], { registry: reg }).out);
  assert.equal(j.findings[0].id, 'A1');
  assert.equal(formatAudit(j).split('\n')[0], `audit of ${project.id}: 0 error, 1 warning, 0 info`);
});
