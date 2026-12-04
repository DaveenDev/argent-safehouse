import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, statSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, MAX_FILE_BYTES } from '../bin/intelligence.mjs';
import { run as argentRun } from '../bin/argent.mjs';
import { parseBoard } from '../bin/board-lib.mjs';
import { parseMission } from '../bin/mission-lib.mjs';
import { intelligence, progress, velocity, overdueWork, recurringBlockers, missionActivity, leadingDate } from '../bin/intelligence-lib.mjs';

const NOW = Date.parse('2026-11-27T12:00:00Z');

const BOARD = [
  '# Demo: Mission Board', '**Prefix:** DEM', '**Last ID:** DEM-004', '',
  '## Phase 1 — First',
  '- [x] DEM-001 — Done this week', '  status: DONE', '  mission: M-001',
  '- [ ] DEM-002 — Stalled', '  status: IN_PROGRESS', '  mission: M-002',
  '- [ ] DEM-003 — Stuck', '  status: BLOCKED', '  notes: Waiting on the boss',
  '- [x] DEM-004 — Done undated', '  status: DONE', '',
].join('\n');

const mission = (id, status, updated, extra = '') => [
  `# ${id} — Title ${id}`, '', `**Status:** ${status}`, '**Project:** demo', '**Board items:** DEM-001',
  '**Owner:** Forger', `**Updated:** ${updated}`, '', '## Tasks', '- [x] T-1 — one', '  status: DONE', '',
  '## Blockers', extra ? `- ${extra}` : '(none)', '', '## Checkpoint log', `- ${updated} — DEM-001 DONE; status=COMPLETED`, '',
].join('\n');

function fixture(files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'intel-'));
  const dir = join(root, 'dossier', 'projects', 'demo');
  mkdirSync(join(dir, 'missions'), { recursive: true });
  writeFileSync(join(dir, 'board.md'), BOARD);
  writeFileSync(join(dir, 'missions', 'M-001.md'), mission('M-001', 'COMPLETED', '2026-11-26'));
  writeFileSync(join(dir, 'missions', 'M-002.md'), mission('M-002', 'ACTIVE', '2026-10-01'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return { root, dir };
}

function exec(argv, root, cwd = root) {
  const o = [], e = [];
  const code = run(argv, { cwd, appRoot: root, now: () => NOW, out: (s) => o.push(s), err: (s) => e.push(s) });
  return { code, out: o.join('\n'), err: e.join('\n') };
}

/** Name, size and mtime of every file under a folder, to prove nothing was written. */
function snapshot(dir) {
  const rows = [];
  const walk = (d) => { for (const f of readdirSync(d, { withFileTypes: true })) { const p = join(d, f.name); if (f.isDirectory()) walk(p); else rows.push(`${p}|${statSync(p).size}|${statSync(p).mtimeMs}`); } };
  walk(dir);
  return rows.sort();
}

test('plain report shows every section and the hand-counted numbers', () => {
  const { root } = fixture();
  const r = exec(['--project', 'demo'], root);
  assert.equal(r.code, 0, r.err);
  for (const h of ['Progress', 'Blocked', 'Overdue', 'Abandoned missions', 'Recurring blockers', 'Active agents', 'Mission history', 'Velocity']) assert.ok(r.out.includes(h), h);
  assert.match(r.out, /overall: 2\/4 done \(50%\)/);
  assert.match(r.out, /item DEM-003/);
  assert.match(r.out, /DEM-002 .* \(IN_PROGRESS, last activity 2026-10-01, 57 days\)/);
  assert.match(r.out, /M-002 .* \(stale, 57 days\)/);
  assert.match(r.out, /Forger: M-002/);
  assert.match(r.out, /done with no date: 1 of 2 done items/);
  assert.match(r.out, /week of 2026-11-23: 1/);
});

test('--json prints the raw result', () => {
  const { root } = fixture();
  const r = exec(['--project=DEMO', '--json'], root);
  assert.equal(r.code, 0);
  const j = JSON.parse(r.out);
  assert.equal(j.generatedAt, '2026-11-27T12:00:00.000Z');
  assert.equal(j.progress.project.done, 2);
  assert.equal(j.velocity.undated, 1);
  assert.deepEqual(j.overdue.unknownAge, []);
});

test('the project is found from the current folder name', () => {
  const { root } = fixture();
  const r = exec([], root, join(root, 'Demo'));
  assert.equal(r.code, 0, r.err);
});

test('argent intelligence runs through the main command', async () => {
  const { root } = fixture();
  const o = [];
  const code = await argentRun(['intelligence', 'help'], { cwd: root, out: (s) => o.push(s), err: () => {} });
  assert.equal(code, 0);
  assert.match(o.join('\n'), /argent intelligence/);
});

test('usage errors exit 1, a missing project exits 2', () => {
  const { root } = fixture();
  assert.equal(exec(['--bogus'], root).code, 1);
  assert.equal(exec(['--project'], root).code, 1);
  assert.equal(exec(['--project', 'a', '--project', 'b'], root).code, 1);
  assert.equal(exec(['--project', '../x'], root).code, 1);
  assert.equal(exec(['--project', ''], root).code, 1);
  const nf = exec(['--project', 'nope'], root);
  assert.equal(nf.code, 2);
  assert.match(nf.err, /no project "nope"/);
  assert.equal(exec([], root, join(root, 'elsewhere')).code, 2);
  assert.equal(exec(['help'], root).code, 0);
});

test('a project with no board.md exits 2', () => {
  const { root } = fixture();
  mkdirSync(join(root, 'dossier', 'projects', 'empty'));
  assert.equal(exec(['--project', 'empty'], root).code, 2);
});

test('no missions folder still reports the board', () => {
  const { root, dir } = fixture();
  rmSync(join(dir, 'missions'), { recursive: true });
  const r = exec(['--project', 'demo'], root);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /\(no missions\)/);
  assert.match(r.out, /age unknown \(no dated mission\): 1/);
});

