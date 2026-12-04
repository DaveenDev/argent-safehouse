// Regression tests for the Counterintel fix round on work-core (H1, H2, M3, L5 to L11, merged-before-link).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, openSync, closeSync, rmSync, utimesSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createGitFacts } from '../wire/git-facts.mjs';
import { createWorkRegistry, WorkError, CAPS } from '../wire/work-registry.mjs';
import { run, readStdinCapped, STDIN_MAX } from '../bin/work.mjs';
import { mkRegistry, git, commitFile, tmpDir, TEST_GIT_TIMEOUT_MS } from './work-helpers.mjs';

const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof WorkError && e.code === code, `expected WorkError ${code}`);
const task = (reg, p, title = 't') => reg.newTask(p, { title, status: 'ACTIVE' });

test('H1: a branch linked before it exists, then created from main, is never MERGED without a confirmation', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  const l = reg.linkBranch(p, tk.id, 'feat/DEM-001-later');
  assert.equal(l.registeredSha, null);
  assert.equal(l.registeredTargetSha, git(repo, 'rev-parse', 'main'));
  git(repo, 'branch', 'feat/DEM-001-later', 'main');
  const r = reg.verify(p, tk.id);
  assert.equal(r.outcome, 'merged-before-link');
  assert.equal(reg.getTask(p, tk.id).status, 'ACTIVE');
  assert.equal(reg.listBranches(p)[0].registeredSha, git(repo, 'rev-parse', 'main'), 'first sight of the branch is recorded');
});

test('H1: a linked branch reset back to main has no own commits: unstarted, not MERGED', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-x');
  commitFile(repo, 'x.txt', 'x\n', 'work');
  git(repo, 'checkout', '-q', 'main');
  reg.linkBranch(p, tk.id, 'feat/DEM-001-x');
  assert.equal(reg.verify(p, tk.id).outcome, 'unmerged');
  git(repo, 'branch', '-f', 'feat/DEM-001-x', 'main');
  assert.equal(reg.verify(p, tk.id).outcome, 'unstarted');
  assert.equal(reg.getTask(p, tk.id).status, 'ACTIVE');
});

test('H1: no link-time record means no MERGED', (t) => {
  const { reg, repo, project, home } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-x');
  reg.linkBranch(p, tk.id, 'feat/DEM-001-x');
  commitFile(repo, 'x.txt', 'x\n', 'work');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'm', 'feat/DEM-001-x');
  const f = join(home, p, 'branches.json');
  const bf = JSON.parse(readFileSync(f, 'utf8'));
  delete bf.branches[0].registeredTargetSha;
  writeFileSync(f, JSON.stringify(bf));
  const r = reg.verify(p, tk.id);
  assert.equal(r.outcome, 'unknown');
  assert.equal(reg.getTask(p, tk.id).status, 'ACTIVE');
});

test('merged-before-link: reported, never silent; MERGED only with explicit evidence', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-old');
  commitFile(repo, 'o.txt', 'o\n', 'old work');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'merged earlier', 'feat/DEM-001-old');
  const adopted = reg.adoptBranch(p, 'feat/DEM-001-old', { taskId: tk.id });
  assert.equal(adopted.branch.linkState, 'merged-before-link');
  const r = reg.verify(p, tk.id);
  assert.equal(r.outcome, 'merged-before-link'); assert.equal(r.changed, false);
  assert.equal(reg.getTask(p, tk.id).status, 'ACTIVE');
  throwsCode(() => reg.verify(p, tk.id, { confirmMerged: '   ' }), 'invalid');
  const c = reg.verify(p, tk.id, { confirmMerged: 'PR 12 merged on 2026-11-10' });
  assert.equal(c.task.status, 'MERGED');
  assert.match(c.task.history.at(-1).reason, /confirmed: PR 12/);
  // the CLI path
  const t2 = task(reg, p, 'other');
  git(repo, 'branch', 'feat/DEM-002-idle');
  reg.linkBranch(p, t2.id, 'feat/DEM-002-idle');
  assert.equal(reg.listBranches(p).at(-1).linkState, 'open', 'a tip equal to the target is not "merged before link"');
  const out = run(['task', 'status', t2.id, '--confirm-merged', 'because'], { registry: reg, cwd: repo, env: {} });
  assert.equal(out.code, 1); assert.match(out.err, /illegal: a confirmation only applies/);
  assert.equal(reg.verify(p, t2.id).outcome, 'unstarted');
});

