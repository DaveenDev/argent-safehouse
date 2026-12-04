import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  parseBoard, serializeBoard, addPhase, addItem, editItem, setStatus, setPriority, addNote, moveItem, followUp, findItem,
  STATUSES, PRIORITIES,
} from '../bin/board-lib.mjs';

const EXAMPLE = [
  '# Argent: Mission Board',
  '**Prefix:** ARG',
  '**Last ID:** ARG-014',
  '',
  '## Phase 1 — Reformation',
  '- [x] ARG-001 — Phase 0: Stabilize current Argent',
  '  status: DONE',
  '  priority: high',
  '  depends_on: ARG-000, ARG-002',
  '  mission: M-001',
  '  parent: ARG-000',
  '  notes: free text on one line',
  '- [ ] ARG-002 — Next thing',
  '',
].join('\n');

// Hand-edited: extra spaces, plain hyphens, odd blank lines, free text, an unknown key, no trailing newline.
const MESSY = [
  'Some intro text the boss wrote.',
  '#   Argent:  Mission Board',
  '',
  '**Prefix:**   ARG',
  '',
  '',
  '##  Phase 1 -  Reformation  ',
  'A paragraph about this phase.',
  '-  [X]  ARG-003  -  Done thing   ',
  '',
  '    status:   DONE',
  '    owner: alice',
  '-   [ ] ARG-007 - Later thing',
  '',
  '',
  'Free text between items.',
  '- [ ] ARG-008 — Third',
  '   priority: normal',
  '## Phase 2 - Upkeep',
  '- [ ] ARG-009 — Lonely',
].join('\n');

const ids = (b) => b.phases.flatMap((p) => p.items.map((i) => i.id));
const crlf = (s) => s.replace(/\n/g, '\r\n');

test('parses the example board', () => {
  const b = parseBoard(EXAMPLE);
  assert.equal(b.title, 'Argent: Mission Board');
  assert.equal(b.prefix, 'ARG');
  assert.equal(b.lastId, 'ARG-014');
  assert.equal(b.phases.length, 1);
  assert.equal(b.phases[0].number, 1);
  assert.equal(b.phases[0].name, 'Reformation');
  const [a, c] = b.phases[0].items;
  assert.equal(a.id, 'ARG-001');
  assert.equal(a.title, 'Phase 0: Stabilize current Argent');
  assert.equal(a.checked, true);
  assert.equal(a.status, 'DONE');
  assert.equal(a.priority, 'high');
  assert.deepEqual(a.depends_on, ['ARG-000', 'ARG-002']);
  assert.equal(a.mission, 'M-001');
  assert.equal(a.parent, 'ARG-000');
  assert.equal(a.notes, 'free text on one line');
  assert.equal(c.id, 'ARG-002');
  assert.equal(c.status, 'BACKLOG');
  assert.equal(c.priority, null);
  // ARG-000 is not on the board: warnings, never an error.
  assert.ok(b.warnings.some((w) => /line 9: .*ARG-000/.test(w)), b.warnings.join('\n'));
  assert.ok(b.warnings.some((w) => /line 11: .*ARG-000/.test(w)), b.warnings.join('\n'));
});

test('exports the allowed status and priority values', () => {
  assert.deepEqual(STATUSES, ['BACKLOG', 'READY', 'IN_PROGRESS', 'BLOCKED', 'DONE', 'CANCELLED']);
  assert.deepEqual(PRIORITIES, ['low', 'normal', 'high', 'urgent']);
});

test('round trip is byte-identical on LF input', () => {
  assert.equal(serializeBoard(parseBoard(EXAMPLE)), EXAMPLE);
});

test('round trip is byte-identical on CRLF input', () => {
  const text = crlf(EXAMPLE);
  assert.equal(serializeBoard(parseBoard(text)), text);
});

test('round trip keeps a missing trailing newline and empty input', () => {
  const text = EXAMPLE.replace(/\n$/, '');
  assert.equal(serializeBoard(parseBoard(text)), text);
  assert.equal(serializeBoard(parseBoard('')), '');
});

