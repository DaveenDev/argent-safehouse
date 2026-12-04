// The parsers the Wire runs on files from disk must take roughly linear time: a bad file must never stall the Wire.
// The limits are generous (a loaded machine is fine); the quadratic code they guard against misses them by far.
// Also: the linear code-fence reader must give exactly the results of the simple one it replaced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMission, serializeMission, checkpoint } from '../bin/mission-lib.mjs';
import { parseBoard, serializeBoard, addItem, addPhase } from '../bin/board-lib.mjs';

const LIMIT = 5000;
const SIZE = 256 * 1024;
const SEP = String.fromCharCode(0x2028);   // a line separator "." does not match: it makes a sloppy "\s+(.*)$" backtrack
const EM = String.fromCharCode(0x2014);
const NOW = new Date('2026-11-27T08:00:00Z');

function within(fn, what) {
  const start = performance.now();
  const value = fn();
  const took = performance.now() - start;
  assert.ok(took < LIMIT, `${what} took ${Math.round(took)} ms (limit ${LIMIT})`);
  return value;
}
const numbered = (line, size = SIZE) => {
  const out = [];
  for (let i = 0, n = 0; n < size; i++) { out.push(line(i)); n += out[i].length; }
  return out.join('');
};
const filled = (unit, size = SIZE) => unit.repeat(Math.ceil(size / unit.length));
const HEAD = `# M-001 ${EM} x\n**Status:** ACTIVE\n`;

// ---- code fences: same answers as the simple reader ----

/** The reader that was replaced (it rescans to the end for every unclosed opener), kept here as the reference. */
function slowFenced(lines) {
  const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
  const inside = new Set();
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE_RE.exec(lines[i]);
    if (!open || (open[1][0] === '`' && open[2].includes('`'))) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const close = FENCE_RE.exec(lines[j]);
      if (!close || !close[1].startsWith(open[1]) || close[2].trim()) continue;
      for (; i < j; i++) inside.add(i);
      inside.add(j);
      break;
    }
  }
  return inside;
}
/** The line numbers (within the body) of the checkbox lines parseMission reports: those outside a closed fence. */
function reported(body) {
  const m = parseMission(`${HEAD}## Notes\n${body.join('\n')}\n`);
  return m.warnings.map((w) => /"- \[ \] box (\d+)" under Notes/.exec(w)?.[1]).filter(Boolean).map(Number);
}
const expected = (body) => {
  const inside = slowFenced(body);
  return body.flatMap((l, i) => (l.startsWith('- [ ] box') && !inside.has(i) ? [i] : []));
};
/** A box line before, between and after the fence lines, each named by its line number in the body. */
const withBoxes = (fences) => ['- [ ] box 0', ...fences.flatMap((f, i) => [f, `- [ ] box ${2 * i + 2}`])];

test('code fences: nested, mismatched, longer closers, unclosed and info strings read as before', () => {
  const cases = {
    plain: ['```', '```'],
    nestedShorterInside: ['````', '```', '```', '````'],
    nestedOtherKind: ['```', '~~~', '~~~', '```'],
    mismatched: ['```', '~~~'],
    mismatchedThenClosed: ['```', '~~~', '```'],
    longerCloser: ['```', '`````'],
    shorterCloser: ['````', '```'],
    unclosed: ['```'],
    unclosedThenPair: ['````', '```', '```'],
    unclosedTildeThenBackticks: ['~~~', '```', '```'],
    infoOpener: ['```js', '```'],
    infoCannotClose: ['```', '```js'],
    infoCannotCloseThenClose: ['```', '```js', '```'],
    backtickInInfoIsNoOpener: ['``` a`b', '```', '```'],
    backtickInInfoCannotClose: ['~~~', '~~~ a`b', '~~~'],
    tildeInfoWithBacktick: ['~~~ a`b', '~~~'],
    trailingSpaceCloser: ['```', '```   '],
    indented: ['   ```', ' ```'],
    indentedTooFar: ['    ```', '```'],
    twoBlocks: ['```', '```', '~~~', '~~~'],
    separatorAfterTicks: ['```', `\`\`\`${SEP}x`, '```'],
  };
  for (const [name, fences] of Object.entries(cases)) {
    const body = withBoxes(fences);
    assert.deepEqual(reported(body), expected(body), name);
  }
  assert.deepEqual(reported(['```', '- [ ] box 1', '```', '- [ ] box 3', '```', '- [ ] box 5']), [3, 5], 'a worked example');
});

test('code fences: thousands of random bodies read as before', () => {
  let seed = 42;
  const next = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const parts = ['```', '````', '`````', '~~~', '~~~~', '```a', '~~~ b', '``` `', '~~~ `', '  ```', '    ```', '```  ', '``', 'text', ''];
  for (let round = 0; round < 3000; round++) {
    const body = Array.from({ length: 1 + next(14) }, (_, i) => (next(3) === 0 ? `- [ ] box ${i}` : parts[next(parts.length)]));
    assert.deepEqual(reported(body), expected(body), JSON.stringify(body));
  }
});