test('H2: after recover() restores an older project.json, newTask never overwrites a task', (t) => {
  const { reg, project } = mkRegistry(t);
  const p = project.id;
  const a = reg.newTask(p, { title: 'first' });
  const b = reg.newTask(p, { title: 'second' });
  throwsCode(() => reg.recover(p, 'project.json'), 'exists');                      // still valid JSON: refused without force
  reg.recover(p, 'project.json', { force: true });      // .bak is the project.json from before the last write: an older one
  assert.equal(reg.getProject(p).nextTask, 2, 'nextTask now lags behind the two tasks on disk');
  const c = reg.newTask(p, { title: 'third' });
  assert.deepEqual([a.id, b.id, c.id], ['DEM-001', 'DEM-002', 'DEM-003']);
  assert.equal(reg.getTask(p, a.id).title, 'first');
  assert.equal(reg.getTask(p, b.id).title, 'second');
  // force the lag explicitly
  const f = join(reg.home, p, 'project.json');
  const pj = JSON.parse(readFileSync(f, 'utf8')); pj.nextTask = 1; writeFileSync(f, JSON.stringify(pj));
  const d = reg.newTask(p, { title: 'fourth' });
  assert.equal(d.id, 'DEM-004');
  assert.equal(reg.getProject(p).nextTask, 5);
  assert.equal(reg.getTask(p, a.id).title, 'first');
});

test('M3: a holder whose lock was replaced does not delete the new owner\'s lock', (t) => {
  const { repo, home, project } = mkRegistry(t);
  const real = createGitFacts({ ttlMs: 0, timeoutMs: TEST_GIT_TIMEOUT_MS });
  const lock = join(home, project.id, '.lock');
  const git2 = { ...real, isAncestor(...a) {                           // runs inside linkBranch while it holds the lock
    rmSync(lock, { recursive: true, force: true });                    // another process broke our (apparently stale) lock and took it
    mkdirSync(lock); writeFileSync(join(lock, 'owner'), 'someone-else');
    return real.isAncestor(...a);
  } };
  const reg = createWorkRegistry({ home, git: git2 });
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-x');
  commitFile(repo, 'x.txt', 'x\n', 'work');
  git(repo, 'checkout', '-q', 'main');
  const tk = reg.newTask(project.id, { title: 't' });
  reg.linkBranch(project.id, tk.id, 'feat/DEM-001-x');
  assert.equal(readFileSync(join(lock, 'owner'), 'utf8'), 'someone-else', 'the other owner keeps its lock');
});

test('M3: a lock with an owner token that is older than 30 s is broken and leaves nothing behind', (t) => {
  const { reg, project, home } = mkRegistry(t);
  const lock = join(home, project.id, '.lock');
  mkdirSync(lock); writeFileSync(join(lock, 'owner'), 'dead-owner');
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  assert.equal(reg.newTask(project.id, { title: 'x' }).id, 'DEM-001');
  assert.ok(!existsSync(lock));
  assert.deepEqual(readdirSync(join(home, project.id)).filter((n) => n.includes('.dead-')), [], 'no leftovers');
});

test('L5: pathspec characters in a touched file name are literal (no false squash match)', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-x');
  reg.linkBranch(p, tk.id, 'feat/DEM-001-x');
  commitFile(repo, '[ab].txt', 'glob-looking name\n', 'weird name');       // as a glob this matches a.txt / b.txt, not itself
  git(repo, 'checkout', '-q', 'main');
  const r = reg.verify(p, tk.id);
  assert.equal(r.branches[0].verdict, 'unmerged');
  assert.equal(r.outcome, 'unmerged');
});

test('L6: auto checkpoints and off-branch checkpoints do not move lastSeenSha or claim git facts', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-x');
  reg.linkBranch(p, tk.id, 'feat/DEM-001-x');
  const seen0 = reg.listBranches(p)[0].lastSeenSha;
  commitFile(repo, 'x.txt', 'x\n', 'work');
  reg.checkpoint(p, { sessionId: 'a', source: 'auto' });
  assert.equal(reg.listBranches(p)[0].lastSeenSha, seen0, 'auto leaves lastSeenSha alone');
  reg.checkpoint(p, { sessionId: 'm', nextAction: 'go' });
  assert.equal(reg.listBranches(p)[0].lastSeenSha, git(repo, 'rev-parse', 'HEAD'), 'manual on the branch moves it');
  git(repo, 'checkout', '-q', 'main');
  const off = reg.checkpoint(p, { sessionId: 'off', branch: 'feat/DEM-001-x', nextAction: 'elsewhere' });
  assert.equal(off.handoff.gitAtCheckpoint, null);
  assert.match(off.handoff.gitNote, /on main, not feat\/DEM-001-x/);
  assert.equal(reg.listBranches(p)[0].lastSeenSha, git(repo, 'rev-parse', 'feat/DEM-001-x'));
  const r = reg.resume(p, { branch: 'feat/DEM-001-x', cwd: repo });
  assert.equal(r.reconciliation.verified, false);
  assert.match(r.reconciliation.notes.join(' '), /no git facts/);
});