test('an oversized mission file is skipped with a warning, an oversized board is an error', () => {
  const { root, dir } = fixture();
  writeFileSync(join(dir, 'missions', 'M-003.md'), 'x'.repeat(MAX_FILE_BYTES + 1));
  const r = exec(['--project', 'demo'], root);
  assert.equal(r.code, 0);
  assert.match(r.out, /M-003\.md skipped: larger than 256 KB/);
  assert.doesNotMatch(r.out, /\bM-003 /);
  writeFileSync(join(dir, 'board.md'), 'x'.repeat(MAX_FILE_BYTES + 1));
  const b = exec(['--project', 'demo'], root);
  assert.equal(b.code, 1);
  assert.match(b.err, /board\.md: larger than/);
});

test('binary or non-UTF-8 mission files, odd file names and a directory named like a mission are skipped', () => {
  const { root, dir } = fixture();
  writeFileSync(join(dir, 'missions', 'M-004.md'), Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x00]));
  writeFileSync(join(dir, 'missions', 'notes.md'), '# not a mission');
  writeFileSync(join(dir, 'missions', 'M-5.md'), '# too short an id');
  mkdirSync(join(dir, 'missions', 'M-006.md'));
  const r = exec(['--project', 'demo'], root);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /M-004\.md skipped: not UTF-8 text/);
  assert.match(r.out, /M-006\.md skipped: not a regular file/);
  assert.doesNotMatch(r.out, /notes\.md|M-5\.md/);
});

test('a symlinked mission file is not followed', (t) => {
  const { root, dir } = fixture();
  try { symlinkSync(join(dir, 'board.md'), join(dir, 'missions', 'M-007.md')); } catch { t.skip('symlinks not allowed here'); return; }
  const r = exec(['--project', 'demo'], root);
  assert.equal(r.code, 0);
  assert.match(r.out, /M-007\.md skipped: not a regular file/);
});

