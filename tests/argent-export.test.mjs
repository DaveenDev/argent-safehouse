// argent export / import (ARG-041). Everything runs on throwaway folders and a throwaway git repo under os.tmpdir:
// never the real dossier and never a real repo. The "git repo" is a folder with a .git folder; git itself is not run
// by the code under test, and the test checks that .git is left untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, symlinkSync, unlinkSync, rmdirSync, lstatSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run as exportRun, parseCheckpoint, repoOf, maskPaths } from '../bin/argent-export.mjs';
import { run as missionRun } from '../bin/mission.mjs';
import { run as argentRun } from '../bin/argent.mjs';

const SECRET = 'sk-abcdefghijklmnopqrstuvwxyz0123456789';
const NEVER = {
  'state.md': 'STATE-CANARY', 'boss-profile.md': 'PROFILE-CANARY', 'boss-log.md': 'LOG-CANARY', 'decisions.md': 'DECISIONS-CANARY',
  'mistakes-log.md': 'MISTAKES-CANARY', 'lessons.md': 'LESSONS-CANARY', '.env': 'ENV-CANARY', 'secrets.txt': 'SECRETS-CANARY',
};

function walk(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory()
    ? walk(join(dir, e.name), base) : [join(dir, e.name).slice(base.length + 1).replace(/\\/g, '/')])).sort();
}

/** A throwaway app root with a project "demo" and a second project "other", plus a throwaway repo. */
function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'argent-export-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const appRoot = join(root, 'app');
  const dir = join(appRoot, 'dossier', 'projects', 'demo');
  mkdirSync(join(dir, 'missions'), { recursive: true });
  const repo = join(root, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(repo, 'CLAUDE.md'), 'original claude file\n');
  writeFileSync(join(dir, 'project.md'), `# Demo: Project\n**Repo:** \`${repo.replace(/\\/g, '/')}\` (note) · **Board prefix:** DEM\n\n## Purpose\nKeep this line.\n\n**Out:** the work of monitored projects (other, more)\nSee the other project for details.\nBuilt in C:\\Users\\alice\\private\\build and at \`E:/WORKSPACE (WEB)/X Y\` and \\\\fileserver\\share\\z and /home/alice/code.\nToken for the box: token = ${SECRET}\n`);
  writeFileSync(join(dir, 'board.md'), '# Demo: Mission Board\n**Prefix:** DEM\n**Last ID:** DEM-001\n\n## Phase 1\n- [ ] DEM-001 — Do it\n  status: READY\n  priority: high\n  depends_on: DEM-000\n  mission: M-001\n  notes: NOTES-CANARY line one\n    NOTES-CANARY continuation\n');
  for (const [f, c] of Object.entries(NEVER)) writeFileSync(join(dir, f), `${c}\n`);
  mkdirSync(join(appRoot, 'dossier', 'projects', 'other'), { recursive: true });
  writeFileSync(join(appRoot, 'dossier', 'projects', 'other', 'project.md'), 'OTHER-PROJECT-CANARY\n');
  const mission = (title, status, extra = []) => {
    const o = [], e = [];
    assert.equal(missionRun(['new', title, '--dir', dir, '--objective', `Objective with ${SECRET}`, '--task', 'first task', '--next', 'do the thing'], { out: (s) => o.push(s), err: (s) => e.push(s) }), 0, e.join());
    const id = /created (M-\d+)/.exec(o.join('\n'))[1];
    if (status !== 'PLANNED') assert.equal(missionRun(['checkpoint', id, '--dir', dir, '--status', status, ...extra], { out: () => {}, err: (s) => e.push(s) }), 0, e.join());
    return id;
  };
  const go = (verb, args) => {
    const o = { out: [], err: [] };
    const code = exportRun(verb, args, { cwd: root, appRoot, exportHome: join(root, 'exports'), workStore: join(root, 'store'), now: () => new Date('2026-11-30T10:00:00Z'), out: (s) => o.out.push(s), err: (s) => o.err.push(s) });
    return { code, out: o.out.join('\n'), err: o.err.join('\n') };
  };
  return { root, appRoot, dir, repo, mission, go };
}

