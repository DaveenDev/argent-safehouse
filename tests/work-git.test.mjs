import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { validBranch, parseStatus, parseWorktrees, createGitFacts, GitError } from '../wire/git-facts.mjs';
import { reconcile, WorkError } from '../wire/work-registry.mjs';
import { mkRegistry, git, commitFile } from './work-helpers.mjs';

const facts = createGitFacts({ ttlMs: 0 });

/** Task DEM-001 linked to branch feat/DEM-001-x (one commit ahead of main), ACTIVE. */
function setup(t) {
  const ctx = mkRegistry(t);
  const { reg, project, repo } = ctx;
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-x');
  const task = reg.newTask(project.id, { title: 'feature', status: 'ACTIVE' });
  reg.linkBranch(project.id, task.id, 'feat/DEM-001-x');      // linked while the branch is still at main's tip
  commitFile(repo, 'f.txt', 'feature\n', 'feature work');
  return { ...ctx, task, p: project.id };
}

test('validBranch refuses anything that could be an option or odd ref syntax', () => {
  for (const ok of ['main', 'feat/DEM-001-x', 'release/1.2', 'a_b']) assert.ok(validBranch(ok), ok);
  for (const bad of ['-D', '--force', '', 'a b', 'a..b', 'a;b', '$(x)', 'a/', '/a', 'x.lock', 'a\nb', '.hidden', 'é']) assert.ok(!validBranch(bad), JSON.stringify(bad));
  assert.throws(() => facts.branchTip(process.cwd(), '--output=x'), GitError);
});

test('parseStatus and parseWorktrees read the porcelain formats', () => {
  const out = ['# branch.oid abc123', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1',
    '1 M. N... 100644 100644 100644 h h staged file.txt', '1 .M N... 100644 100644 100644 h h mod.txt',
    '2 R. N... 100644 100644 100644 h h R100 new name.txt', 'old name.txt', 'u UU N... 1 1 1 1 h h h conflict.txt', '? new file.txt', ''].join('\0');
  const s = parseStatus(out);
  assert.equal(s.head, 'abc123'); assert.equal(s.branch, 'main'); assert.equal(s.ahead, 2); assert.equal(s.behind, 1);
  assert.deepEqual(s.staged, ['new name.txt', 'staged file.txt']);
  assert.deepEqual(s.modified, ['conflict.txt', 'mod.txt']);
  assert.deepEqual(s.untracked, ['new file.txt']);
  assert.deepEqual(s.conflicted, ['conflict.txt']);
  assert.equal(parseStatus('# branch.oid (initial)\0# branch.head (detached)\0').branch, null);
  const w = parseWorktrees('worktree C:/a b\nHEAD 1\nbranch refs/heads/main\n\nworktree C:/c\nHEAD 2\ndetached\n');
  assert.deepEqual(w.map((x) => [x.path, x.branch, x.detached]), [['C:/a b', 'main', false], ['C:/c', null, true]]);
});

test('live facts from a real repo: branch, head, branches, worktrees, dirty tree', (t) => {
  const { repo } = mkRegistry(t);
  assert.equal(facts.currentBranch(repo), 'main');
  assert.equal(facts.head(repo), git(repo, 'rev-parse', 'HEAD'));
  git(repo, 'branch', 'other');
  assert.deepEqual(facts.branches(repo).map((b) => b.branch).sort(), ['main', 'other']);
  assert.equal(facts.worktrees(repo).length, 1);
  assert.equal(facts.branchTip(repo, 'nope'), null);
  let s = facts.snapshot(repo);
  assert.deepEqual([s.staged, s.modified, s.untracked, s.ahead], [[], [], [], null]);
  writeFileSync(join(repo, 'a.txt'), 'changed\n');                  // modified
  writeFileSync(join(repo, 'staged file.txt'), 's\n'); git(repo, 'add', 'staged file.txt');
  writeFileSync(join(repo, 'new.txt'), 'n\n');                      // untracked
  s = facts.snapshot(repo);
  assert.deepEqual(s.modified, ['a.txt']); assert.deepEqual(s.staged, ['staged file.txt']); assert.deepEqual(s.untracked, ['new.txt']);
  const cache = createGitFacts({ ttlMs: 60_000 });
  assert.equal(cache.snapshot(repo).untracked.length, 1);
  unlinkSync(join(repo, 'new.txt'));
  assert.equal(cache.snapshot(repo).untracked.length, 1, 'cached for the TTL');
  cache.clearCache();
  assert.equal(cache.snapshot(repo).untracked.length, 0);
});