test('hand-edited messy input round-trips byte for byte and warns', () => {
  for (const text of [MESSY, crlf(MESSY)]) {
    const b = parseBoard(text);
    assert.equal(serializeBoard(b), text);
    assert.deepEqual(ids(b), ['ARG-003', 'ARG-007', 'ARG-008', 'ARG-009']);
    assert.deepEqual(b.phases.map((p) => [p.number, p.name]), [[1, 'Reformation'], [2, 'Upkeep']]);
    const done = findItem(b, 'ARG-003');
    assert.equal(done.title, 'Done thing');
    assert.equal(done.status, 'DONE');
    assert.equal(done.extra.owner, 'alice');
    assert.equal(findItem(b, 'ARG-008').priority, 'normal');
    assert.ok(b.warnings.some((w) => /line 12: .*unknown key "owner"/.test(w)), b.warnings.join('\n'));
  }
});

test('bad metadata values are kept and warned about', () => {
  const text = [
    '**Prefix:** ARG',
    '## Phase 1 — A',
    '- [ ] ARG-001 — x',
    '  status: SOMEDAY',
    '  priority: whenever',
    '  depends_on: banana',
    '  just some indented text',
    '- [ ] ARG-2 — short id',
    '## Phase two — bad heading',
  ].join('\n');
  const b = parseBoard(text);
  assert.equal(serializeBoard(b), text);
  const it = findItem(b, 'ARG-001');
  assert.equal(it.status, 'BACKLOG', 'unknown status falls back to the checkbox');
  assert.equal(it.priority, 'whenever');
  const w = b.warnings.join('\n');
  assert.match(w, /line 4: .*status "SOMEDAY"/);
  assert.match(w, /line 5: .*priority "whenever"/);
  assert.match(w, /line 6: .*"banana"/);
  assert.match(w, /line 7: /);
  assert.match(w, /line 8: /);
  assert.match(w, /line 9: /);
});

test('parseBoard never throws on odd input', () => {
  for (const text of ['\n\n', '## Phase', '- [ ] ARG-001 — before any phase', '  status: DONE', '\r\n\r\n## Phase 1 —\r\n- [x] ARG-001 —', '﻿# T']) {
    const b = parseBoard(text);
    assert.equal(serializeBoard(b), text);
  }
});

test('checkbox and status disagree: the status line wins, with a warning', () => {
  const b = parseBoard('## Phase 1 — A\n- [x] ARG-001 — a\n  status: READY\n- [ ] ARG-002 — b\n  status: DONE\n');
  assert.equal(findItem(b, 'ARG-001').status, 'READY');
  assert.equal(findItem(b, 'ARG-002').status, 'DONE');
  assert.equal(b.warnings.filter((w) => /checkbox/.test(w)).length, 2, b.warnings.join('\n'));
});

test('setStatus keeps the checkbox in sync', () => {
  const b = parseBoard(EXAMPLE);
  setStatus(b, 'ARG-002', 'DONE');
  let it = findItem(b, 'ARG-002');
  assert.equal(it.status, 'DONE');
  assert.equal(it.checked, true);
  setStatus(b, 'ARG-002', 'CANCELLED');
  it = findItem(b, 'ARG-002');
  assert.equal(it.checked, false);
  const out = serializeBoard(b);
  assert.match(out, /- \[ \] ARG-002 — Next thing\n  status: CANCELLED\n/);
  setStatus(b, 'ARG-001', 'IN_PROGRESS');
  assert.match(serializeBoard(b), /- \[ \] ARG-001 — Phase 0: Stabilize current Argent\n  status: IN_PROGRESS\n/);
  // A disagreeing pair is fixed by the next status write.
  const d = parseBoard('## Phase 1 — A\n- [x] ARG-001 — a\n  status: READY\n');
  setStatus(d, 'ARG-001', 'BLOCKED');
  assert.equal(serializeBoard(d), '## Phase 1 — A\n- [ ] ARG-001 — a\n  status: BLOCKED\n');
  assert.throws(() => setStatus(b, 'ARG-002', 'SOMEDAY'), /status/);
});