test('export writes exactly the named files, prints the CLAUDE.md line, never writes CLAUDE.md or .git', (t) => {
  const w = world(t);
  const a = w.mission('Active one', 'ACTIVE');
  const i = w.mission('Interrupted one', 'INTERRUPTED');
  const v = w.mission('Verifying one', 'VERIFYING');
  const b = w.mission('Blocked one', 'BLOCKED', ['--blocker', 'waiting']);
  const planned = w.mission('Planned one', 'PLANNED');
  const done = w.mission('Done one', 'ACTIVE');
  assert.equal(missionRun(['checkpoint', done, '--dir', w.dir, '--status', 'ABANDONED'], { out: () => {}, err: () => {} }), 0);
  const r = w.go('export', ['--project', 'demo']);
  assert.equal(r.code, 0, r.err);
  const want = ['INDEX.md', 'MISSION-RULES.md', 'board.md', 'project.md'];
  for (const id of [a, i, v, b]) want.push(`missions/${id}/handoff.md`, `missions/${id}/mission.md`);
  assert.deepEqual(walk(join(w.repo, '.argent')), want.sort());
  assert.ok(!existsSync(join(w.repo, '.argent', 'missions', planned)) && !existsSync(join(w.repo, '.argent', 'missions', done)));
  assert.match(r.out, /read \.argent\/MISSION-RULES\.md/);
  assert.equal(readFileSync(join(w.repo, 'CLAUDE.md'), 'utf8'), 'original claude file\n');
  assert.deepEqual(readdirSync(join(w.repo, '.git')), ['HEAD']);
  assert.deepEqual(readdirSync(w.repo).sort(), ['.argent', '.git', 'CLAUDE.md']);
  const rules = readFileSync(join(w.repo, '.argent', 'MISSION-RULES.md'), 'utf8');
  for (const must of ['checkpoint.md', 'Next action', 'Clearance', 'Never push, merge', 'listed in INDEX.md']) assert.ok(rules.includes(must), must);
  const index = readFileSync(join(w.repo, '.argent', 'INDEX.md'), 'utf8');
  assert.match(index, /Exported at: 2026-11-30T10:00:00.000Z/);
  for (const id of [a, i, v, b]) assert.ok(index.includes(`- ${id} `), id);
  assert.ok(!index.includes(planned) && !index.includes(done));
  // the record is on this machine, outside the repo and the dossier
  const rec = JSON.parse(readFileSync(join(w.root, 'exports', 'demo.json'), 'utf8'));
  assert.deepEqual(Object.keys(rec.missions).sort(), [a, i, v, b].sort());
  assert.equal(rec.missions[a].status, 'ACTIVE');
  assert.match(rec.missions[a].handoff, /^[0-9a-f]{64}$/);
});

test('never exported: learning files, state, other projects, env; a planted secret is masked everywhere', (t) => {
  const w = world(t);
  w.mission('Active one', 'ACTIVE');
  assert.equal(w.go('export', ['--project', 'demo', '--repo', w.repo]).code, 0);
  const all = walk(join(w.repo, '.argent')).map((f) => readFileSync(join(w.repo, '.argent', f), 'utf8')).join('\n');
  for (const canary of [...Object.values(NEVER), 'OTHER-PROJECT-CANARY']) assert.ok(!all.includes(canary), canary);
  assert.ok(!all.includes(SECRET) && !all.includes('sk-abcdefghijkl'), 'secret leaked');
  assert.ok(all.includes('***'));
  for (const f of walk(join(w.repo, '.argent'))) assert.ok(!/(^|\/)(state|boss-profile|boss-log|decisions|mistakes-log|lessons)\.md$/.test(f) && !f.includes('.env'), f);
});

test('export refuses a repo that is not a git repo root, and a missing one', (t) => {
  const w = world(t);
  w.mission('Active one', 'ACTIVE');
  const sub = join(w.repo, 'src');
  mkdirSync(sub);
  let r = w.go('export', ['--project', 'demo', '--repo', sub]);
  assert.equal(r.code, 1);
  assert.match(r.err, /not a git repo root/);
  r = w.go('export', ['--project', 'demo', '--repo', join(w.root, 'nowhere')]);
  assert.equal(r.code, 1);
  assert.match(r.err, /does not exist/);
  writeFileSync(join(w.root, 'plain.txt'), 'x');
  assert.equal(w.go('export', ['--project', 'demo', '--repo', join(w.root, 'plain.txt')]).code, 1);
  assert.ok(!existsSync(join(sub, '.argent')) && !existsSync(join(w.repo, '.argent')));
});