test('L7: handoffs written in the same millisecond keep their order', (t) => {
  const { reg, repo, project } = mkRegistry(t, { now: () => Date.parse('2026-11-19T10:00:00.000Z') });
  const p = project.id, tk = task(reg, p);
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-x');
  reg.linkBranch(p, tk.id, 'feat/DEM-001-x');
  for (let i = 1; i <= 12; i++) reg.checkpoint(p, { sessionId: `s${i}`, source: 'auto' });
  assert.equal(reg.latestHandoff(p, tk.id).sessionId, 's12');
  assert.deepEqual(reg.listHandoffs(p, tk.id).map((h) => h.sessionId), Array.from({ length: 12 }, (_, i) => `s${i + 1}`));
});

test('L8: a full list never makes a checkpoint throw; blockers can be cleared', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-x');
  reg.linkBranch(p, tk.id, 'feat/DEM-001-x');
  for (let i = 0; i < 5; i++) reg.checkpoint(p, { sessionId: 'f', completed: Array.from({ length: 49 }, (_, k) => `item ${i}-${k}`) });
  assert.equal(reg.getTask(p, tk.id).completed.length, CAPS.list);
  const before = reg.listHandoffs(p, tk.id).length;
  const r = reg.checkpoint(p, { sessionId: 'g', completed: ['one more'], blockers: ['waiting on review'] });
  assert.equal(r.task.completed.length, CAPS.list);
  assert.equal(r.task.completed.at(-1).text, 'one more');
  assert.equal(reg.listHandoffs(p, tk.id).length, before + 1, 'handoff and task stay in step');
  assert.deepEqual(reg.getTask(p, tk.id).blockers.map((b) => b.text), ['waiting on review']);
  assert.deepEqual(reg.checkpoint(p, { sessionId: 'h', blockers: [] }).task.blockers, []);
  assert.equal(reg.checkpoint(p, { sessionId: 'i', completed: ['x'] }).task.blockers.length, 0);
});

test('L9: a tag with a branch\'s name does not change the branch list', (t) => {
  const { repo } = mkRegistry(t);
  git(repo, 'branch', 'dup');
  git(repo, 'tag', 'dup');
  assert.deepEqual(createGitFacts({ ttlMs: 0, timeoutMs: TEST_GIT_TIMEOUT_MS }).branches(repo).map((b) => b.branch).sort(), ['dup', 'main']);
});

test('L11: recover always keeps the current file, even when a .corrupt copy already exists', (t) => {
  const { reg, project, home } = mkRegistry(t);
  const p = project.id, tk = reg.newTask(p, { title: 'keep' });
  reg.updateTask(p, tk.id, { objective: 'o' });
  const f = join(home, p, 'tasks', `${tk.id}.json`);
  writeFileSync(f, 'broken one');
  assert.throws(() => reg.getTask(p, tk.id), /not valid JSON/);          // makes <f>.corrupt
  const r1 = reg.recover(p, join('tasks', `${tk.id}.json`));
  assert.equal(readFileSync(r1.kept, 'utf8'), 'broken one');
  writeFileSync(f, 'broken two');
  const r2 = reg.recover(p, join('tasks', `${tk.id}.json`));
  assert.equal(readFileSync(r2.kept, 'utf8'), 'broken two');
  assert.notEqual(r1.kept, r2.kept);
  assert.equal(reg.getTask(p, tk.id).title, 'keep');
});

