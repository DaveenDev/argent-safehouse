import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, writeBoardSafely } from '../bin/board.mjs';
import { run as argentRun } from '../bin/argent.mjs';

const EM = String.fromCharCode(0x2014);
const BOARD = [
  '# Test: Mission Board',
  '',
  '**Prefix:** ARG',
  '**Last ID:** ARG-004',
  '',
  `## Phase 1 ${EM} Build`,
  `- [x] ARG-001 ${EM} First thing`,
  '  status: DONE',
  '  priority: high',
  `- [ ] ARG-002 ${EM} Second thing`,
  '  status: READY',
  `- [ ] ARG-003 ${EM} Third thing`,
  '',
  `## Phase 2 ${EM} Upkeep`,
  `- [ ] ARG-004 ${EM} Fourth thing`,
  '  status: BACKLOG',
  '',
].join('\n');

function tempBoard(t, text = BOARD) {
  const dir = mkdtempSync(join(tmpdir(), 'argent-board-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'board.md');
  writeFileSync(file, text);
  return { dir, file };
}

function cli(argv, extra = {}) {
  const o = { out: [], err: [] };
  const code = run(argv, { out: (s) => o.out.push(s), err: (s) => o.err.push(s), ...extra });
  return { code, out: o.out.join('\n'), err: o.err.join('\n') };
}

const read = (f) => readFileSync(f, 'utf8');

test('show: phase headings and compact items, filters by phase and status', (t) => {
  const { file } = tempBoard(t);
  const r = cli(['show', '--file', file]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`Phase 1 ${EM} Build`));
  assert.match(r.out, new RegExp(`\\[x\\] ARG-001 ${EM} First thing  \\(DONE, high\\)`));
  assert.match(r.out, new RegExp(`\\[ \\] ARG-002 ${EM} Second thing  \\(READY\\)`));
  const p2 = cli(['show', '--phase', '2', '--file', file]);
  assert.doesNotMatch(p2.out, /ARG-001/);
  assert.match(p2.out, /ARG-004/);
  const ready = cli(['show', '--status', 'ready', '--file', file]);
  assert.match(ready.out, /ARG-002/);
  assert.doesNotMatch(ready.out, /ARG-001|ARG-003|ARG-004/);
});

test('show prints parse warnings at the end', (t) => {
  const { file } = tempBoard(t, BOARD.replace('  priority: high', '  owner: alice'));
  const r = cli(['show', '--file', file]);
  assert.equal(r.code, 0);
  assert.match(r.out.split('\n').at(-1), /unknown key "owner"/);
});

test('add-phase appends the next phase number', (t) => {
  const { file } = tempBoard(t);
  const r = cli(['add-phase', 'Polish', 'work', '--file', file]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Phase 3/);
  assert.match(read(file), new RegExp(`## Phase 3 ${EM} Polish work\\n$`));
});

test('add: new item with every flag, prints the new ID', (t) => {
  const { file } = tempBoard(t);
  const r = cli(['add', '1', 'Brand', 'new', 'item', '--priority', 'urgent', '--depends', 'ARG-002,ARG-003', '--parent', 'ARG-001', '--status', 'ready', '--note', 'why it matters', '--file', file]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /ARG-005/);
  const text = read(file);
  assert.match(text, /\*\*Last ID:\*\* ARG-005/);
  assert.ok(text.includes([`- [ ] ARG-003 ${EM} Third thing`, `- [ ] ARG-005 ${EM} Brand new item`, '  status: READY', '  priority: urgent',
    '  depends_on: ARG-002, ARG-003', '  parent: ARG-001', '  notes: why it matters', ''].join('\n')), text);
});

test('edit changes the title only', (t) => {
  const { file } = tempBoard(t);
  const r = cli(['edit', 'ARG-002', 'Renamed', 'thing', '--file', file]);
  assert.equal(r.code, 0, r.err);
  assert.equal(read(file), BOARD.replace(`ARG-002 ${EM} Second thing`, `ARG-002 ${EM} Renamed thing`));
});

test('move: to another phase at a 1-based position', (t) => {
  const { file } = tempBoard(t);
  const r = cli(['move', 'ARG-002', '--phase', '2', '--index', '1', '--file', file]);
  assert.equal(r.code, 0, r.err);
  const text = read(file);
  assert.ok(text.includes(`## Phase 2 ${EM} Upkeep\n- [ ] ARG-002 ${EM} Second thing\n  status: READY\n- [ ] ARG-004`), text);
  assert.equal(cli(['move', 'ARG-002', '--file', file]).code, 1, 'move needs --phase or --index');
});

test('status sets the status line and the checkbox', (t) => {
  const { file } = tempBoard(t);
  const r = cli(['status', 'ARG-004', 'in_progress', '--file', file]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /ARG-004.*IN_PROGRESS/);
  assert.match(read(file), /ARG-004 .* Fourth thing\n {2}status: IN_PROGRESS/);
  assert.equal(cli(['status', 'ARG-004', 'FINISHED', '--file', file]).code, 1);
});

test('done ticks the box and appends evidence as a note', (t) => {
  const { file } = tempBoard(t);
  const r = cli(['done', 'ARG-002', '--evidence', 'npm test 900/900', '--file', file]);
  assert.equal(r.code, 0, r.err);
  assert.ok(read(file).includes(`- [x] ARG-002 ${EM} Second thing\n  status: DONE\n  notes: npm test 900/900\n`));
});

test('reopen sets READY, records the reason and hints at follow-up', (t) => {
  const { file } = tempBoard(t);
  const r = cli(['reopen', 'ARG-001', '--reason', 'regressed', '--file', file]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /follow-up/);
  assert.ok(read(file).includes(`- [ ] ARG-001 ${EM} First thing\n  status: READY\n  priority: high\n  notes: reopened: regressed\n`));
});

test('priority sets the priority line', (t) => {
  const { file } = tempBoard(t);
  assert.equal(cli(['priority', 'ARG-003', 'LOW', '--file', file]).code, 0);
  assert.ok(read(file).includes(`ARG-003 ${EM} Third thing\n  priority: low\n`));
  assert.equal(cli(['priority', 'ARG-003', 'meh', '--file', file]).code, 1);
});

test('note appends to the notes line', (t) => {
  const { file } = tempBoard(t);
  assert.equal(cli(['note', 'ARG-004', 'first', 'note', '--file', file]).code, 0);
  assert.equal(cli(['note', 'ARG-004', 'second', '--file', file]).code, 0);
  assert.ok(read(file).includes('  status: BACKLOG\n  notes: first note; second\n'));
});

test('follow-up adds a new item with parent in the same phase', (t) => {
  const { file } = tempBoard(t);
  const r = cli(['follow-up', 'ARG-001', 'Fix', 'the', 'leftover', '--priority', 'high', '--file', file]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /ARG-005/);
  const text = read(file);
  assert.ok(text.includes(`- [ ] ARG-003 ${EM} Third thing\n- [ ] ARG-005 ${EM} Fix the leftover\n  priority: high\n  parent: ARG-001\n`), text);
  assert.ok(text.includes(`- [x] ARG-001 ${EM} First thing\n  status: DONE\n`), 'the old item stays DONE');
});

test('help lists every verb, exit 0', () => {
  const r = cli(['help']);
  assert.equal(r.code, 0);
  for (const v of ['show', 'add-phase', 'add', 'edit', 'move', 'status', 'done', 'reopen', 'priority', 'note', 'follow-up']) assert.match(r.out, new RegExp(`\\b${v}\\b`));
});

test('unknown verb is a usage error', (t) => {
  const { file } = tempBoard(t);
  const r = cli(['frobnicate', '--file', file]);
  assert.equal(r.code, 1);
  assert.match(r.err, /unknown verb/i);
});

test('unknown ID: exit 1, library message, no stack, file unchanged', (t) => {
  const { file } = tempBoard(t);
  const r = cli(['status', 'ARG-999', 'DONE', '--file', file]);
  assert.equal(r.code, 1);
  assert.match(r.err, /no item ARG-999/);
  assert.doesNotMatch(r.err, /at .*\.mjs/);
  assert.equal(read(file), BOARD);
});

test('missing board file is exit 2', (t) => {
  const { dir } = tempBoard(t);
  assert.equal(cli(['show', '--file', join(dir, 'nope.md')]).code, 2);
});

function appRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'argent-app-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'dossier', 'projects', 'argent-safehouse'), { recursive: true });
  writeFileSync(join(root, 'dossier', 'projects', 'argent-safehouse', 'board.md'), BOARD);
  mkdirSync(join(root, 'dossier', 'projects', 'no-board'), { recursive: true });
  mkdirSync(join(root, 'dossier', 'projects', 'other'), { recursive: true });
  writeFileSync(join(root, 'dossier', 'projects', 'other', 'board.md'), BOARD);
  return root;
}