test('addItem gives the next ID after the max, even when Last ID is behind', () => {
  const b = parseBoard('**Prefix:** ARG\n**Last ID:** ARG-002\n\n## Phase 1 — A\n- [ ] ARG-009 — far ahead\n');
  const id = addItem(b, 1, { title: 'new one', priority: 'high', depends_on: ['ARG-009'], notes: 'n' });
  assert.equal(id, 'ARG-010');
  assert.equal(b.lastId, 'ARG-010');
  assert.equal(serializeBoard(b), '**Prefix:** ARG\n**Last ID:** ARG-010\n\n## Phase 1 — A\n- [ ] ARG-009 — far ahead\n- [ ] ARG-010 — new one\n  priority: high\n  depends_on: ARG-009\n  notes: n\n');
  // Last ID ahead of every item: it wins, and IDs are never reused.
  const c = parseBoard('**Prefix:** ARG\n**Last ID:** ARG-040\n## Phase 1 — A\n- [ ] ARG-001 — a\n');
  assert.equal(addItem(c, 1, { title: 'b' }), 'ARG-041');
});

test('addItem adds a Last ID line when absent and pads past 999', () => {
  const b = parseBoard('# P: Mission Board\n**Prefix:** ARG\n\n## Phase 1 — A\n- [ ] ARG-999 — a\n');
  assert.equal(addItem(b, 1, { title: 'b' }), 'ARG-1000');
  assert.equal(serializeBoard(b), '# P: Mission Board\n**Prefix:** ARG\n**Last ID:** ARG-1000\n\n## Phase 1 — A\n- [ ] ARG-999 — a\n- [ ] ARG-1000 — b\n');
  const e = parseBoard('**Prefix:** AMN\n## Phase 1 — A\n');
  assert.equal(addItem(e, 1, { title: 'first' }), 'AMN-001');
  assert.throws(() => addItem(e, 7, { title: 'x' }), /phase 7/i);
  assert.throws(() => addItem(e, 1, { title: '' }), /title/);
  assert.throws(() => addItem(e, 1, { title: 'a\nb' }), /line break/);
  assert.throws(() => addItem(parseBoard('## Phase 1 — A\n'), 1, { title: 'x' }), /Prefix/);
});

test('addItem uses the CRLF line ending of the file', () => {
  const b = parseBoard(crlf(EXAMPLE));
  addItem(b, 1, { title: 'crlf item', priority: 'low' });
  assert.equal(serializeBoard(b), crlf(EXAMPLE).replace('ARG-014', 'ARG-015') + '- [ ] ARG-015 — crlf item\r\n  priority: low\r\n');
});

test('addPhase appends a numbered phase with an em dash', () => {
  const b = parseBoard(EXAMPLE.replace(/\n$/, ''));
  assert.equal(addPhase(b, 'Upkeep'), 2);
  assert.equal(addItem(b, 2, { title: 'tidy' }), 'ARG-015');
  assert.equal(serializeBoard(b), EXAMPLE.replace('ARG-014', 'ARG-015') + '\n## Phase 2 — Upkeep\n- [ ] ARG-015 — tidy');
  assert.throws(() => addPhase(b, ''), /name/);
});

test('editItem, setPriority and addNote change only their item', () => {
  const b = parseBoard(EXAMPLE);
  editItem(b, 'ARG-002', { title: 'Renamed thing' });
  setPriority(b, 'ARG-002', 'urgent');
  addNote(b, 'ARG-002', 'first note');
  addNote(b, 'ARG-002', 'second note');
  setPriority(b, 'ARG-001', 'low');
  assert.throws(() => setPriority(b, 'ARG-001', 'whenever'), /priority/);
  assert.throws(() => editItem(b, 'ARG-001', { title: ' ' }), /title/);
  const expected = EXAMPLE
    .replace('  priority: high', '  priority: low')
    .replace('- [ ] ARG-002 — Next thing\n', '- [ ] ARG-002 — Renamed thing\n  priority: urgent\n  notes: first note; second note\n');
  assert.equal(serializeBoard(b), expected);
});