test('L11: stdin is capped', (t) => {
  const { reg, repo } = mkRegistry(t);
  const big = JSON.stringify({ completed: ['x'], pad: 'y'.repeat(STDIN_MAX + 10) });
  const out = run(['checkpoint', '--stdin'], { registry: reg, cwd: repo, env: {}, readStdin: () => big });
  assert.equal(out.code, 1); assert.match(out.err, /too long: stdin is over/);
  const dir = tmpDir(t, 'stdin ');
  const file = join(dir, 'in.txt');
  writeFileSync(file, 'z'.repeat(STDIN_MAX + 1));
  const fd = openSync(file, 'r');
  t.after(() => closeSync(fd));
  assert.throws(() => readStdinCapped(fd), (e) => e.code === 'too long');
  writeFileSync(file, 'small');
  const fd2 = openSync(file, 'r');
  t.after(() => closeSync(fd2));
  assert.equal(readStdinCapped(fd2), 'small');
});

test('L11: branch names match case-insensitively on Windows', { skip: process.platform !== 'win32' }, (t) => {
  const { reg, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  reg.linkBranch(p, tk.id, 'Feat/DEM-001-X');
  throwsCode(() => reg.linkBranch(p, task(reg, p, 'u').id, 'feat/dem-001-x'), 'exists');
});

test('H-A: main moves between link and branch creation; an empty branch cut from the new main is not MERGED without a confirmation', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  reg.linkBranch(p, tk.id, 'feat/DEM-001-late');                       // does not exist yet
  commitFile(repo, 'moved.txt', 'main moved\n', 'main moves on (T1)');
  git(repo, 'branch', 'feat/DEM-001-late', 'main');                    // cut from T1, no commits of its own
  const r = reg.verify(p, tk.id);
  assert.equal(r.outcome, 'merged-before-link');
  assert.match(r.branches[0].reason, /contained in the target when it was first seen; confirm only if it had real work/);
  assert.equal(reg.getTask(p, tk.id).status, 'ACTIVE');
  assert.equal(reg.verify(p, tk.id).outcome, 'merged-before-link', 'and it stays that way on the next verify');
  // real work on it afterwards clears the flag and is verifiable
  git(repo, 'checkout', '-q', 'feat/DEM-001-late');
  commitFile(repo, 'real.txt', 'real\n', 'real work');
  git(repo, 'checkout', '-q', 'main');
  assert.equal(reg.verify(p, tk.id).outcome, 'unmerged');
  assert.equal(reg.listBranches(p)[0].linkState, 'open');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'm', 'feat/DEM-001-late');
  assert.equal(reg.verify(p, tk.id).outcome, 'merged');
});

for (const [how, args] of [['fast-forward', ['--ff-only']], ['--no-ff', ['--no-ff', '-m', 'merge it']]]) {
  test(`H-B: link, create, commit, ${how} merge, THEN first verify: reported, MERGED only with a confirmation`, (t) => {
    const { reg, repo, project } = mkRegistry(t);
    const p = project.id, tk = task(reg, p);
    reg.linkBranch(p, tk.id, 'feat/DEM-001-early');
    git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-early');
    commitFile(repo, 'w.txt', 'work\n', 'real work');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'merge', '-q', ...args, 'feat/DEM-001-early');
    const r = reg.verify(p, tk.id);
    assert.equal(r.outcome, 'merged-before-link');
    assert.equal(r.changed, false);
    assert.equal(reg.listBranches(p)[0].linkState, 'merged-at-first-sight');
    assert.equal(reg.getTask(p, tk.id).status, 'ACTIVE', 'never silent');
    assert.equal(reg.verify(p, tk.id).outcome, 'merged-before-link', 'stable on the next verify');
    const c = reg.verify(p, tk.id, { confirmMerged: 'merged by hand, PR 7' });
    assert.equal(c.task.status, 'MERGED');
    assert.match(c.task.history.at(-1).reason, /first sight, confirmed: merged by hand/);
  });
}

test('M4: git is read outside the lock; a change made meanwhile is not lost (rev check and retry)', (t) => {
  const { reg: other, repo, project, home } = mkRegistry(t);
  const p = project.id, tk = task(other, p);
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-x');
  other.linkBranch(p, tk.id, 'feat/DEM-001-x');
  commitFile(repo, 'x.txt', 'x\n', 'work');
  assert.equal(other.verify(p, tk.id).outcome, 'unmerged');              // records seenUnmerged
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'm', 'feat/DEM-001-x');
  const real = createGitFacts({ ttlMs: 0, timeoutMs: TEST_GIT_TIMEOUT_MS });
  const lock = join(home, p, '.lock');
  let calls = 0, lockSeenDuringGit = false;
  const slow = { ...real, mergeVerdict(...a) {
    lockSeenDuringGit ||= existsSync(lock);                            // verify must not hold the lock while git runs
    if (++calls === 1) other.updateTask(p, tk.id, { objective: 'edited while verify was reading git' });   // a second writer sneaks in
    return real.mergeVerdict(...a);
  } };
  const reg = createWorkRegistry({ home, git: slow });
  const r = reg.verify(p, tk.id);
  assert.equal(lockSeenDuringGit, false);
  assert.equal(calls, 2, 'the git read was repeated once after the revision changed');
  assert.equal(r.outcome, 'merged');
  const t2 = reg.getTask(p, tk.id);
  assert.equal(t2.status, 'MERGED');
  assert.equal(t2.objective, 'edited while verify was reading git', 'the other writer\'s change survived');
});