test('--project: case-insensitive match; names with .. or separators are refused', (t) => {
  const root = appRoot(t);
  const ok = cli(['show', '--project', 'Argent-Safehouse'], { appRoot: root, cwd: root });
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /ARG-001/);
  for (const bad of ['..', '../argent-safehouse', 'a/b', 'a\\b']) {
    const r = cli(['show', '--project', bad], { appRoot: root, cwd: root });
    assert.equal(r.code, 1, bad);
    assert.match(r.err, /project name/i, bad);
  }
  const none = cli(['show', '--project', 'ghost'], { appRoot: root, cwd: root });
  assert.equal(none.code, 2);
  const noBoard = cli(['show', '--project', 'no-board'], { appRoot: root, cwd: root });
  assert.equal(noBoard.code, 2);
});

test('default project comes from the cwd folder name (spaces and dashes alike); none lists boards', (t) => {
  const root = appRoot(t);
  const r = cli(['show'], { appRoot: root, cwd: join('E:', 'DEV', 'ARGENT SAFEHOUSE') });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /ARG-001/);
  const none = cli(['show'], { appRoot: root, cwd: join('E:', 'DEV', 'unrelated') });
  assert.equal(none.code, 2);
  assert.match(none.err, /argent-safehouse/);
  assert.match(none.err, /other/);
  assert.doesNotMatch(none.err, /no-board/);
});