test('verify: normal merge (ancestor) turns an ACTIVE task MERGED, and only then', (t) => {
  const { reg, repo, p, task } = setup(t);
  const before = reg.verify(p, task.id);
  assert.equal(before.outcome, 'unmerged'); assert.equal(before.changed, false);
  assert.equal(reg.getTask(p, task.id).status, 'ACTIVE');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'merge feature', 'feat/DEM-001-x');
  const after = reg.verify(p, task.id);
  assert.equal(after.outcome, 'merged'); assert.equal(after.branches[0].verdict, 'merged');
  assert.equal(reg.getTask(p, task.id).status, 'MERGED');
  assert.equal(reg.getTask(p, task.id).history.at(-1).by, 'verify');
  assert.equal(reg.verify(p, task.id).outcome, 'merged', 'verifying again is harmless');
});

test('verify: rebase merge (cherry-picked commits, new shas) is merged-rebased', (t) => {
  const { reg, repo, p, task } = setup(t);
  git(repo, 'checkout', '-q', 'main');
  commitFile(repo, 'other.txt', 'main moved\n', 'main moved on');                // so the cherry-pick gets a new sha
  git(repo, 'cherry-pick', 'feat/DEM-001-x');
  assert.notEqual(git(repo, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'feat/DEM-001-x'));
  const r = reg.verify(p, task.id);
  assert.equal(r.branches[0].verdict, 'merged-rebased');
  assert.equal(r.outcome, 'merged');
  assert.equal(reg.getTask(p, task.id).status, 'MERGED');
});

test('verify: squash merge is only probable, so it never becomes MERGED by itself', (t) => {
  const { reg, repo, p, task } = setup(t);
  commitFile(repo, 'g.txt', 'more\n', 'second feature commit');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '--squash', 'feat/DEM-001-x');
  git(repo, 'commit', '-q', '-m', 'squashed feature');
  const r = reg.verify(p, task.id);
  assert.equal(r.branches[0].verdict, 'merged-squash-probable');
  assert.equal(r.branches[0].certain, false);
  assert.equal(r.outcome, 'probable');
  assert.equal(reg.getTask(p, task.id).status, 'REVIEW_READY', 'asks for confirmation instead of closing');
  assert.equal(reg.verify(p, task.id).task.status, 'REVIEW_READY');
});

test('verify: a branch with no commits of its own is not "merged", and a false MERGED claim is contradicted', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id;
  git(repo, 'branch', 'feat/DEM-001-idle');
  const idle = reg.newTask(p, { title: 'idle', status: 'ACTIVE' });
  reg.linkBranch(p, idle.id, 'feat/DEM-001-idle');
  assert.equal(reg.verify(p, idle.id).outcome, 'unstarted');
  assert.equal(reg.getTask(p, idle.id).status, 'ACTIVE');
  // contradiction: edit the task file by hand to say MERGED while Git says otherwise
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-002-open');
  commitFile(repo, 'z.txt', 'z\n', 'unmerged work');
  const lie = reg.newTask(p, { title: 'lie', status: 'ACTIVE' });
  reg.linkBranch(p, lie.id, 'feat/DEM-002-open');
  const f = join(reg.home, p, 'tasks', `${lie.id}.json`);
  const raw = JSON.parse(reg.getTask(p, lie.id) && JSON.stringify(reg.getTask(p, lie.id)));
  raw.status = 'MERGED';
  writeFileSync(f, JSON.stringify(raw));
  const r = reg.verify(p, lie.id);
  assert.equal(r.outcome, 'contradicted');
  assert.equal(reg.getTask(p, lie.id).status, 'MERGED', 'reported, never silently changed');
  assert.throws(() => reg.verify(p, 'DEM-009'), WorkError);
});