test('M4: the lock is renewed during slow git calls under it, so a waiter cannot call it stale', (t) => {
  const { repo, home, project } = mkRegistry(t);
  const real = createGitFacts({ ttlMs: 0, timeoutMs: TEST_GIT_TIMEOUT_MS });
  const lock = join(home, project.id, '.lock');
  const STALE = 1000, slowMs = 400;   // wide margin: real git spawns under a loaded full-suite run must not push one step past the stale age (3 steps x 400 ms still outlast it)
  const mtimes = [];   // the lock's mtime as each slow step sees it
  const nap = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, slowMs);
  const git2 = { ...real,
    branchTip(...a) { nap(); mtimes.push(statSync(lock).mtimeMs); return real.branchTip(...a); },
    isAncestor(...a) { nap(); mtimes.push(statSync(lock).mtimeMs); return real.isAncestor(...a); } };
  const reg = createWorkRegistry({ home, git: git2, lockStaleMs: STALE });
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-x');
  commitFile(repo, 'x.txt', 'x\n', 'work');
  git(repo, 'checkout', '-q', 'main');
  const tk = reg.newTask(project.id, { title: 't' });
  const t0 = Date.now();
  reg.linkBranch(project.id, tk.id, 'feat/DEM-001-x');                 // branchTip x2 + isAncestor under the lock
  assert.ok(Date.now() - t0 > STALE, 'the section really outlasted the stale age');
  assert.equal(mtimes.length, 3);
  // Renewal is what keeps the lock alive, so assert that: every step sees a lock touched after the one before it (each
  // step is 400 ms later, so a renewal always moves the mtime). A bound on the absolute age failed under load (ARG-023:
  // a 400 ms nap and the Git spawns around it overran, ages 487, 460, 1175 against 1000) without any renewal missing.
  // With no renewal the mtime stays at the lock's creation and the second and third values equal the first.
  assert.ok(mtimes[1] > mtimes[0] && mtimes[2] > mtimes[1], `the lock was renewed before each slow step: ${mtimes.join(', ')}`);
});

test('L1: breaking a stale lock is exclusive (a breaker lock), and a live breaker keeps others out', (t) => {
  const { project, home } = mkRegistry(t);
  const lock = join(home, project.id, '.lock');
  mkdirSync(lock); writeFileSync(join(lock, 'owner'), 'dead-owner');
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  mkdirSync(`${lock}.break`);                                           // another waiter is mid-break (fresh breaker)
  const reg = createWorkRegistry({ home, git: createGitFacts({ ttlMs: 0, timeoutMs: TEST_GIT_TIMEOUT_MS }), lockWaitMs: 300 });
  throwsCode(() => reg.newTask(project.id, { title: 'x' }), 'busy');
  assert.ok(existsSync(lock), 'the stale lock was not touched while someone else was breaking it');
  rmSync(`${lock}.break`, { recursive: true });
  assert.equal(reg.newTask(project.id, { title: 'x' }).id, 'DEM-001');
  assert.ok(!existsSync(`${lock}.break`), 'the breaker lock is removed afterwards');
});

test('M3: a waiter that saw a stale lock must not delete the fresh lock another process took meanwhile', (t) => {
  const { project, home } = mkRegistry(t);
  const lock = join(home, project.id, '.lock');
  mkdirSync(lock); writeFileSync(join(lock, 'owner'), 'dead-owner');
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  const reg = createWorkRegistry({
    home, git: createGitFacts({ ttlMs: 0, timeoutMs: TEST_GIT_TIMEOUT_MS }), lockWaitMs: 400,
    _beforeBreak: () => { rmSync(lock, { recursive: true, force: true }); mkdirSync(lock); writeFileSync(join(lock, 'owner'), 'dead-owner'); },   // same token text, but fresh
  });
  throwsCode(() => reg.newTask(project.id, { title: 'x' }), 'busy');
  assert.equal(readFileSync(join(lock, 'owner'), 'utf8'), 'dead-owner', 'the live lock was put back, not deleted');
  assert.deepEqual(readdirSync(join(home, project.id)).filter((n) => n.includes('.dead-')), []);
});