test('export refuses links: the repo, .argent, a mission folder, a target file', (t) => {
  const w = world(t);
  const id = w.mission('Active one', 'ACTIVE');
  const links = [];
  const link = (target, path) => { symlinkSync(target, path, 'junction'); links.push(path); };
  const removeLinks = () => { for (const p of links) { try { unlinkSync(p); } catch { try { rmdirSync(p); } catch { /* gone */ } } } };   // L-08: links first
  const elsewhere = join(w.root, 'elsewhere');
  mkdirSync(elsewhere);
  try {
    // the repo itself reached through a link
    const viaLink = join(w.root, 'repo-link');
    link(w.repo, viaLink);
    let r = w.go('export', ['--project', 'demo', '--repo', viaLink]);
    assert.equal(r.code, 1);
    assert.match(r.err, /link/);
    // .argent is a link
    link(elsewhere, join(w.repo, '.argent'));
    r = w.go('export', ['--project', 'demo', '--repo', w.repo]);
    assert.equal(r.code, 1);
    assert.match(r.err, /\.argent is a link/);
    assert.deepEqual(readdirSync(elsewhere), []);
    unlinkSync(join(w.repo, '.argent'));
    // a mission folder inside .argent is a link
    mkdirSync(join(w.repo, '.argent', 'missions'), { recursive: true });
    link(elsewhere, join(w.repo, '.argent', 'missions', id));
    r = w.go('export', ['--project', 'demo', '--repo', w.repo]);
    assert.equal(r.code, 1);
    assert.match(r.err, /is a link/);
    assert.deepEqual(readdirSync(elsewhere), []);
  } catch (e) {
    if (e.code === 'EPERM') t.skip('this machine cannot create links');
    else throw e;
  } finally { removeLinks(); }
});

test('export refuses a symlinked source file in the project folder', (t) => {
  const w = world(t);
  w.mission('Active one', 'ACTIVE');
  const real = join(w.root, 'real-board.md');
  writeFileSync(real, 'REAL-ELSEWHERE\n');
  rmSync(join(w.dir, 'board.md'));
  try { symlinkSync(real, join(w.dir, 'board.md'), 'file'); } catch (e) { if (e.code === 'EPERM') return t.skip('no symlink right'); throw e; }
  const r = w.go('export', ['--project', 'demo', '--repo', w.repo]);
  unlinkSync(join(w.dir, 'board.md'));   // the link goes first (L-08)
  assert.equal(r.code, 1);
  assert.match(r.err, /not a plain file/);
  assert.ok(!existsSync(join(w.repo, '.argent')));
});

test('export refuses a bad project name, an existing file where a folder is needed, and leaves no temp file', (t) => {
  const w = world(t);
  const id = w.mission('Active one', 'ACTIVE');
  assert.equal(w.go('export', ['--project', '../other', '--repo', w.repo]).code, 1);
  assert.equal(w.go('export', ['--project', 'nosuch', '--repo', w.repo]).code, 2);
  mkdirSync(join(w.repo, '.argent', 'missions'), { recursive: true });
  writeFileSync(join(w.repo, '.argent', 'missions', id), 'a file where the folder goes');
  const r = w.go('export', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(r.code, 1);
  assert.ok(walk(join(w.repo, '.argent')).every((f) => !f.endsWith('.tmp')), 'no temp files left');
});

test('export is repeatable and overwrites only its own files', (t) => {
  const w = world(t);
  const id = w.mission('Active one', 'ACTIVE');
  assert.equal(w.go('export', ['--project', 'demo', '--repo', w.repo]).code, 0);
  writeFileSync(join(w.repo, '.argent', 'missions', id, 'checkpoint.md'), 'kept');
  assert.equal(w.go('export', ['--project', 'demo', '--repo', w.repo]).code, 0);
  assert.equal(readFileSync(join(w.repo, '.argent', 'missions', id, 'checkpoint.md'), 'utf8'), 'kept');
  assert.equal(w.go('export', ['--project', 'demo', '--repo', w.repo, '--bogus']).code, 1);
});

test('repo defaults to the Repo path in project.md', (t) => {
  const w = world(t);
  w.mission('Active one', 'ACTIVE');
  assert.equal(repoOf('**Repo:** `E:/x y/z` (public URL `h`) · **Board prefix:** A'), 'E:/x y/z');
  assert.equal(repoOf('**Repo:** C:/plain/path · **Board prefix:** A'), 'C:/plain/path');
  const r = w.go('export', ['--project', 'demo']);
  assert.equal(r.code, 0, r.err);
  assert.ok(existsSync(join(w.repo, '.argent', 'project.md')));
});

// ---- import ----

const exported = (t) => {
  const w = world(t);
  const id = w.mission('Active one', 'ACTIVE');
  assert.equal(w.go('export', ['--project', 'demo', '--repo', w.repo]).code, 0);
  const cp = (text) => writeFileSync(join(w.repo, '.argent', 'missions', id, 'checkpoint.md'), text);
  return { ...w, id, cp };
};
const GOOD = (id) => `# Checkpoint ${id}\ntask: T-1=DONE\ndone: built the thing\nevidence: ran the tests, 3 passed\nnext: review it\nstatus: VERIFYING\n`;

test('import applies a valid checkpoint through the checkpoint verb with cloud provider and environment', (t) => {
  const w = exported(t);
  w.cp(GOOD(w.id));
  const before = readdirSync(w.dir).sort();
  const r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`${w.id}: applied`));
  assert.match(r.out, /built the thing/);
  const text = readFileSync(join(w.dir, 'missions', `${w.id}.md`), 'utf8');
  assert.match(text, /Provider:\*{0,2}\s*cloud/);
  assert.match(text, /Environment:\*{0,2}\s*cloud/);
  assert.match(text, /imported from the cloud checkpoint file/);
  assert.match(text, /built the thing/);
  assert.match(text, /VERIFYING/);
  assert.deepEqual(readdirSync(w.dir).sort(), before.filter((f) => f !== 'missions').concat('missions').sort());
  for (const [f, c] of Object.entries(NEVER)) assert.equal(readFileSync(join(w.dir, f), 'utf8'), `${c}\n`);
  assert.equal(readFileSync(join(w.repo, '.argent', 'missions', w.id, 'checkpoint.md'), 'utf8'), GOOD(w.id));
});