test('a COMPLETED check still ignores only closed fences', () => {
  const text = (tail) => `${HEAD}## Tasks\n- [x] T-1 ${EM} a\n  status: DONE\n## Notes\n${tail}\n## Evidence\n- seen\n`;
  assert.equal(checkpoint(parseMission(text('```\n- [ ] sample\n```')), { status: 'COMPLETED' }, { now: NOW }).status, 'COMPLETED');
  assert.throws(() => checkpoint(parseMission(text('```\n- [ ] sample')), { status: 'COMPLETED' }, { now: NOW }), /cannot be COMPLETED/);
});

// ---- timing ----

test('unclosed fences: 40,000 openers', () => {
  const text = `${HEAD}## Tasks\n${'```a\n'.repeat(40_000)}`;
  within(() => parseMission(text), 'parseMission');
});

const MISSIONS = {
  'many distinct sections': HEAD + numbered((i) => `## s${i}\n`),
  'one section many times': HEAD + filled('## a\n'),
  'many tasks after many header lines': `${HEAD}${filled('x\n', SIZE / 2)}**Current task:** T-1\n## Tasks\n${numbered((i) => `- [ ] T-${i + 1} a\n`, SIZE / 2)}`,
  'a heading with a long space run and a line separator': `${HEAD}##${' '.repeat(SIZE)}x${SEP}y\n`,
  'a long run of backticks and a line separator': `${HEAD}## Notes\n${'`'.repeat(SIZE)}${SEP}y\n`,
  'a status of underscores': `# M-001 ${EM} x\n**Status:** A${'_'.repeat(SIZE)}A\n`,
  'a task status of underscores': `${HEAD}## Tasks\n- [ ] T-1 a\n  status: A${'_'.repeat(SIZE)}A\n`,
  'long space runs': `${HEAD}## Tasks\n${' '.repeat(SIZE / 2)}x\n- [ ]${' '.repeat(SIZE / 2)}y\n`,
  'a very long bullet line': `${HEAD}## Blockers\n${'- '.repeat(SIZE / 2)}\n`,
  'many warnings': `${HEAD}## Tasks\n${filled(' [ ]\n')}`,
};
for (const [name, text] of Object.entries(MISSIONS)) {
  test(`mission, ${name}`, () => {
    const m = within(() => parseMission(text), 'parseMission');
    within(() => {
      try { checkpoint(m, { note: 'n', clearBlockers: true }, { now: NOW }); } catch (e) { assert.match(e.message, /Status line .* fix it by hand/); }   // a refusal costs time too
    }, 'checkpoint');
  });
}

test('a checkpoint that replaces 200,000 lines does not overflow, and keeps every one in the log', () => {
  const m = parseMission(`${HEAD}## Blockers\n${'a\n'.repeat(200_000)}## Checkpoint log\n`);
  const next = within(() => checkpoint(m, { clearBlockers: true }, { now: NOW }), 'checkpoint');
  assert.equal(next.entries('Checkpoint log').length, 200_001);
});

test('50 task changes in one checkpoint on a mission with many tasks', () => {
  const m = parseMission(`${HEAD}## Tasks\n${numbered((i) => `- [ ] T-${i + 1} a\n  status: READY\n`)}`);
  const tasks = Array.from({ length: 50 }, (_, i) => `T-${i + 1}=DONE`);
  const next = within(() => checkpoint(m, { tasks }, { now: NOW }), 'checkpoint');
  assert.ok(serializeMission(next).includes('- [x] T-50 a'));
});

const BOARDS = {
  'many phases': `**Prefix:** AB\n${numbered((i) => `## Phase ${i} - x\n`, 2 * SIZE)}`,
  'many items after many header lines': `${filled('x\n', SIZE)}**Prefix:** AB\n## Phase 1 - a\n${numbered((i) => `- [ ] AB-${1000 + i} - t\n`)}`,
  'a Last ID line with a long space run and a line separator': `**Last ID:**${' '.repeat(2 * SIZE)}x${SEP}y\n`,
  'a long space run in a heading': `## Phase 1${' '.repeat(SIZE)}x${SEP}y\n## Phase${' '.repeat(SIZE)}\n`,
};
for (const [name, text] of Object.entries(BOARDS)) {
  test(`board, ${name}`, () => {
    const b = within(() => parseBoard(text), 'parseBoard');
    assert.equal(within(() => serializeBoard(b), 'serializeBoard'), text);
  });
}

test('an item with 200,000 lines under it can be written back, and a board with many phases takes a new one', () => {
  const b = parseBoard(`**Prefix:** AB\n## Phase 1 - a\n- [ ] AB-001 - t\n${'  a\n'.repeat(200_000)}`);
  within(() => { addItem(b, 1, { title: 'x' }); return serializeBoard(b); }, 'add and serialize');
  const many = parseBoard(numbered((i) => `## Phase ${i} - x\n`, SIZE));
  within(() => addPhase(many, 'z'), 'addPhase');
});

test('an absurdly long prefix is not a prefix: no ID is made from it', () => {
  const prefix = 'A'.repeat(SIZE);
  const b = within(() => parseBoard(`**Prefix:** ${prefix}\n## Phase 1 - a\n${prefix}\n`), 'parseBoard');
  assert.equal(b.prefix, null);
  assert.throws(() => within(() => addItem(b, 1, { title: 'x' }), 'addItem'), /no \*\*Prefix:\*\* line/);
});