test('unregistered branch: listed, refused by checkpoint, adopted, then resumable', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id;
  git(repo, 'checkout', '-q', '-b', 'fix/login-bug');
  commitFile(repo, 'l.txt', 'l\n', 'wip');
  assert.deepEqual(reg.branchReport(p).unregistered, ['fix/login-bug']);
  assert.throws(() => reg.checkpoint(p, { sessionId: 's1' }), (e) => e.code === 'unregistered' && /branch adopt/.test(e.message));
  const r = reg.resume(p, {});
  assert.equal(r.registered, false); assert.deepEqual(r.unregistered, ['fix/login-bug']);
  const adopted = reg.adoptBranch(p, 'fix/login-bug');
  assert.equal(adopted.task.id, 'DEM-001'); assert.equal(adopted.task.kind, 'fix'); assert.equal(adopted.task.status, 'ACTIVE');
  assert.equal(adopted.task.title, 'login bug');
  assert.deepEqual(reg.branchReport(p).unregistered, []);
  assert.throws(() => reg.adoptBranch(p, 'fix/login-bug'), (e) => e.code === 'exists');
  assert.throws(() => reg.adoptBranch(p, 'does/not-exist'), (e) => e.code === 'not found');
  reg.checkpoint(p, { sessionId: 's1', nextAction: 'write the test' });
  assert.equal(reg.resume(p, {}).registered, true);
});

test('dirty tree: checkpoint records it and resume reconciles against it', (t) => {
  const { reg, repo, p, task } = setup(t);
  writeFileSync(join(repo, 'f.txt'), 'edited\n');
  writeFileSync(join(repo, 'scratch.txt'), 's\n');
  const cp = reg.checkpoint(p, { sessionId: 'old', nextAction: 'finish f.txt', completed: ['wrote f.txt'] });
  assert.deepEqual(cp.handoff.gitAtCheckpoint.modified, ['f.txt']);
  assert.deepEqual(cp.handoff.gitAtCheckpoint.untracked, ['scratch.txt']);
  let r = reg.resume(p, { cwd: repo });
  assert.equal(r.reconciliation.verified, true);
  assert.equal(r.nextAction.label, 'last verified next action');
  // the world moves on: scratch.txt is cleaned up, a new file appears, a commit lands
  unlinkSync(join(repo, 'scratch.txt'));
  writeFileSync(join(repo, 'brand-new.txt'), 'n\n');
  git(repo, 'add', 'f.txt');
  git(repo, 'commit', '-q', '-m', 'commit f');
  r = reg.resume(p, { cwd: repo });
  const codes = r.reconciliation.conflicts.map((c) => c.code).sort();
  assert.deepEqual(codes, ['dirty-gone', 'dirty-new', 'head-moved']);
  assert.equal(r.reconciliation.verified, false);
  assert.match(r.nextAction.label, /^UNVERIFIED/);
  assert.equal(r.nextAction.text, 'finish f.txt');
  assert.match(r.reconciliation.conflicts.find((c) => c.code === 'head-moved').message, /1 commit, 1 file/);
});

test('reconcile (pure): missing branch, switched branch, rewritten history, no handoff', () => {
  const h = { branch: 'b', at: '2026-01-01T00:00:00Z', gitAtCheckpoint: { head: 'aaa', staged: [], modified: [], untracked: [] } };
  const live = { branch: 'b', branchExists: true, head: 'aaa', staged: [], modified: [], untracked: [] };
  assert.equal(reconcile(h, live).verified, true);
  assert.equal(reconcile(null, live).verified, false);
  assert.deepEqual(reconcile(h, { ...live, branchExists: false, branch: 'c' }).conflicts.map((c) => c.code), ['branch-missing', 'branch-switched']);
  assert.deepEqual(reconcile(h, { ...live, head: 'bbb', since: { ancestor: false } }).conflicts.map((c) => c.code), ['history-rewritten']);
  assert.deepEqual(reconcile(h, { ...live, lastCommitAt: '2026-02-01T00:00:00Z' }).conflicts.map((c) => c.code), ['handoff-stale']);
});