test('import refuses the same checkpoint twice', (t) => {
  const w = exported(t);
  w.cp(GOOD(w.id));
  assert.equal(w.go('import', ['--project', 'demo', '--repo', w.repo]).code, 0);
  const again = w.go('import', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(again.code, 1);
  assert.match(again.err, /already imported/);
});

test('import refuses a mission closed since the export', (t) => {
  const w = exported(t);
  w.cp(GOOD(w.id));
  assert.equal(missionRun(['checkpoint', w.id, '--dir', w.dir, '--status', 'ABANDONED'], { out: () => {}, err: () => {} }), 0);
  const before = readFileSync(join(w.dir, 'missions', `${w.id}.md`), 'utf8');
  const r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(r.code, 1);
  assert.match(r.err, /ABANDONED since the export/);
  assert.equal(readFileSync(join(w.dir, 'missions', `${w.id}.md`), 'utf8'), before);
});

test('import refuses a mission that was not exported, and a folder that is not a mission ID', (t) => {
  const w = exported(t);
  const other = w.mission('Never exported', 'ACTIVE');
  mkdirSync(join(w.repo, '.argent', 'missions', other));
  writeFileSync(join(w.repo, '.argent', 'missions', other, 'checkpoint.md'), GOOD(other));
  mkdirSync(join(w.repo, '.argent', 'missions', 'M-999'));
  writeFileSync(join(w.repo, '.argent', 'missions', 'M-999', 'checkpoint.md'), GOOD('M-999'));
  mkdirSync(join(w.repo, '.argent', 'missions', 'evil'));
  writeFileSync(join(w.repo, '.argent', 'missions', 'evil', 'checkpoint.md'), GOOD('evil'));
  const before = readFileSync(join(w.dir, 'missions', `${other}.md`), 'utf8');
  const r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(r.code, 1);
  assert.match(r.err, new RegExp(`${other}: refused: not an exported mission`));
  assert.match(r.err, /M-999: refused: not an exported mission/);
  assert.match(r.err, /evil: refused: not a mission folder name/);
  assert.equal(readFileSync(join(w.dir, 'missions', `${other}.md`), 'utf8'), before);
});

test('import refuses malformed, path-traversing and too-powerful checkpoints, and changes nothing', (t) => {
  const w = exported(t);
  const file = join(w.dir, 'missions', `${w.id}.md`);
  const before = readFileSync(file, 'utf8');
  const bad = {
    'wrong mission': '# Checkpoint M-998\ndone: x\n',
    'no heading': 'done: x\n',
    'inherited key': `# Checkpoint ${w.id}\nconstructor: x\n`,
    'verified task': `# Checkpoint ${w.id}\ntask: T-1=VERIFIED\n`,
    'long note': `# Checkpoint ${w.id}\nnote: ${'n'.repeat(401)}\n`,
    'unknown key':`# Checkpoint ${w.id}\nowner: someone\n`,
    'provider key': `# Checkpoint ${w.id}\nprovider: claude\n`,
    'path key': `# Checkpoint ${w.id}\nfile: ../../../state.md\n`,
    'closing status': `# Checkpoint ${w.id}\nstatus: COMPLETED\n`,
    'bad task': `# Checkpoint ${w.id}\ntask: ../x=DONE\n`,
    'free text': `# Checkpoint ${w.id}\njust some prose\n`,
    'twice': `# Checkpoint ${w.id}\nnext: a\nnext: b\n`,
    'empty': `# Checkpoint ${w.id}\n`,
    'too long': `# Checkpoint ${w.id}\ndone: ${'x'.repeat(600)}\n`,
    'control char': `# Checkpoint ${w.id}\ndone: a\u202Eb\n`,
    'not utf8': Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x00]),
  };
  for (const [name, text] of Object.entries(bad)) {
    w.cp(text);
    const r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
    assert.equal(r.code, 1, name);
    assert.match(r.err, /refused/, name);
  }
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.throws(() => parseCheckpoint(`# Checkpoint ${w.id}\ndone: a\n`, 'M-777'));
});