test('moveItem reorders within and across phases, carrying metadata', () => {
  const b = parseBoard(EXAMPLE);
  addPhase(b, 'Later');
  moveItem(b, 'ARG-002', { phase: 1, index: 0 });
  assert.deepEqual(ids(b), ['ARG-002', 'ARG-001']);
  moveItem(b, 'ARG-001', { phase: 2, index: 0 });
  assert.deepEqual(b.phases.map((p) => p.items.map((i) => i.id)), [['ARG-002'], ['ARG-001']]);
  const out = serializeBoard(b);
  assert.match(out, /## Phase 2 — Later\n- \[x\] ARG-001 — Phase 0: Stabilize current Argent\n  status: DONE\n[\s\S]*notes: free text on one line\n?$/);
  assert.equal(parseBoard(out).phases[1].items[0].status, 'DONE');
  assert.throws(() => moveItem(b, 'ARG-001', { phase: 9, index: 0 }), /phase 9/i);
  assert.throws(() => moveItem(b, 'ARG-404', { phase: 1, index: 0 }), /ARG-404/);
});

test('followUp creates a new item with parent, never reopens the old one', () => {
  const b = parseBoard(EXAMPLE);
  const id = followUp(b, 'ARG-001', { title: 'Fix what Phase 0 left', priority: 'normal' });
  assert.equal(id, 'ARG-015');
  const it = findItem(b, id);
  assert.equal(it.parent, 'ARG-001');
  assert.equal(it.status, 'BACKLOG');
  assert.equal(findItem(b, 'ARG-001').status, 'DONE');
  assert.throws(() => followUp(b, 'ARG-404', { title: 'x' }), /ARG-404/);
});

test('DONE and CANCELLED items survive every operation', () => {
  const b = parseBoard(EXAMPLE);
  setStatus(b, 'ARG-002', 'CANCELLED');
  addPhase(b, 'Two');
  const n = addItem(b, 2, { title: 'n', depends_on: 'ARG-001' });
  editItem(b, n, { title: 'n2' });
  setStatus(b, n, 'READY');
  setPriority(b, n, 'high');
  addNote(b, n, 'x');
  moveItem(b, n, { phase: 1, index: 0 });
  moveItem(b, 'ARG-001', { phase: 2, index: 0 });
  followUp(b, 'ARG-002', { title: 'f' });
  const again = parseBoard(serializeBoard(b));
  assert.equal(findItem(again, 'ARG-001').status, 'DONE');
  assert.equal(findItem(again, 'ARG-001').checked, true);
  assert.equal(findItem(again, 'ARG-002').status, 'CANCELLED');
  assert.equal(findItem(again, 'ARG-002').checked, false);
  assert.deepEqual(ids(again).sort(), ['ARG-001', 'ARG-002', 'ARG-015', 'ARG-016']);
});

test('serializeBoard refuses when a parsed item went missing', () => {
  const b = parseBoard(EXAMPLE);
  b.phases[0].body = b.phases[0].body.filter((e) => !(e.item && e.item.id === 'ARG-002'));
  assert.throws(() => serializeBoard(b), /ARG-002/);
});

test('duplicate IDs warn, are kept as written, and operations on them throw', () => {
  const text = '**Prefix:** ARG\n## Phase 1 — A\n- [ ] ARG-001 — one\n- [x] ARG-001 — two\n- [ ] ARG-002 — ok\n';
  const b = parseBoard(text);
  assert.ok(b.warnings.some((w) => /line 4: .*duplicate.*ARG-001/i.test(w)), b.warnings.join('\n'));
  assert.equal(serializeBoard(b), text);
  assert.throws(() => findItem(b, 'ARG-001'), /duplicate/i);
  assert.throws(() => setStatus(b, 'ARG-001', 'DONE'), /duplicate/i);
  setStatus(b, 'ARG-002', 'READY');
  assert.equal(addItem(b, 1, { title: 'n' }), 'ARG-003');
  assert.match(serializeBoard(b), /- \[ \] ARG-001 — one\n- \[x\] ARG-001 — two\n/);
});

test('findItem returns null for an unknown ID and operations throw', () => {
  const b = parseBoard(EXAMPLE);
  assert.equal(findItem(b, 'ARG-404'), null);
  for (const op of [() => setStatus(b, 'ARG-404', 'DONE'), () => editItem(b, 'ARG-404', { title: 'x' }), () => setPriority(b, 'ARG-404', 'low'), () => addNote(b, 'ARG-404', 'x')]) {
    assert.throws(op, /ARG-404/);
  }
});

test('depends_on to a missing ID warns on parse', () => {
  const b = parseBoard('## Phase 1 — A\n- [ ] ARG-001 — a\n  depends_on: ARG-001, ARG-077\n');
  assert.equal(b.warnings.length, 1, b.warnings.join('\n'));
  assert.match(b.warnings[0], /line 3: .*ARG-077/);
});

const ARGENT_BOARD = fileURLToPath(new URL('../dossier/projects/argent-safehouse/board.md', import.meta.url));
// The clean public snapshot ships no project data, so this real-dossier check runs only on the author's checkout.
test('the Argent board parses with zero warnings', { skip: existsSync(ARGENT_BOARD) ? false : 'real dossier data absent (clean snapshot)' }, () => {
  const file = ARGENT_BOARD;
  const text = readFileSync(file, 'utf8');
  const b = parseBoard(text);
  assert.deepEqual(b.warnings, []);
  assert.equal(serializeBoard(b), text);
});

test('IDs kept only as text are never reused', () => {
  const nested = parseBoard('**Prefix:** ARG\n**Last ID:** ARG-001\n## Phase 1 — A\n- [ ] ARG-001 — a\n  - [ ] ARG-002 — nested\n');
  assert.equal(addItem(nested, 1, { title: 'n' }), 'ARG-003');
  const hidden = parseBoard('**Prefix:** ARG\n- [ ] ARG-020 — before any phase\n## Phase 1 — A\n* [ ] ARG-030 — star bullet\n- [ ] ARG-001 — a\n  depends_on: ARG-040\n');
  assert.equal(addItem(hidden, 1, { title: 'n' }), 'ARG-041');
});

test('long runs of whitespace parse in linear time', () => {
  const pad = ' '.repeat(50000);
  const inputs = [
    `## Phase 1 — a${pad}b`,
    `## Phase 1 — A\n- [ ] ARG-001 — a${pad}b`,
    `**Prefix:**${pad}b\n**Last ID:**${pad}a${pad}b\n# t${pad}b`,
    `## Phase 1 — A\n- [ ] ARG-001 — a\n${pad}x${pad}:${pad}b`,
    `## Phase 1 — A\n- [ ] ARG-001${pad}b`,
  ];
  for (const text of inputs) {
    const t0 = Date.now();
    const b = parseBoard(text);
    assert.equal(serializeBoard(b), text);
    assert.ok(Date.now() - t0 < 500, `took ${Date.now() - t0} ms`);
  }
  assert.equal(parseBoard(inputs[1]).phases[0].items[0].title, `a${pad}b`);
});

test('text fields over 500 characters are refused', () => {
  const b = parseBoard(EXAMPLE);
  assert.throws(() => addItem(b, 1, { title: 'x'.repeat(501) }), /500/);
  assert.throws(() => addNote(b, 'ARG-001', 'x'.repeat(501)), /500/);
  assert.equal(addItem(b, 1, { title: 'x'.repeat(500) }), 'ARG-015');
});

test('tab-indented metadata parses and is replaced in place', () => {
  const text = '**Prefix:** ARG\n## Phase 1 — A\n- [x] ARG-001 — a\n\tstatus: DONE\n\tpriority: high\n';
  const b = parseBoard(text);
  assert.deepEqual(b.warnings, []);
  assert.equal(serializeBoard(b), text);
  assert.equal(findItem(b, 'ARG-001').priority, 'high');
  setStatus(b, 'ARG-001', 'READY');
  assert.equal(serializeBoard(b), '**Prefix:** ARG\n## Phase 1 — A\n- [ ] ARG-001 — a\n\tstatus: READY\n\tpriority: high\n');
  setPriority(b, 'ARG-001', 'low');
  addNote(b, 'ARG-001', 'n');
  assert.match(serializeBoard(b), /\tpriority: low\n\tnotes: n\n$/);
  // A single space is still not metadata.
  assert.equal(parseBoard('## Phase 1 — A\n- [ ] ARG-001 — a\n status: DONE\n').phases[0].items[0].status, 'BACKLOG');
});

test('operation warnings are kept apart from parse warnings', () => {
  const b = parseBoard(EXAMPLE);
  const before = [...b.warnings];
  addItem(b, 1, { title: 'n', depends_on: 'ARG-010' });
  assert.deepEqual(b.warnings, before);
  assert.equal(b.opWarnings.length, 1);
  assert.match(b.opWarnings[0], /ARG-010/);
});

test('a reference above the highest ID throws and leaves the board unchanged', () => {
  const b = parseBoard(EXAMPLE);
  assert.throws(() => addItem(b, 1, { title: 'n', depends_on: ['ARG-099'] }), /ARG-099/);
  assert.throws(() => addItem(b, 1, { title: 'n', depends_on: ['ARG-015'] }), /ARG-015/);
  assert.throws(() => followUp(b, 'ARG-001', { title: 'n', depends_on: 'ARG-500' }), /ARG-500/);
  assert.equal(serializeBoard(b), EXAMPLE);
});

test('a __proto__ metadata key is kept as data', () => {
  const b = parseBoard('## Phase 1 — A\n- [ ] ARG-001 — a\n  __proto__: x\n');
  const it = findItem(b, 'ARG-001');
  assert.equal(Object.getPrototypeOf(it.extra), null);
  assert.equal(it.extra.__proto__, 'x');
});

test('moving the last item of a file with no trailing newline', () => {
  const text = '**Prefix:** ARG\n## Phase 1 — A\n- [ ] ARG-001 — a\n- [ ] ARG-002 — b\n  status: READY';
  const b = parseBoard(text);
  moveItem(b, 'ARG-002', { phase: 1, index: 0 });
  assert.equal(serializeBoard(b), '**Prefix:** ARG\n## Phase 1 — A\n- [ ] ARG-002 — b\n  status: READY\n- [ ] ARG-001 — a');
  const c = parseBoard(crlf(text));
  moveItem(c, 'ARG-002', { phase: 1, index: 0 });
  assert.equal(serializeBoard(c), crlf('**Prefix:** ARG\n## Phase 1 — A\n- [ ] ARG-002 — b\n  status: READY\n- [ ] ARG-001 — a'));
});

test('a key: value line under an item indented by one space (or space+tab) is warned about, kept as text', () => {
  for (const indent of [' ', ' \t']) {
    const text = `**Prefix:** ARG\n## Phase 1 — A\n- [ ] ARG-001 — a\n  priority: high\n${indent}status: READY\n- [ ] ARG-002 — b\n`;
    const b = parseBoard(text);
    assert.equal(serializeBoard(b), text, 'round trip stays byte-identical');
    assert.ok(b.warnings.some((w) => /^line 5: .*ARG-001.*one space/.test(w)), JSON.stringify(b.warnings));
    assert.equal(findItem(b, 'ARG-001').status, 'BACKLOG', 'not reinterpreted as metadata');
    // directly after the item line, with no metadata above it
    const c = parseBoard(`## Phase 1 — A\n- [ ] ARG-001 — a\n${indent}status: READY\n`);
    assert.ok(c.warnings.some((w) => /^line 3: .*one space/.test(w)), JSON.stringify(c.warnings));
  }
  // the same text away from any item is plain free text, no warning
  assert.deepEqual(parseBoard('## Phase 1 — A\nIntro.\n status: READY\n').warnings, []);
});

test('an item under a ## heading that is not a phase heading is warned about, and still counts as an item of the phase above (L-B)', () => {
  const text = '**Prefix:** ARG\n## Phase 1 — A\n- [ ] ARG-001 — a\n\n## Notes\nSome text.\n- [ ] ARG-002 — b\n';
  const b = parseBoard(text);
  assert.equal(serializeBoard(b), text, 'round trip stays byte-identical');
  assert.deepEqual(b.phases[0].items.map((i) => i.id), ['ARG-001', 'ARG-002']);
  assert.ok(b.warnings.some((w) => /^line 7: .*ARG-002.*"## Notes".*not a phase/.test(w)), JSON.stringify(b.warnings));
  // a plain ## heading with no item under it stays silent
  assert.deepEqual(parseBoard('**Prefix:** ARG\n## Phase 1 — A\n- [ ] ARG-001 — a\n\n## Notes\nSome text.\n').warnings, []);
});

test('IDs past 2^53 keep their precision: the next ID is the exact max plus one (L-C)', () => {
  const b = parseBoard('**Prefix:** ARG\n## Phase 1 — A\n- [ ] ARG-001 — a\n  notes: see ARG-9007199254740993\n');
  assert.equal(addItem(b, 1, { title: 'n' }), 'ARG-9007199254740994');
});

test('a reference one above a max past 2^53 is refused as a future item (L-C)', () => {
  const b = parseBoard('**Prefix:** ARG\n## Phase 1 — A\n- [ ] ARG-001 — a\n  notes: see ARG-9007199254740992\n');
  assert.throws(() => addItem(b, 1, { title: 'n', depends_on: 'ARG-9007199254740993' }), /above the highest ID/);
});

test('two different stray headings each get their own warning, quoted (nit 1)', () => {
  const text = '**Prefix:** ARG\n## Phase 1 — A\n- [ ] ARG-001 — a\n## Notes\n- [ ] ARG-002 — b\n## Later\n- [ ] ARG-003 — c\n';
  const b = parseBoard(text);
  assert.equal(serializeBoard(b), text);
  assert.equal(b.warnings.length, 2, JSON.stringify(b.warnings));
  assert.match(b.warnings[0], /ARG-002.*"## Notes"/);
  assert.match(b.warnings[1], /ARG-003.*"## Later"/);
});

test('L-A: a line added to a CRLF board is CRLF and to an LF board is LF, the rest untouched', () => {
  for (const eol of ['\r\n', '\n']) {
    const text = EXAMPLE.replace(/\n/g, eol);
    const b = parseBoard(text);
    addItem(b, 1, { title: 'new', notes: 'n' });
    const out = serializeBoard(b);
    assert.equal(out, text.replace('ARG-014', 'ARG-015') + `- [ ] ARG-015 — new${eol}  notes: n${eol}`);
  }
});

test('L-A: in a mixed file new lines use the commoner ending, the first one on a tie', () => {
  const crlfMostly = '**Prefix:** ARG\n## Phase 1 — A\r\n- [ ] ARG-001 — a\r\n  notes: x\r\n';
  const b = parseBoard(crlfMostly);
  addItem(b, 1, { title: 'new' });
  assert.equal(serializeBoard(b), '**Prefix:** ARG\n**Last ID:** ARG-002\r\n## Phase 1 — A\r\n- [ ] ARG-001 — a\r\n  notes: x\r\n- [ ] ARG-002 — new\r\n');
  const tie = parseBoard('**Prefix:** ARG\r\n**Last ID:** ARG-001\n## Phase 1 — A\r\n- [ ] ARG-001 — a\n');
  addItem(tie, 1, { title: 'new' });
  assert.equal(serializeBoard(tie), '**Prefix:** ARG\r\n**Last ID:** ARG-002\n## Phase 1 — A\r\n- [ ] ARG-001 — a\n- [ ] ARG-002 — new\r\n');
});

test('L-E: an annotated Last ID line stays as written, with a warning, no second line, no ID reused', () => {
  // [value after "**Last ID:** ", the next ID, the parse warning]
  const NOTE = /hand-written note/, UNREADABLE = /does not start with an ID/;
  const cases = [
    ['ARG-015 (bumped by hand)', 'ARG-016', NOTE],
    ['ARG-015(bumped)', 'ARG-016', NOTE],             // no space before the note
    ['ARG-015,bumped', 'ARG-016', NOTE],
    ['ARG-015, bumped', 'ARG-016', NOTE],
    ['ARG-015 (see ARG-099)', 'ARG-100', NOTE],        // a higher ID inside the note still counts
    ['ARG-015 and ARG-020', 'ARG-021', NOTE],          // two IDs
    ['ARG-015 (was OLD-020)', 'ARG-016', NOTE],        // another prefix is ignored
    ['ARG-015 (bumped)   ', 'ARG-016', NOTE],          // trailing spaces after the note
    ['arg-015 (bumped)', 'ARG-002', UNREADABLE],       // no readable ID: warn, add no second line
    ['none yet', 'ARG-002', UNREADABLE],
  ];
  for (const [value, next, warning] of cases) {
    const line = `**Last ID:** ${value}`;
    const text = `**Prefix:** ARG\n${line}\n## Phase 1 — A\n- [ ] ARG-001 — a\n`;
    const b = parseBoard(text);
    assert.ok(b.warnings.some((w) => /^line 2: /.test(w) && warning.test(w)), `${value}: ${JSON.stringify(b.warnings)}`);
    assert.equal(addItem(b, 1, { title: 'new' }), next, value);
    assert.equal(serializeBoard(b), `${text}- [ ] ${next} — new\n`, `${value}: the line stays as written, no second Last ID line`);
    assert.ok(b.opWarnings.some((w) => /left as written/.test(w)), `${value}: ${JSON.stringify(b.opWarnings)}`);
  }
  assert.equal(parseBoard('**Prefix:** ARG\n**Last ID:** ARG-015 (x)\n').lastId, 'ARG-015');
  // a plain ID (even with trailing spaces) is still rewritten
  const plain = parseBoard('**Prefix:** ARG\n**Last ID:** ARG-001  \n## Phase 1 — A\n- [ ] ARG-001 — a\n');
  addItem(plain, 1, { title: 'n' });
  assert.ok(serializeBoard(plain).includes('**Last ID:** ARG-002  \n'));
  assert.deepEqual(plain.warnings, []);
});

test('L-F: a note that would pass 500 characters is refused with a "shorten" error, shorter ones add', () => {
  const b = parseBoard('**Prefix:** ARG\n## Phase 1 — A\n- [ ] ARG-001 — a\n  notes: ' + 'y'.repeat(480) + '\n');
  assert.throws(() => addNote(b, 'ARG-001', 'z'.repeat(30)), /would be 512 characters.*over the 500 limit.*shorten/);
  assert.throws(() => addNote(b, 'ARG-001', 'z'.repeat(501)), /shorten/);
  assert.equal(b.phases[0].items[0].notes.length, 480, 'unchanged after a refusal');
  addNote(b, 'ARG-001', 'z'.repeat(18));
  assert.equal(b.phases[0].items[0].notes.length, 500);
});

test('a very long non-phase heading over many items keeps the warnings small (L-B)', () => {
  const items = Array.from({ length: 2000 }, (_, i) => `- [ ] ARG-${String(i + 1).padStart(3, '0')} — t`).join('\n');
  const b = parseBoard(`**Prefix:** ARG\n## Phase 1 — A\n## ${'x'.repeat(100000)}\n${items}\n`);
  assert.ok(b.warnings.join('\n').length < 1000, `${b.warnings.join('\n').length} characters of warnings`);
});