test('(a) branch unlink removes a link so it can be made again, and promotes a secondary', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  git(repo, 'branch', 'feat/a'); git(repo, 'branch', 'feat/b');
  reg.linkBranch(p, tk.id, 'feat/a');
  reg.linkBranch(p, tk.id, 'feat/b', { reason: 'second' });
  assert.equal(reg.unlinkBranch(p, 'feat/a').branch, 'feat/a');
  assert.deepEqual(reg.listBranches(p).map((b) => [b.branch, b.role]), [['feat/b', 'primary']]);
  throwsCode(() => reg.unlinkBranch(p, 'feat/a'), 'not found');
  assert.equal(reg.linkBranch(p, tk.id, 'feat/a', { reason: 'again' }).registeredTargetSha, git(repo, 'rev-parse', 'main'));
  const out = run(['branch', 'unlink', 'feat/b'], { registry: reg, cwd: repo, env: {} });
  assert.match(out.out, /unlinked feat\/b from DEM-001/);
});

test('(b) a recorded sha that git no longer knows gives "unknown", not an exception', (t) => {
  const { reg, repo, project, home } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-x');
  reg.linkBranch(p, tk.id, 'feat/DEM-001-x');
  commitFile(repo, 'x.txt', 'x\n', 'work');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'm', 'feat/DEM-001-x');
  const f = join(home, p, 'branches.json');
  const bf = JSON.parse(readFileSync(f, 'utf8'));
  bf.branches[0].registeredTargetSha = 'f'.repeat(40);                 // valid-looking, not in the repo
  writeFileSync(f, JSON.stringify(bf));
  const r = reg.verify(p, tk.id);
  assert.equal(r.outcome, 'unknown');
  assert.match(r.branches[0].reason, /git/);
  bf.branches[0].registeredTargetSha = 'not-a-sha';                    // fails sha validation inside git-facts
  writeFileSync(f, JSON.stringify(bf));
  assert.equal(reg.verify(p, tk.id).outcome, 'unknown');
  assert.equal(reg.getTask(p, tk.id).status, 'ACTIVE', 'unknown never changes anything');
});

test('(c) --confirm-merged on a PAUSED task explains itself and changes nothing', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-old');
  commitFile(repo, 'o.txt', 'o\n', 'old');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'm', 'feat/DEM-001-old');
  reg.linkBranch(p, tk.id, 'feat/DEM-001-old');
  reg.setStatus(p, tk.id, 'PAUSED');
  assert.throws(() => reg.verify(p, tk.id, { confirmMerged: 'PR 1' }), (e) => e.code === 'illegal' && /PAUSED.*set it ACTIVE first/.test(e.message));
  assert.equal(reg.getTask(p, tk.id).status, 'PAUSED');
  reg.setStatus(p, tk.id, 'ACTIVE');
  assert.equal(reg.verify(p, tk.id, { confirmMerged: 'PR 1' }).task.status, 'MERGED');
});

test('(e) recover refuses a file that still parses unless forced (CLI too)', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = reg.newTask(p, { title: 'x' });
  reg.updateTask(p, tk.id, { objective: 'second write makes a .bak' });
  const go = (...a) => run(a, { registry: reg, cwd: repo, env: {} });
  const r = go('recover', `tasks/${tk.id}.json`);
  assert.equal(r.code, 1); assert.match(r.err, /exists: .*valid JSON/);
  assert.match(go('recover', `tasks/${tk.id}.json`, '--force').out, /restored .*kept as/);
});

test('(f) acceptance criteria and blockers are never trimmed silently; completed and remaining may be', (t) => {
  const { reg, project } = mkRegistry(t);
  const p = project.id, tk = reg.newTask(p, { title: 'x' });
  for (let i = 0; i < 4; i++) reg.updateTask(p, tk.id, { acceptance: Array.from({ length: 50 }, (_, k) => `a ${i}-${k}`) });
  assert.equal(reg.getTask(p, tk.id).acceptance.length, CAPS.list);
  throwsCode(() => reg.updateTask(p, tk.id, { acceptance: ['one too many'] }), 'too long');
  assert.equal(reg.getTask(p, tk.id).acceptance.length, CAPS.list, 'nothing was dropped');
  assert.ok(reg.getTask(p, tk.id).acceptance.every((a) => !a.text.includes('one too many')));
  for (let i = 0; i < 5; i++) reg.updateTask(p, tk.id, { completed: Array.from({ length: 50 }, (_, k) => `c ${i}-${k}`) });
  assert.equal(reg.getTask(p, tk.id).completed.length, CAPS.list);
});