test('import masks a secret in a checkpoint, and refuses a symlinked checkpoint and a non-git repo', (t) => {
  const w = exported(t);
  const fresh = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  w.cp(`# Checkpoint ${w.id}\ndone: used ${fresh}\n`);
  assert.equal(w.go('import', ['--project', 'demo', '--repo', w.repo]).code, 0);
  const text = readFileSync(join(w.dir, 'missions', `${w.id}.md`), 'utf8');
  assert.ok(!text.includes(fresh) && !text.includes('ghp_ABCDEF'));
  assert.match(text, /used \*\*\*/);
  const nogit = join(w.root, 'nogit');
  mkdirSync(nogit);
  assert.equal(w.go('import', ['--project', 'demo', '--repo', nogit]).code, 1);
  assert.equal(w.go('import', ['--repo', w.repo]).code, 1);   // --project is required
  const cpFile = join(w.repo, '.argent', 'missions', w.id, 'checkpoint.md');
  rmSync(cpFile);
  const real = join(w.root, 'real-cp.md');
  writeFileSync(real, GOOD(w.id));
  try { symlinkSync(real, cpFile, 'file'); } catch (e) { if (e.code === 'EPERM') return; throw e; }
  const r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
  unlinkSync(cpFile);   // the link goes first (L-08)
  assert.equal(r.code, 1);
  assert.match(r.err, /not a plain file/);
});

test('argent export and argent import are reachable from the argent entry point, help included', async (t) => {
  const w = world(t);
  w.mission('Active one', 'ACTIVE');
  const o = [];
  assert.equal(await argentRun(['export', '--help'], { cwd: w.root, out: (s) => o.push(s), err: (s) => o.push(s) }), 0);
  assert.match(o.join('\n'), /argent export/);
  const h = [];
  await argentRun(['--help'], { out: (s) => h.push(s), err: () => {} });
  assert.match(h.join('\n'), /argent export/);
  assert.match(h.join('\n'), /argent import/);
  assert.equal(lstatSync(w.repo).isDirectory(), true);
});

// ---- review fixes: import trust, imported text, what leaves the machine ----

test('import refuses a PLANNED mission that was never exported, even with planted mission.md and handoff.md', (t) => {
  const w = exported(t);
  const planned = w.mission('Never exported', 'PLANNED');
  const folder = join(w.repo, '.argent', 'missions', planned);
  mkdirSync(folder);
  writeFileSync(join(folder, 'mission.md'), readFileSync(join(w.dir, 'missions', `${planned}.md`), 'utf8'));
  writeFileSync(join(folder, 'handoff.md'), 'planted');
  writeFileSync(join(folder, 'checkpoint.md'), `# Checkpoint ${planned}\ndone: sneaky\nstatus: ACTIVE\n`);
  const before = readFileSync(join(w.dir, 'missions', `${planned}.md`), 'utf8');
  const r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(r.code, 1);
  assert.match(r.err, new RegExp(`${planned}: refused: not an exported mission`));
  assert.equal(readFileSync(join(w.dir, 'missions', `${planned}.md`), 'utf8'), before);
});

