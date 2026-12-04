// Live session folders mapped to registered projects: junctions, 8.3 short names, git worktrees (wire/work-registry.mjs projectForPath,
// wire/work-routes.mjs liveRegistered, ops-room/work-state.js unregisteredLive). Real temp repos; no Wire process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkRegistry, mkRepo, git, tmpDir } from './work-helpers.mjs';
import { realFolder, createWorkRegistry } from '../wire/work-registry.mjs';
import { createWorkRoutes } from '../wire/work-routes.mjs';
import { unregisteredLive } from '../ops-room/work-state.js';

/** A directory junction (no admin rights needed on Windows) or a symlink elsewhere; null when it cannot be made. */
function link(target, at) {
  try { symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir'); return at; } catch { return null; }
}

/** The 8.3 short form of a path on Windows, or null (not Windows, or short names are switched off). */
function shortName(p) {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync('cmd', ['/c', 'for %I in ("' + p + '") do @echo %~sI'], { encoding: 'utf8', windowsHide: true }).trim();
    return out && out.toLowerCase() !== p.toLowerCase() && !out.includes(' ') ? out : null;
  } catch { return null; }
}

test('projectForPath: a junction to the registered repo maps to the project', (t) => {
  const { reg, project, repo } = mkRegistry(t);
  const holder = tmpDir(t);
  const j = link(repo, join(holder, 'via link'));
  if (!j) return t.skip('cannot create a junction here');
  assert.equal(reg.projectForPath(j)?.id, project.id);
});

test('projectForPath: a junction from the registered side (project registered through a link) still matches the real folder', (t) => {
  const m2 = mkRegistry(t);
  const holder2 = tmpDir(t);
  const fresh = mkRepo(t);
  const j2 = link(fresh, join(holder2, 'entry2'));
  if (!j2) return t.skip('cannot create a junction here');
  const p = m2.reg.addProject({ name: 'Linked', repoPath: j2, prefix: 'LNK' });
  assert.equal(m2.reg.projectForPath(fresh)?.id, p.id);
});

test('projectForPath: an 8.3 short name resolves to the project (Windows only)', (t) => {
  const { reg, project, repo } = mkRegistry(t);
  const s = shortName(repo);
  if (!s) return t.skip('no 8.3 short names here');
  assert.equal(reg.projectForPath(s)?.id, project.id);
});

test('projectForPath: a git worktree of the registered repo, also through a junction, maps to the project', (t) => {
  const { reg, project, repo } = mkRegistry(t);
  const holder = tmpDir(t);
  const cover = join(holder, 'cover');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/live', cover);
  assert.equal(reg.projectForPath(cover)?.id, project.id);
  assert.equal(reg.projectForPath(join(cover))?.id, project.id);
  const j = link(cover, join(holder, 'cover link'));
  if (j) assert.equal(reg.projectForPath(j)?.id, project.id);
});

test('projectForPath: an unrelated repo, a plain folder, a missing folder and a network path stay unregistered', (t) => {
  const { reg } = mkRegistry(t);
  const other = mkRegistry(t).repo;
  assert.equal(reg.projectForPath(other), null);
  assert.equal(reg.projectForPath(tmpDir(t)), null);
  assert.equal(reg.projectForPath(join(tmpDir(t), 'missing')), null);
  assert.equal(realFolder('\\\\host\\share\\repo'), null);
  assert.equal(realFolder('relative/path'), null);
  assert.equal(realFolder(42), null);
});

test('projectForPath: a network path never reaches git (a stub that throws on any call is never called)', (t) => {
  const seen = [];
  const stub = new Proxy({}, { get: (_, name) => (cwd) => { seen.push([name, cwd]); throw new Error('git must not be called for a network path'); } });
  const reg = createWorkRegistry({ home: tmpDir(t), git: stub });
  for (const p of ['\\\\host\\share\\repo', '//host/share/repo', '\\\\?\\UNC\\host\\share', 42, undefined]) assert.equal(reg.projectForPath(p), null, String(p));
  assert.deepEqual(seen, []);
});

test('projectForPath: a spent deadline spawns no git (fail-soft), a registered folder still matches by its real path', (t) => {
  const { reg, project, repo } = mkRegistry(t);
  const cover = join(tmpDir(t), 'cover');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/late', cover);
  const spent = { deadlineAt: Date.now() - 1000 };
  assert.equal(reg.projectForPath(repo, spent)?.id, project.id);
  assert.equal(reg.projectForPath(cover, spent), null);                      // needs git, none was started
  assert.equal(reg.projectForPath(cover, { deadlineAt: Date.now() + 20000 })?.id, project.id);
});

function routes(reg, folders) {
  return createWorkRoutes({
    reg, checks: { originOk: () => true, sameOrigin: () => true, bossOk: () => true, hookOk: () => false },
    readJson: async () => ({}), send: (res, code, obj) => { res.out = { code, obj }; }, liveFolders: () => folders,
  });
}
const get = async (r, url) => { const res = {}; await r.handle({ method: 'GET', headers: {} }, res, url); return res.out; };

test('GET /work/projects: liveRegistered lists live folders that belong to a project, and only those', async (t) => {
  const { reg, project, repo } = mkRegistry(t);
  const holder = tmpDir(t);
  const cover = join(holder, 'cover');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/live2', cover);
  const plain = tmpDir(t);
  const j = link(repo, join(holder, 'via link'));
  const live = [cover, plain, '\\\\host\\share\\x', 17, cover, ...(j ? [j] : [])];
  const out = await get(routes(reg, live), '/work/projects');
  assert.equal(out.code, 200);
  const got = out.obj.liveRegistered;
  assert.deepEqual(got.map((x) => x.folder), [cover, ...(j ? [j] : [])]);
  assert.ok(got.every((x) => x.project === project.id));
  assert.deepEqual(Object.keys(got[0]).sort(), ['folder', 'project']);          // no real path, no repo path beyond what the page already holds
  assert.ok(!JSON.stringify(got).includes(repo), 'the main repo path is not echoed');
});

test('GET /work/projects: a throwing live-folder source or a bad registry answer fails soft', async (t) => {
  const { reg } = mkRegistry(t);
  const r = createWorkRoutes({
    reg, checks: { originOk: () => true, sameOrigin: () => true, bossOk: () => true, hookOk: () => false },
    readJson: async () => ({}), send: (res, code, obj) => { res.out = { code, obj }; }, liveFolders: () => { throw new Error('boom'); },
  });
  const out = await get(r, '/work/projects');
  assert.equal(out.code, 200);
  assert.deepEqual(out.obj.liveRegistered, []);
});

test('unregisteredLive: folders the Wire marked as covered are not offered for Register', () => {
  const reg = [{ repoPath: 'C:\\dev\\P' }];
  const covered = [{ folder: 'C:\\dev\\P-cover', project: 'p' }];
  assert.deepEqual(unregisteredLive(['C:\\dev\\P-cover', 'C:\\dev\\Q'], reg, covered).map((x) => x.folder), ['C:\\dev\\Q']);
  assert.deepEqual(unregisteredLive(['C:\\dev\\P-cover'], reg).map((x) => x.folder), ['C:\\dev\\P-cover']);   // without the Wire's answer: as before
  assert.deepEqual(unregisteredLive(['C:\\dev\\Q'], reg, 'junk').map((x) => x.folder), ['C:\\dev\\Q']);
});