// An empty branch updated from a newer main must never reach MERGED by itself (seenUnmerged rule).
const emptyBranchCases = [
  ['link', (reg, repo, p, id) => { git(repo, 'branch', 'feat/e'); reg.linkBranch(p, id, 'feat/e'); }],
  ['first sight', (reg, repo, p, id) => { reg.linkBranch(p, id, 'feat/e'); commitFile(repo, 'm1.txt', '1\n', 'T1'); git(repo, 'branch', 'feat/e'); reg.verify(p, id); }],
];
for (const [label, setup] of emptyBranchCases) {
  for (const how of ['ff', 'rebase']) {
    test(`seenUnmerged: empty branch (${label}) brought up to a newer main by ${how} is not MERGED without a confirmation`, (t) => {
      const { reg, repo, project } = mkRegistry(t);
      const p = project.id, tk = task(reg, p);
      setup(reg, repo, p, tk.id);
      commitFile(repo, 'm2.txt', '2\n', 'main moves to T2');
      git(repo, 'checkout', '-q', 'feat/e');
      if (how === 'ff') git(repo, 'merge', '-q', '--ff-only', 'main'); else git(repo, 'rebase', '-q', 'main');
      git(repo, 'checkout', '-q', 'main');
      const r = reg.verify(p, tk.id);
      assert.equal(r.outcome, 'merged-before-link');
      assert.equal(r.changed, false);
      assert.equal(reg.getTask(p, tk.id).status, 'ACTIVE');
      assert.equal(reg.verify(p, tk.id, { confirmMerged: 'empty on purpose' }).task.status, 'MERGED');
    });
  }
}

test('seenUnmerged: a branch seen unmerged and merged later still verifies MERGED automatically', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  git(repo, 'checkout', '-q', '-b', 'feat/e');
  reg.linkBranch(p, tk.id, 'feat/e');
  commitFile(repo, 'w.txt', 'w\n', 'work');
  assert.equal(reg.verify(p, tk.id).outcome, 'unmerged');
  assert.equal(reg.listBranches(p)[0].seenUnmerged, true);
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--ff-only', 'feat/e');
  assert.equal(reg.verify(p, tk.id).task.status, 'MERGED');
});

test('seenUnmerged: a checkpoint that observes an unmerged tip sets the flag (auto checkpoints leave the task rev alone)', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  git(repo, 'checkout', '-q', '-b', 'feat/e');
  reg.linkBranch(p, tk.id, 'feat/e');
  assert.equal(reg.listBranches(p)[0].seenUnmerged, false);
  commitFile(repo, 'w.txt', 'w\n', 'work');
  const rev = reg.getTask(p, tk.id).rev;
  reg.checkpoint(p, { sessionId: 'a', source: 'auto' });
  assert.equal(reg.listBranches(p)[0].seenUnmerged, false, 'an auto checkpoint makes no probe (SessionEnd time budget)');
  assert.equal(reg.getTask(p, tk.id).rev, rev, 'auto checkpoint did not bump the task rev');
  reg.checkpoint(p, { sessionId: 'b', nextAction: 'x' });
  assert.equal(reg.listBranches(p)[0].seenUnmerged, true, 'a manual checkpoint observes it');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'm', 'feat/e');
  assert.equal(reg.verify(p, tk.id).task.status, 'MERGED');
});

test('unknown-at-link: a link whose ancestor check failed is judged like a first sight', (t) => {
  const { repo, home, project } = mkRegistry(t);
  const real = createGitFacts({ ttlMs: 0, timeoutMs: TEST_GIT_TIMEOUT_MS });
  let fail = true;
  const reg = createWorkRegistry({ home, git: { ...real, isAncestor(...a) { if (fail) throw new Error('boom'); return real.isAncestor(...a); } } });
  const p = project.id, tk = task(reg, p);
  git(repo, 'checkout', '-q', '-b', 'feat/e');
  commitFile(repo, 'w.txt', 'w\n', 'work');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'm', 'feat/e');
  assert.equal(reg.linkBranch(p, tk.id, 'feat/e').linkState, 'unknown-at-link');
  fail = false;
  const r = reg.verify(p, tk.id);
  assert.equal(r.outcome, 'merged-before-link');
  assert.equal(reg.listBranches(p)[0].linkState, 'merged-at-first-sight');
});

