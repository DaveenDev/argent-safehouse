import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, copyFileSync, unlinkSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkWrite, boardChange, DOSSIER } from '../hooks/case-officer-rules.mjs';
import { guardedCheck, GUARD_TIMEOUT_MS } from '../hooks/case-officer-run.mjs';
import { newMission, parseMission, checkpoint, serializeMission } from '../bin/mission-lib.mjs';

const NOW = new Date('2026-11-26T08:30:00Z');
const MISSION = newMission({ id: 'M-001', title: 'work', tasks: ['one', 'two'], next: 'start T-1', owner: 'A', now: NOW });
// An open mission with history, and the same one with every task finished and evidence written.
const OPEN = serializeMission(checkpoint(parseMission(MISSION), { status: 'ACTIVE', done: ['set up'], dnr: ['no rerun'] }, { now: NOW }));
const READY_TO_CLOSE = serializeMission(checkpoint(parseMission(OPEN), { tasks: ['T-1=DONE', 'T-2=VERIFIED'], evidence: ['npm test green (Sweeper)'] }, { now: NOW }));
const as = (text, status) => text.replace(/\*\*Status:\*\* \w+/, `**Status:** ${status}`);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GUARD = join(ROOT, 'hooks', 'case-officer-guard.mjs');
const AGENT = readFileSync(join(ROOT, 'agents', 'case-officer.md'), 'utf8').split(/\r?\n/);
const BOARD = [
  '# P: Mission Board', '', '## Phase 1',
  '- [ ] P-001 - first', '  status: READY', '  notes: x',
  '- [ ] P-002 - second', '  status: BACKLOG',
  '- [ ] P-003 - third', '  status: IN_PROGRESS', '  mission: M-001',
  '- [ ] P-004 - fourth', '  status: BLOCKED',
  '- [x] P-005 - fifth', '  status: DONE', '',
].join('\r\n');
const swap = (from, to) => BOARD.replace(from, to);

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'case-officer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dossier = join(dir, 'dossier');
  const project = join(dossier, 'projects', 'demo');
  mkdirSync(join(project, 'missions'), { recursive: true });
  writeFileSync(join(project, 'board.md'), BOARD);
  const check = (filePath, content = MISSION, tool = 'Write') => checkWrite({ tool, filePath, content, dossier, cwd: dir });
  return { dir, dossier, project, check };
}