test('a symlinked or junctioned missions folder is not followed', (t) => {
  const { root, dir } = fixture();
  const real = join(root, 'elsewhere');
  mkdirSync(real);
  writeFileSync(join(real, 'M-009.md'), mission('M-009', 'ACTIVE', '2026-11-26'));
  rmSync(join(dir, 'missions'), { recursive: true });
  try { symlinkSync(real, join(dir, 'missions'), 'junction'); } catch { t.skip('links not allowed here'); return; }
  const r = exec(['--project', 'demo'], root);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /missions is a link or not a folder: skipped/);
  assert.ok(!r.out.includes('M-009'));
});

test('project errors keep their exit codes through the shared resolver: not found 2, bad name 1', () => {
  const { root } = fixture();
  assert.equal(exec(['--project', 'nope'], root).code, 2);
  assert.equal(exec(['--project', '../x'], root).code, 1);
  assert.equal(exec(['--project'], root).code, 1);
});

test('running the command writes nothing', () => {
  const { root } = fixture();
  const before = snapshot(root);
  exec(['--project', 'demo'], root);
  exec(['--project', 'demo', '--json'], root);
  exec(['--project', 'nope'], root);
  assert.deepEqual(snapshot(root), before);
});

test('a board with warnings shows them', () => {
  const { root, dir } = fixture();
  writeFileSync(join(dir, 'board.md'), BOARD + '\n- [ ] not an item line\n  status: NONSENSE\n');
  const r = exec(['--project', 'demo'], root);
  assert.equal(r.code, 0);
  assert.match(r.out, /overall: 2\/4 done/);
});

// Library edge cases.
test('lib: empty board and no missions give zeros, not errors', () => {
  const board = parseBoard('# Empty: Mission Board\n');
  const r = intelligence({ board, missions: [], now: NOW });
  assert.equal(r.progress.project.total, 0);
  assert.equal(r.progress.project.percent, 0);
  assert.equal(r.velocity.doneInWindow, 0);
  assert.deepEqual(r.missionHistory, []);
  assert.deepEqual(r.recurringBlockers, []);
});

test('lib: a phase of only cancelled items is 0 percent, not NaN', () => {
  const board = parseBoard('# X\n\n## Phase 1 — A\n- [ ] X-001 — gone\n  status: CANCELLED\n');
  const p = progress(board);
  assert.equal(p.phases[0].counted, 0);
  assert.equal(p.phases[0].percent, 0);
});

test('lib: bad dates and non-string input never throw or guess', () => {
  assert.equal(leadingDate('2026-13-45 nonsense'), null);
  assert.equal(leadingDate(undefined), null);
  assert.equal(leadingDate(''), null);
  const m = parseMission('# M-001 — T\n\n**Status:** ACTIVE\n**Updated:** soon\n');
  assert.equal(missionActivity(m), null);
});

test('lib: weeks=0 gives an empty window and a zero average', () => {
  const board = parseBoard('# X\n\n## Phase 1 — A\n- [x] X-001 — a\n  status: DONE\n');
  const v = velocity(board, [], NOW, { weeks: 0 });
  assert.deepEqual(v.weeks, []);
  assert.equal(v.perWeek, 0);
  assert.equal(v.undated, 1);
});

test('lib: an item pointing at a mission that does not exist is age unknown', () => {
  const board = parseBoard('# X\n\n## Phase 1 — A\n- [ ] X-001 — a\n  status: READY\n  mission: M-099\n');
  const o = overdueWork(board, [], NOW);
  assert.deepEqual(o.unknownAge, ['X-001']);
  assert.deepEqual(o.items, []);
});

test('lib: the same blocker on one mission twice is not recurring', () => {
  const m = parseMission('# M-001 — T\n\n**Status:** BLOCKED\n\n## Blockers\n- Waiting\n- waiting\n');
  assert.deepEqual(recurringBlockers(parseBoard('# X\n'), [m]), []);
});

test('lib: the report does not change its input', () => {
  const board = parseBoard(BOARD);
  const m = parseMission(mission('M-001', 'COMPLETED', '2026-11-26'));
  const a = JSON.stringify([board, m]);
  intelligence({ board, missions: [m], now: NOW });
  assert.equal(JSON.stringify([board, m]), a);
});