/** A repo whose main tracks origin/main, with origin/main one commit ahead of local main (as after "git fetch"). */
function behindOrigin(t, repo) {
  const bare = tmpDir(t, 'argent work origin ');
  git(bare, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  commitFile(repo, 'o.txt', 'o\n', 'origin moves on');
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'reset', '-q', '--hard', 'HEAD~1');                      // local main is behind origin/main
}

test('own work: a branch cut from origin/main (ahead of local main) with no commits is not MERGED once main catches up', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  behindOrigin(t, repo);
  git(repo, 'branch', 'feat/o', 'origin/main');
  const l = reg.linkBranch(p, tk.id, 'feat/o');
  assert.equal(l.seenUnmerged, false, 'the tip is outside local main but is no work of its own');
  git(repo, 'merge', '-q', '--ff-only', 'origin/main');
  const r = reg.verify(p, tk.id);
  assert.equal(r.outcome, 'unstarted');
  assert.equal(reg.getTask(p, tk.id).status, 'ACTIVE');
});

test('own work: a branch with a real commit cut from origin/main still verifies MERGED automatically', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  behindOrigin(t, repo);
  git(repo, 'checkout', '-q', '-b', 'feat/o', 'origin/main');
  commitFile(repo, 'real.txt', 'real\n', 'real work');
  git(repo, 'checkout', '-q', 'main');
  assert.equal(reg.linkBranch(p, tk.id, 'feat/o').seenUnmerged, true);
  git(repo, 'merge', '-q', '--no-ff', '-m', 'm', 'feat/o');
  assert.equal(reg.verify(p, tk.id).task.status, 'MERGED');
});

test('own work: with no upstream configured the target alone is used', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  assert.equal(reg.git.upstreamTip(repo, 'main'), null);
  git(repo, 'checkout', '-q', '-b', 'feat/n');
  commitFile(repo, 'w.txt', 'w\n', 'work');
  git(repo, 'checkout', '-q', 'main');
  assert.equal(reg.linkBranch(p, tk.id, 'feat/n').seenUnmerged, true);
});

test('own work, known limit: a branch stacked on a feature branch counts the parent\'s commits as its own', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  git(repo, 'checkout', '-q', '-b', 'feat/parent');
  commitFile(repo, 'p.txt', 'p\n', 'parent work');
  git(repo, 'checkout', '-q', '-b', 'feat/child');                   // no commits of its own
  git(repo, 'checkout', '-q', 'main');
  reg.linkBranch(p, tk.id, 'feat/child');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'm', 'feat/parent');
  // documents the limitation (the reason text tells users stacked branches need --confirm-merged): this is NOT solved
  assert.equal(reg.verify(p, tk.id).task.status, 'MERGED');
});

test('lock litter: old .lock.dead-* and .lock.break directories are removed when a lock is taken', (t) => {
  const { reg, project, home } = mkRegistry(t);
  const dir = join(home, project.id);
  const old = new Date(Date.now() - 60_000);
  for (const n of ['.lock.dead-1-abc', '.lock.break']) { mkdirSync(join(dir, n)); utimesSync(join(dir, n), old, old); }
  mkdirSync(join(dir, '.lock.dead-2-fresh'));
  reg.newTask(project.id, { title: 'x' });
  assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('.lock.')), ['.lock.dead-2-fresh']);
});

test('Handler decision: verify may move ACTIVE straight to MERGED when Git confirms', (t) => {
  const { reg, repo, project } = mkRegistry(t);
  const p = project.id, tk = task(reg, p);
  git(repo, 'checkout', '-q', '-b', 'feat/DEM-001-x');
  reg.linkBranch(p, tk.id, 'feat/DEM-001-x');
  commitFile(repo, 'x.txt', 'x\n', 'work');
  const first = reg.verify(p, tk.id);
  assert.equal(first.outcome, 'unmerged', `verify said ${first.outcome}: ${JSON.stringify(first.results ?? first.reason ?? null)}`);
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'm', 'feat/DEM-001-x');
  assert.equal(reg.getTask(p, tk.id).status, 'ACTIVE');
  const r = reg.verify(p, tk.id);
  assert.deepEqual([r.outcome, r.task.status, r.task.history.at(-1).from], ['merged', 'MERGED', 'ACTIVE']);
});