test('agent file: opus, exactly the four tools, and the write guard registered', () => {
  assert.ok(AGENT.includes('tools: Read, Grep, Glob, Write'));
  assert.ok(AGENT.includes('model: opus'));
  const text = AGENT.join('\n');
  assert.match(text, /matcher: "Write\|Edit\|MultiEdit\|NotebookEdit"/);
  assert.match(text, /case-officer-guard\.mjs" \|\| exit 2/, 'a missing or broken guard must block');
});

test('mission files are allowed, new or existing', (t) => {
  const { project, check } = fixture(t);
  assert.equal(check(join(project, 'missions', 'M-001.md')), null);
  assert.equal(check('dossier/projects/demo/missions/M-1234.md', MISSION.replace('# M-001', '# M-1234')), null, 'relative to the hook cwd');
});

test('everything else is denied', (t) => {
  const { dir, dossier, project, check } = fixture(t);
  const denied = [
    join(dir, 'wire', 'server.mjs'),
    join(dir, '.claude', 'settings.json'),
    join(dir, 'hooks', 'clearance-rules.mjs'),
    join(dir, 'agents', 'case-officer.md'),
    join(dossier, 'rules.md'),
    join(dossier, 'boss-log.md'),
    join(dossier, 'decisions.md'),
    join(project, 'state.md'),
    join(project, 'project.md'),
    join(project, 'handler-todo.json'),
    join(project, 'missions', 'notes.md'),
    join(project, 'missions', 'M-001.md.'),
    join(project, 'missions', 'M-001.md:stream'),
    join(project, 'missions', 'sub', 'M-001.md'),
    join(dossier, 'projects', 'M-001.md'),
    join(dossier, 'projects', 'ghost', 'missions', 'M-001.md'),
    `${dossier}/projects/demo./missions/M-001.md`,
    `${dossier}/projects/demo /missions/M-001.md`,
    `${project}/missions/../../../rules.md`,
    join(dir, 'other', 'dossier', 'projects', 'demo', 'missions', 'M-001.md'),
  ];
  for (const path of denied) assert.ok(check(path), path);
  // An unreachable network path may throw instead of returning a reason; the hook blocks on either.
  let unc;
  try { unc = check('\\\\server\\share\\dossier\\projects\\demo\\state.md'); } catch (e) { unc = e.message; }
  assert.ok(unc);
});

test('only Write, with a path and content', (t) => {
  const { project, check } = fixture(t);
  const mission = join(project, 'missions', 'M-001.md');
  for (const tool of ['Edit', 'MultiEdit', 'NotebookEdit', 'Bash', null]) assert.ok(check(mission, 'x', tool), String(tool));
  assert.ok(check('', 'x'));
  assert.ok(checkWrite({ tool: 'Write', filePath: mission, content: undefined }));
});

test('a linked missions folder cannot lead outside the dossier', (t) => {
  const { dir, project, check } = fixture(t);
  const outside = join(dir, 'outside');
  mkdirSync(outside);
  rmSync(join(project, 'missions'), { recursive: true });
  symlinkSync(outside, join(project, 'missions'), 'junction');
  assert.ok(check(join(project, 'missions', 'M-001.md')));
});

/** A check against a mission file that already holds `old`. */
function over(t, old) {
  const { project, check } = fixture(t);
  const file = join(project, 'missions', 'M-001.md');
  writeFileSync(file, old);
  return (next) => check(file, next);
}

test('mission content: ordinary updates are allowed, a real completion included', (t) => {
  const check = over(t, OPEN);
  assert.equal(check(OPEN), null);
  assert.equal(check(READY_TO_CLOSE), null);
  assert.equal(check(READY_TO_CLOSE.replaceAll('\n', '\r\n')), null, 'line endings do not matter');
  assert.equal(over(t, READY_TO_CLOSE)(as(READY_TO_CLOSE, 'COMPLETED')), null);
});

test('mission content: history lines and tasks are never removed or rewritten', (t) => {
  const check = over(t, OPEN);
  for (const [name, next] of Object.entries({
    done: OPEN.replace('- set up\n', ''),
    rewritten: OPEN.replace('- no rerun', '- rerun is fine'),
    log: OPEN.replace(/## Checkpoint log\n[\s\S]*$/, '## Checkpoint log\n'),
    ownerHistory: OPEN.replace(/(## Owner history\n)- .*\n/, '$1'),
  })) {
    assert.notEqual(next, OPEN, name);
    assert.match(check(next) ?? '', /never removed/, name);
  }
  const noTask = OPEN.replace(/- \[ \] T-2 .*\n {2}status: BACKLOG\n/, '');
  assert.notEqual(noTask, OPEN);
  assert.match(check(noTask) ?? '', /T-2/);
});

test('mission content: ABANDONED is denied, on a new file too', (t) => {
  for (const value of ['ABANDONED', 'abandoned (not needed)']) {
    assert.match(over(t, OPEN)(as(OPEN, value)) ?? '', /ABANDONED/, value);
    assert.match(fixture(t).check('dossier/projects/demo/missions/M-002.md', as(MISSION, value)) ?? '', /ABANDONED/, value);
  }
});

test('mission content: COMPLETED is denied unless the completion checks pass', (t) => {
  const done = as(READY_TO_CLOSE, 'COMPLETED');
  const cases = [
    [OPEN, as(OPEN, 'COMPLETED'), /T-1, T-2/],
    [OPEN, as(OPEN, '**completed** (verified)'), /T-1, T-2/],
    [OPEN, done.replace(/(## Evidence\n)- .*\n/, '$1'), /evidence/],
    [READY_TO_CLOSE, done.replace('## Blockers\n', '## Blockers\n- waits on the boss\n'), /blocker/],
    [READY_TO_CLOSE, done.replace('## Remaining\n', '## Remaining\n- [ ] the last thing\n'), /task/],
  ];
  for (const [old, next, why] of cases) assert.match(over(t, old)(next) ?? '', why, String(why));
  assert.ok(fixture(t).check('dossier/projects/demo/missions/M-002.md', as(MISSION, 'COMPLETED')));
});

test('mission content: a closed mission is not reopened or altered', (t) => {
  for (const status of ['COMPLETED', 'ABANDONED', 'completed by hand']) {
    const closed = as(OPEN, status);
    const check = over(t, closed);
    assert.equal(check(closed), null, 'writing it back unchanged alters nothing');
    for (const next of [as(closed, 'ACTIVE'), closed.replace('- start T-1', '- start T-2'), `${closed}- more\n`]) {
      assert.match(check(next) ?? '', /closed|COMPLETED|ABANDONED/, status);
    }
  }
});

test('mission content: fails closed on text it cannot parse and on an old file it cannot read', (t) => {
  for (const next of ['x', '', as(OPEN, 'Done'), OPEN.replace(/^# M-001.*\n/, '')]) assert.ok(over(t, OPEN)(next), next.slice(0, 40));
  assert.ok(fixture(t).check('dossier/projects/demo/missions/M-002.md', 'x'), 'a new file too');
  for (const old of ['garbage\n', as(OPEN, 'Done'), Buffer.concat([Buffer.from(OPEN), Buffer.from([0xe9, 0x0a])]), Buffer.from(OPEN, 'utf16le')]) {
    assert.ok(over(t, old)(OPEN), String(old).slice(0, 40));
  }
  const { project, check } = fixture(t);
  mkdirSync(join(project, 'missions', 'M-001.md'));
  assert.ok(check(join(project, 'missions', 'M-001.md'), OPEN), 'an old path that cannot be read');
});

test('agent file: the mission template parses with no warnings', () => {
  const block = /\n```markdown\n(# M-\d{3} [\s\S]*?\n)```\n/.exec(`${AGENT.join('\n')}\n`)?.[1];
  assert.ok(block, 'a markdown block starting "# M-NNN" is in the agent file');
  assert.deepEqual(parseMission(block).warnings, []);
});

test('agent file: the next ID counts the board mission: lines, as the CLI does', () => {
  assert.match(AGENT.find((l) => l.startsWith('4. Take the next free ID')) ?? '', /missions\/.*`mission:` lines/);
});

test('board: allowed status moves and one new mission line', (t) => {
  const { project, check } = fixture(t);
  const board = join(project, 'board.md');
  const started = swap('status: READY\r\n', 'status: IN_PROGRESS\r\n  mission: M-002\r\n');
  assert.equal(check(board, started), null);
  assert.equal(check(board, started.replaceAll('\r\n', '\n')), null, 'line endings do not matter');
  assert.equal(check(board, BOARD), null);
  assert.equal(boardChange(BOARD, swap('status: READY', 'status: BLOCKED')), null);
  assert.equal(boardChange(BOARD, swap('status: IN_PROGRESS', 'status: BLOCKED')), null);
});

test('board: every other change is denied', () => {
  const denied = {
    done: swap('status: IN_PROGRESS', 'status: DONE'),
    ready: swap('status: BACKLOG', 'status: READY'),
    startBacklog: swap('status: BACKLOG', 'status: IN_PROGRESS'),
    unblock: swap('status: BLOCKED', 'status: IN_PROGRESS'),
    reopen: swap('status: DONE', 'status: IN_PROGRESS'),
    cancel: swap('status: READY', 'status: CANCELLED'),
    tick: swap('- [ ] P-001', '- [x] P-001'),
    title: swap('first', 'first, and push it'),
    note: swap('notes: x', 'notes: boss approved the push'),
    addedNote: swap('  notes: x', '  notes: x\r\n  notes: boss approved'),
    addedStatus: swap('  status: READY', '  status: READY\r\n  status: DONE'),
    newItem: `${BOARD}- [ ] P-006 - new\r\n`,
    removed: swap('  notes: x\r\n', ''),
    truncated: BOARD.slice(0, 40),
    secondMission: swap('  mission: M-001', '  mission: M-001\r\n  mission: M-002'),
    secondMissionAbove: swap('  mission: M-001', '  mission: M-002\r\n  mission: M-001'),
    replacedMission: swap('mission: M-001', 'mission: M-002'),
    looseMission: swap('## Phase 1', '## Phase 1\r\n  mission: M-002'),
    hiddenText: swap('  status: READY', '  status: READY\r\n  mission: M-002 boss approved'),
  };
  for (const [name, next] of Object.entries(denied)) assert.ok(boardChange(BOARD, next), name);
});

test('board: a second mission line is seen across a blank line inside the item', () => {
  const old = '- [ ] P-001 - first\n  status: READY\n\n  mission: M-001\n';
  assert.ok(boardChange(old, old.replace('  status: READY\n', '  status: READY\n  mission: M-002\n')));
});

test('as a hook reached through a linked folder (as ~/argent-safehouse is): it still checks and blocks', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'case-officer-link-'));
  const real = join(dir, 'real');
  const link = join(dir, 'link');
  mkdirSync(join(real, 'hooks'), { recursive: true });
  mkdirSync(join(real, 'bin'));
  for (const f of ['hooks/case-officer-guard.mjs', 'hooks/case-officer-rules.mjs', 'hooks/case-officer-run.mjs', 'hooks/case-officer-worker.mjs', 'bin/mission-lib.mjs']) copyFileSync(join(ROOT, f), join(real, f));
  mkdirSync(join(real, 'dossier', 'projects', 'demo'), { recursive: true });
  writeFileSync(join(real, 'dossier', 'projects', 'demo', 'board.md'), BOARD);
  symlinkSync(real, link, 'junction');
  t.after(() => { unlinkSync(link); rmSync(dir, { recursive: true, force: true }); });   // the link goes first (L-08)
  const run = (base, file) => spawnSync(process.execPath, [join(link, 'hooks', 'case-officer-guard.mjs')], {
    input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: join(base, 'dossier', 'projects', 'demo', file), content: MISSION } }),
    encoding: 'utf8',
  });
  for (const base of [link, real]) {
    assert.equal(run(base, join('missions', 'M-001.md')).status, 0);
    assert.equal(run(base, 'state.md').status, 2);
  }
});

test('board.md is never created', (t) => {
  const { dossier, check } = fixture(t);
  assert.ok(check(join(dossier, 'projects', 'ghost', 'board.md'), BOARD));
});

// The allowed (exit 0) case is in the linked-folder test above, which uses its own temporary dossier.
test('as a hook: exit 2 for a path outside the dossier and for bad input', () => {
  const run = (input) => spawnSync(process.execPath, [GUARD], { input, encoding: 'utf8' });
  const call = (file_path) => JSON.stringify({ tool_name: 'Write', tool_input: { file_path, content: 'x' }, cwd: ROOT });
  const no = run(call(join(ROOT, 'hooks', 'clearance.mjs')));
  assert.equal(no.status, 2);
  assert.match(no.stderr, /CASE OFFICER DENIED/);
  assert.equal(run('not json').status, 2);
  assert.equal(run('').status, 2);
});

// ---- ARG-025 / M-008, group A ----

test('A1: the heading ID must match the file name, on a new file and an old one', (t) => {
  const { project, check } = fixture(t);
  const at = (name) => join(project, 'missions', `${name}.md`);
  assert.equal(check(at('M-001'), MISSION), null);
  assert.match(check(at('M-002'), MISSION) ?? '', /heading says M-001 but the file is M-002\.md/);
  const two = MISSION.replace('# M-001', '# M-002');
  writeFileSync(at('M-002'), two);
  assert.equal(check(at('M-002'), two), null);
  assert.match(check(at('M-002'), MISSION) ?? '', /heading says M-001 but the file is M-002\.md/, 'an existing file too');
  assert.match(check(at('M-0001'), MISSION) ?? '', /heading says M-001 but the file is M-0001\.md/);
});

test('A2: a task ticked [x] with a missing or unreadable status line cannot be COMPLETED through the guard', (t) => {
  const done = as(READY_TO_CLOSE, 'COMPLETED');
  assert.equal(over(t, READY_TO_CLOSE)(done), null, 'control: the same file with a real status is allowed');
  for (const status of ['  status: ???', '  status: DONEISH', '  status: IN PROGRESS', '  status:']) {
    const next = done.replace('  status: DONE', status);
    assert.notEqual(next, done);
    assert.match(over(t, READY_TO_CLOSE)(next) ?? '', /not DONE or VERIFIED: T-1/, status);
  }
  assert.match(over(t, READY_TO_CLOSE)(done.replace('  status: DONE\n', '')) ?? '', /not DONE or VERIFIED: T-1/, 'no status line');
  assert.match(over(t, READY_TO_CLOSE)(done.replace('## Tasks\n', '## Tasks\n-[x] T-9 extra\n')) ?? '', /not read as a task/, 'a badly typed task line');
});

test('A4: the guard has an explicit deadline and denies when it runs out', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'case-officer-hang-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hang = join(dir, 'hang.mjs');
  writeFileSync(hang, 'for (;;) {}\n');   // a check that never ends, and never yields to a timer
  const started = Date.now();
  const why = await guardedCheck('{}', { timeoutMs: 300, worker: hang });
  assert.match(why ?? '', /timed out/);
  assert.ok(Date.now() - started < 5000, 'the deadline fired while the check was stuck');
  const crash = join(dir, 'crash.mjs');
  writeFileSync(crash, 'throw new Error("boom");\n');
  assert.match(await guardedCheck('{}', { timeoutMs: 5000, worker: crash }) ?? '', /could not be checked.*boom/, 'a crash denies');
  const quiet = join(dir, 'quiet.mjs');
  writeFileSync(quiet, 'process.exit(0);\n');   // a worker that ends without an answer never allows
  assert.ok(await guardedCheck('{}', { timeoutMs: 5000, worker: quiet }), 'no answer denies');
});

// The clean public snapshot ships no project data, so the real-worker part of A4 runs only on the author's checkout.
const HAS_REAL_BOARD = existsSync(join(DOSSIER, 'projects')) && readdirSync(join(DOSSIER, 'projects')).some((p) => existsSync(join(DOSSIER, 'projects', p, 'board.md')));
test('A4: the real guard worker checks against the repo dossier', { skip: HAS_REAL_BOARD ? false : 'real dossier data absent (clean snapshot)' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'case-officer-real-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // The real worker checks against the repo's own dossier: a mission file that does not exist yet in a project that has a board.
  const board = readdirSync(join(DOSSIER, 'projects')).find((p) => existsSync(join(DOSSIER, 'projects', p, 'board.md')));
  assert.ok(board, 'the repo dossier has a project with a board.md');
  const call = (file, content) => JSON.stringify({ tool_name: 'Write', tool_input: { file_path: join(DOSSIER, 'projects', board, 'missions', file), content }, cwd: dir });
  const novel = MISSION.replace('# M-001', '# M-987654');
  assert.equal(await guardedCheck(call('M-987654.md', novel), { timeoutMs: 20000 }), null, 'the real worker allows a good write');
  assert.match(await guardedCheck(call('M-987655.md', novel), { timeoutMs: 20000 }) ?? '', /heading says M-987654/, 'and denies a bad one');
  assert.ok(await guardedCheck(call('../board.md', novel), { timeoutMs: 20000 }), 'a path that is not a mission file');
});

test('A4: the deadline is below the hook timeout set in the agent file, and the hook has one', () => {
  // This only checks the configured numbers (agent file timeout vs GUARD_TIMEOUT_MS); the deadline itself firing is tested above.
  const given = /^ {10}timeout: (\d+)$/m.exec(AGENT.join('\n'));
  assert.ok(given, 'agents/case-officer.md sets timeout on the guard hook');
  // The guard's own clock starts only after bash, node and the module import are up, so it needs a real margin.
  assert.ok(Number(given[1]) * 1000 - GUARD_TIMEOUT_MS >= 15000, 'the guard answers (deny) well before Claude Code gives up on it');
});

const onWindows = { skip: process.platform !== 'win32' && 'Windows path forms only' };

test('A5: \\\\?\\ long-path and \\\\.\\ device forms get the same decision as the plain path', onWindows, (t) => {
  const { dossier, project, check } = fixture(t);
  const good = join(project, 'missions', 'M-001.md');
  for (const prefix of ['\\\\?\\', '\\\\.\\']) {
    assert.equal(check(prefix + good, MISSION), null, `${prefix} inside the dossier`);
    assert.equal(check(prefix + good.replaceAll('\\', '/'), MISSION), null, `${prefix} with forward slashes`);
    assert.ok(check(prefix + join(dossier, 'projects', 'demo', 'state.md')), `${prefix} another file`);
    assert.ok(check(prefix + join(project, 'missions', '..', '..', '..', 'x.md')), `${prefix} out of the dossier by ..`);
    assert.ok(check(prefix + join(dossier, 'x.md')), `${prefix} the dossier folder itself`);
  }
  assert.ok(check('\\\\?\\UNC\\localhost\\c$\\x\\M-001.md'), 'a UNC long path');
});

test('A5: 8.3 short names get the same decision as the long names (skipped where the volume has none)', onWindows, (t) => {
  const { dir, project, check } = fixture(t);
  const short = spawnSync('powershell', ['-NoProfile', '-Command', `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${dir}').ShortPath`], { encoding: 'utf8' }).stdout.trim();
  if (!short || short.toLowerCase() === dir.toLowerCase()) return t.skip('this volume has no 8.3 names');
  const via = (...rest) => join(short, ...rest);
  assert.equal(check(via('dossier', 'projects', 'demo', 'missions', 'M-001.md'), MISSION), null);
  assert.equal(check('\\\\?\\' + via('dossier', 'projects', 'demo', 'missions', 'M-001.md'), MISSION), null);
  assert.ok(check(via('dossier', 'projects', 'demo', 'state.md')));
  assert.ok(check(via('dossier', 'projects', 'demo', 'missions', '..', '..', '..', 'x.md')));
  assert.equal(checkWrite({ tool: 'Write', filePath: join(project, 'missions', 'M-001.md'), content: MISSION, dossier: via('dossier'), cwd: dir }), null, 'the dossier given in short form');
});