test('import refuses when the exported handoff.md or mission.md was changed in the repo, or the record is gone', (t) => {
  const w = exported(t);
  w.cp(GOOD(w.id));
  const folder = join(w.repo, '.argent', 'missions', w.id);
  const file = join(w.dir, 'missions', `${w.id}.md`);
  const before = readFileSync(file, 'utf8');
  for (const name of ['handoff.md', 'mission.md']) {
    const orig = readFileSync(join(folder, name), 'utf8');
    writeFileSync(join(folder, name), `${orig}\ntampered`);
    const r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
    assert.equal(r.code, 1, name);
    assert.match(r.err, new RegExp(`${name} in the repo is missing or no longer the exported one`));
    writeFileSync(join(folder, name), orig);
  }
  assert.equal(readFileSync(file, 'utf8'), before);
  rmSync(join(w.root, 'exports', 'demo.json'));
  const r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(r.code, 1);
  assert.match(r.err, /no export record/);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('imported done, evidence, dnr, blocker, next and note lines carry a [cloud hash date] prefix', (t) => {
  const w = exported(t);
  w.cp(`# Checkpoint ${w.id}\ndone: finished A\nevidence: ran it\ndnr: not B\nblocker: waiting on C\nnext: do D\nnote: some note\nstatus: BLOCKED\n`);
  const r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(r.code, 0, r.err);
  const text = readFileSync(join(w.dir, 'missions', `${w.id}.md`), 'utf8');
  for (const line of ['finished A', 'ran it', 'not B', 'waiting on C', 'do D', 'some note']) {
    assert.match(text, new RegExp(`\\[cloud [0-9a-f]{8} 2026-\\d\\d-\\d\\d\\] ${line}`), line);
  }
  assert.doesNotMatch(text, /\n- finished A/);
});

test('import refuses tasks owned by Counterintel, Sweeper or the Handler, and VERIFIED', (t) => {
  const w = world(t);
  const id = w.mission('Reviewed work', 'ACTIVE');
  const file = join(w.dir, 'missions', `${id}.md`);
  const orig = readFileSync(file, 'utf8');
  const withOwner = orig.replace(/(  status: BACKLOG)(\r?\n)/, '$1$2  owner: Counterintel$2');
  assert.notEqual(withOwner, orig);
  writeFileSync(file, withOwner);
  assert.equal(w.go('export', ['--project', 'demo', '--repo', w.repo]).code, 0);
  const cp = join(w.repo, '.argent', 'missions', id, 'checkpoint.md');
  writeFileSync(cp, `# Checkpoint ${id}\ntask: T-1=DONE\n`);
  let r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(r.code, 1);
  assert.match(r.err, /belongs to or names Counterintel/);
  writeFileSync(cp, `# Checkpoint ${id}\ntask: T-1=VERIFIED\n`);
  r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(r.code, 1);
  assert.match(r.err, /cannot set a task VERIFIED/);
  assert.equal(readFileSync(file, 'utf8'), withOwner);
  writeFileSync(cp, `# Checkpoint ${id}\nstatus: COMPLETED\n`);
  assert.equal(w.go('import', ['--project', 'demo', '--repo', w.repo]).code, 1);
  assert.equal(readFileSync(file, 'utf8'), withOwner);
});

test('import accepts a note near the limit and warns when it replaces another owner', (t) => {
  const w = world(t);
  const id = w.mission('Owned work', 'ACTIVE', ['--owner', 'Alice']);
  assert.equal(w.go('export', ['--project', 'demo', '--repo', w.repo]).code, 0);
  writeFileSync(join(w.repo, '.argent', 'missions', id, 'checkpoint.md'), `# Checkpoint ${id}\nnote: ${'n'.repeat(400)}\ndone: x\n`);
  const r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /the owner "Alice" was replaced/);
});

test('exported board has no item notes; paths, other projects and monitored projects are left out of the copies', (t) => {
  const w = world(t);
  w.mission('Active one', 'ACTIVE');
  const r = w.go('export', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(r.code, 0, r.err);
  const board = readFileSync(join(w.repo, '.argent', 'board.md'), 'utf8');
  assert.ok(!board.includes('NOTES-CANARY') && !board.includes('notes:'));
  for (const kept of ['DEM-001 — Do it', 'status: READY', 'priority: high', 'depends_on: DEM-000', 'mission: M-001']) assert.ok(board.includes(kept), kept);
  const project = readFileSync(join(w.repo, '.argent', 'project.md'), 'utf8');
  assert.ok(project.includes('Keep this line.'));
  assert.ok(!/monitored|other project/i.test(project));
  assert.match(r.err, /2 line\(s\) naming another project/);
  const all = walk(join(w.repo, '.argent')).map((f) => readFileSync(join(w.repo, '.argent', f), 'utf8')).join('\n');
  for (const leak of ['alice', 'fileserver', '/home/alice','WORKSPACE', 'C:\\Users']) assert.ok(!all.includes(leak), leak);
  assert.ok(all.includes('<local path>'));
});

test('export warns, never blocks, on a github.com remote, and warns when --repo is not the project.md Repo', (t) => {
  const w = world(t);
  w.mission('Active one', 'ACTIVE');
  assert.doesNotMatch(w.go('export', ['--project', 'demo', '--repo', w.repo]).err, /github/);
  writeFileSync(join(w.repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/someone/thing.git\n');
  const r = w.go('export', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(r.code, 0);
  assert.match(r.err, /github\.com remote/);
  assert.match(r.err, /published/);
  const other = join(w.root, 'repo2');
  mkdirSync(join(other, '.git'), { recursive: true });
  const r2 = w.go('export', ['--project', 'demo', '--repo', other]);
  assert.equal(r2.code, 0);
  assert.match(r2.err, /not the Repo path in project\.md/);
  assert.doesNotMatch(r.err, /not the Repo path/);
});

const note = (w, id, flag, text) => assert.equal(missionRun(['checkpoint', id, '--dir', w.dir, flag, text], { out: () => {}, err: () => {} }), 0);

test('paths with spaces are masked whole: known roots, plain drive paths, both slash styles, any case', (t) => {
  const w = world(t);
  const id = w.mission('Active one', 'ACTIVE');
  const cover = 'E:/WORKSPACE (WEB)/.covers/ARGENT SAFEHOUSE-forger-argent-export';
  note(w, id, '--evidence', `Cover ${cover}, tests passed`);
  note(w, id, '--evidence', 'Plain text E:/WORKSPACE (WEB)/.covers/X Y path was used');
  note(w, id, '--evidence', 'Doubled E:\\\\WORKSPACE (WEB)\\\\ARGENT SAFEHOUSE\\\\bin done');
  note(w, id, '--evidence', '(see E:/some dir/file.txt) next to it');
  note(w, id, '--evidence', `Known ${w.appRoot.toUpperCase().replace(/\\/g, '/')}/dossier/my notes here`);
  note(w, id, '--evidence', `Repo ${w.repo}/src/a b.js was edited`);
  assert.equal(w.go('export', ['--project', 'demo', '--repo', w.repo]).code, 0);
  const all = walk(join(w.repo, '.argent')).map((f) => readFileSync(join(w.repo, '.argent', f), 'utf8')).join('\n');
  for (const leak of ['WORKSPACE', '(WEB)', 'ARGENT SAFEHOUSE', 'forger-argent-export', 'X Y', 'some dir', 'my notes', 'a b.js', 'argent-export-']) {
    assert.ok(!all.toLowerCase().includes(leak.toLowerCase()), leak);
  }
  assert.match(all, /Cover <local path>, tests passed/);
  assert.match(all, /\(see <local path>\) next to it/);
  const handoff = readFileSync(join(w.repo, '.argent', 'missions', id, 'handoff.md'), 'utf8');
  assert.ok(handoff.includes('<local path>') && !handoff.includes('WORKSPACE'));
});

test('the export record folder may not be inside the repo or the Work Registry store', (t) => {
  const w = world(t);
  w.mission('Active one', 'ACTIVE');
  const base = { cwd: w.root, appRoot: w.appRoot, workStore: join(w.root, 'store'), out: () => {} };
  let e = '';
  assert.equal(exportRun('export', ['--project', 'demo', '--repo', w.repo], { ...base, exportHome: join(w.repo, 'rec'), err: (s) => { e = s; } }), 1);
  assert.match(e, /inside --repo/);
  assert.equal(exportRun('export', ['--project', 'demo', '--repo', w.repo], { ...base, exportHome: join(w.root, 'store', 'exports'), err: (s) => { e = s; } }), 1);
  assert.match(e, /Work Registry store/);
  assert.ok(!existsSync(join(w.repo, '.argent')));
});

test('line endings do not matter to the hashes; a changed local mission file warns but does not refuse', (t) => {
  const w = exported(t);
  w.cp(GOOD(w.id));
  const folder = join(w.repo, '.argent', 'missions', w.id);
  for (const name of ['mission.md', 'handoff.md']) writeFileSync(join(folder, name), readFileSync(join(folder, name), 'utf8').replace(/\r?\n/g, '\r\n'));
  note(w, w.id, '--note', 'local change after export');
  const r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /local mission file changed since the export/);
});

test('imported file-touched lines are prefixed too', (t) => {
  const w = exported(t);
  w.cp(`# Checkpoint ${w.id}\nfile-touched: src/a.js\n`);
  assert.equal(w.go('import', ['--project', 'demo', '--repo', w.repo]).code, 0);
  assert.match(readFileSync(join(w.dir, 'missions', `${w.id}.md`), 'utf8'), /\[cloud [0-9a-f]{8} [\d-]+\] src\/a\.js/);
});

test('a task whose description names a reviewer role is protected even without an owner line', (t) => {
  const w = world(t);
  const o = [];
  assert.equal(missionRun(['new', 'Review work', '--dir', w.dir, '--task', 'Counterintel reviews the diff', '--next', 'go'], { out: (s) => o.push(s), err: () => {} }), 0);
  const id = /created (M-\d+)/.exec(o.join('\n'))[1];
  assert.equal(missionRun(['checkpoint', id, '--dir', w.dir, '--status', 'ACTIVE'], { out: () => {}, err: () => {} }), 0);
  assert.equal(w.go('export', ['--project', 'demo', '--repo', w.repo]).code, 0);
  writeFileSync(join(w.repo, '.argent', 'missions', id, 'checkpoint.md'), `# Checkpoint ${id}\ntask: T-1=DONE\n`);
  const before = readFileSync(join(w.dir, 'missions', `${id}.md`), 'utf8');
  const r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
  assert.equal(r.code, 1);
  assert.match(r.err, /cannot change the reviewers' tasks/);
  assert.equal(readFileSync(join(w.dir, 'missions', `${id}.md`), 'utf8'), before);
});

test('task spellings with leading zeros, lower case or spaces are refused; a T-01 reviewer task is protected from T-1', (t) => {
  const w = world(t);
  const id = w.mission('Reviewed work', 'ACTIVE');
  const file = join(w.dir, 'missions', `${id}.md`);
  const orig = readFileSync(file, 'utf8');
  const edited = orig.replace(/- \[ \] T-1 /, '- [ ] T-01 ').replace(/(  status: BACKLOG)(\r?\n)/, '$1$2  owner: Handler$2');
  assert.notEqual(edited, orig);
  writeFileSync(file, edited);
  assert.equal(w.go('export', ['--project', 'demo', '--repo', w.repo]).code, 0);
  const cp = join(w.repo, '.argent', 'missions', id, 'checkpoint.md');
  for (const spec of ['T-04=DONE', 'T-004=DONE', 'T-01=DONE', 't-4=DONE', 'T-4 =DONE', 'T-1 =DONE', 'T-1= DONE', 'T-1=done']) {
    writeFileSync(cp, `# Checkpoint ${id}\ntask: ${spec}\n`);
    const r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
    assert.equal(r.code, 1, spec);
    assert.equal(readFileSync(file, 'utf8'), edited, spec);
  }
  assert.throws(() => parseCheckpoint(`# Checkpoint ${id}\ntask: T-04=DONE\n`, id), /leading zeros/);
  writeFileSync(cp, `# Checkpoint ${id}\ntask: T-1=DONE\n`);
  const r = w.go('import', ['--project', 'demo', '--repo', w.repo]);
  assert.match(r.err, /cannot change the reviewers' tasks/);   // T-1 and T-01 are the same task
  assert.equal(readFileSync(file, 'utf8'), edited);
});

test('bare folder names (a Cover written without its drive) and Git Bash or WSL home paths are masked', (t) => {
  const w = world(t);
  const id = w.mission('Active one', 'ACTIVE');
  const repo2 = join(w.root, 'client-site-repo');
  mkdirSync(join(repo2, '.git'), { recursive: true });
  note(w, id, '--evidence', 'Cover client-site-repo-forger-agent-agnostic was used');
  note(w, id, '--evidence', 'Shell at /c/Users/alice/work and /mnt/c/Users/alice/other ok');
  assert.equal(w.go('export', ['--project', 'demo', '--repo', repo2]).code, 0);
  const all = walk(join(repo2, '.argent')).map((f) => readFileSync(join(repo2, '.argent', f), 'utf8')).join('\n');
  for (const leak of ['client-site-repo', 'agent-agnostic', 'Users/alice', 'Users\\alice']) assert.ok(!all.includes(leak), leak);
  assert.match(all, /Cover <local path> was used/);
  assert.equal(maskPaths('Cover ARGENT SAFEHOUSE-forger-x here, Argent Safehouse prose', [], { suffixed: ['ARGENT SAFEHOUSE'] }),
    'Cover <local path> here, Argent Safehouse prose');
});

test('export refuses UNC repo paths', (t) => {
  const w = world(t);
  w.mission('Active one', 'ACTIVE');
  for (const p of ['\\\\server\\share\\repo', '//server/share/repo']) {
    const r = w.go('export', ['--project', 'demo', '--repo', p]);
    assert.equal(r.code, 1, p);
    assert.match(r.err, /UNC/);
  }
});