test('refuses to write when board.md changed while editing', (t) => {
  const { file, dir } = tempBoard(t);
  const r = cli(['status', 'ARG-004', 'READY', '--file', file], { beforeWrite: () => appendFileSync(file, 'hand edit\n') });
  assert.equal(r.code, 1);
  assert.match(r.err, /board\.md changed while editing, run again/);
  assert.equal(read(file), `${BOARD}hand edit\n`);
  assert.deepEqual(readdirSync(dir), ['board.md'], 'no temp file left behind');
});

test('a hand edit followed by a CLI edit loses nothing', (t) => {
  const { file } = tempBoard(t);
  assert.equal(cli(['add', '2', 'CLI item', '--file', file]).code, 0);
  const hand = read(file)
    .replace(`## Phase 2 ${EM} Upkeep\n`, `## Phase 2 ${EM} Upkeep\nA paragraph the boss wrote.\n\n`)
    .replace(`ARG-003 ${EM} Third thing`, `ARG-003 -  Third thing, renamed by hand   `)
    .replace('  status: BACKLOG\n', '  status: BACKLOG\n  owner: alice\n');
  writeFileSync(file, hand);
  assert.equal(cli(['status', 'ARG-005', 'READY', '--file', file]).code, 0);
  assert.equal(read(file), hand.replace(`ARG-005 ${EM} CLI item\n`, `ARG-005 ${EM} CLI item\n  status: READY\n`));
});

test('a CRLF board stays CRLF', (t) => {
  const crlf = BOARD.replace(/\n/g, '\r\n');
  const { file } = tempBoard(t, crlf);
  assert.equal(cli(['note', 'ARG-003', 'hello', '--file', file]).code, 0);
  assert.equal(read(file), crlf.replace(`Third thing\r\n`, `Third thing\r\n  notes: hello\r\n`));
});

test('-h and --help are help only before the verb or alone; after a verb they never print help', (t) => {
  const { file } = tempBoard(t);
  for (const argv of [['-h'], ['--help'], ['--help', 'note'], ['--file', file, '-h']]) {
    const r = cli(argv);
    assert.equal(r.code, 0, argv.join(' '));
    assert.match(r.out, /Usage: argent board/, argv.join(' '));
  }
  const text = cli(['note', 'ARG-004', 'try', '-h', 'first', '--file', file]);
  assert.equal(text.code, 0, text.err);
  assert.doesNotMatch(text.out, /Usage:/);
  assert.ok(read(file).includes('  notes: try -h first\n'), read(file));
  const after = read(file);
  const unknown = cli(['note', 'ARG-004', 'run', '--help', '--file', file]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /unknown option --help/);
  assert.equal(read(file), after);
});

function failingWrite(t, io, code) {
  const { dir, file } = tempBoard(t);
  assert.throws(() => writeBoardSafely(file, 'new text\n', statSync(file), io), (e) => {
    if (code === 'ENOSPC') assert.equal(e.code, 'ENOSPC');
    else assert.equal(e.message, `board.md is read-only or in use: ${file}`);
    return true;
  });
  assert.equal(read(file), BOARD);
  assert.deepEqual(readdirSync(dir), ['board.md'], 'no temp file left behind');
}
const fsError = (code, path) => Object.assign(new Error(`${code}: failed, '${path}'`), { code });

test('a temp write that fails part way leaves no temp file', (t) => {
  failingWrite(t, { writeFileSync: (p) => { writeFileSync(p, 'half'); throw fsError('ENOSPC', p); } }, 'ENOSPC');
});

for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
  test(`${code} on write or rename names board.md, not the temp file`, (t) => {
    failingWrite(t, { writeFileSync: (p) => { writeFileSync(p, 'half'); throw fsError(code, p); } }, code);
    failingWrite(t, { renameSync: (p) => { throw fsError(code, p); } }, code);
  });
}

test('a read-only board is exit 1 with the plain message', (t) => {
  const { file, dir } = tempBoard(t);
  const r = cli(['status', 'ARG-004', 'READY', '--file', file], { io: { renameSync: (p) => { throw fsError('EPERM', p); } } });
  assert.equal(r.code, 1);
  assert.equal(r.err, `board.md is read-only or in use: ${file}`);
  assert.deepEqual(readdirSync(dir), ['board.md']);
});

test('argent board show hands off to the board CLI', async (t) => {
  const { file } = tempBoard(t);
  const o = { out: [], err: [] };
  const code = await argentRun(['board', 'show', '--file', file], { out: (s) => o.out.push(s), err: (s) => o.err.push(s) });
  assert.equal(code, 0, o.err.join('\n'));
  assert.match(o.out.join('\n'), /ARG-001/);
});
