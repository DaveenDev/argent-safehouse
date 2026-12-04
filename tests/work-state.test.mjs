import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  groupTasks, groupFindings, findingsForTask, branchesForTask, pickProject, keepTask, statusLabel, verdictLabel, ago, itemText,
  checkedOutText, canVerify, verifyMessage, summary, byRecent, SECTIONS, unregisteredLive, pathKey,
} from '../ops-room/work-state.js';

const T = (id, status, updatedAt) => ({ id, title: `t ${id}`, status, updatedAt });

test('groupTasks: sections in fixed order, empty ones hidden, newest first', () => {
  const g = groupTasks([
    T('A-1', 'MERGED', '2026-11-01T00:00:00Z'), T('A-2', 'ACTIVE', '2026-11-10T00:00:00Z'), T('A-3', 'ACTIVE', '2026-11-12T00:00:00Z'),
    T('A-4', 'PLANNED'), T('A-5', 'PAUSED', '2026-11-05T00:00:00Z'), T('A-6', 'BLOCKED'), T('A-7', 'REVIEW_READY'),
    T('A-8', 'ABANDONED'), T('A-9', 'SUPERSEDED'),
  ]);
  assert.deepEqual(g.map((x) => x.key), ['active', 'review', 'blocked', 'pending', 'completed']);
  assert.deepEqual(g[0].tasks.map((t) => t.id), ['A-3', 'A-2']);
  assert.deepEqual(g[3].tasks.map((t) => t.id), ['A-5', 'A-4']);       // PAUSED (dated) before PLANNED (undated)
  assert.equal(g[4].tasks.length, 3);
  assert.equal(g[4].open, false);                                       // Completed starts folded
  assert.equal(g[0].open, true);
});

test('groupTasks: junk input, unknown status, all option', () => {
  assert.deepEqual(groupTasks(null), []);
  assert.deepEqual(groupTasks([null, 3, 'x']), []);
  const g = groupTasks([T('A-1', 'WEIRD')]);
  assert.deepEqual(g.map((x) => x.key), ['other']);
  assert.equal(groupTasks([], { all: true }).length, SECTIONS.length);
});

test('byRecent is stable: equal dates fall back to the id', () => {
  const l = [T('B-2', 'ACTIVE', '2026-11-01'), T('B-1', 'ACTIVE', '2026-11-01')].sort(byRecent);
  assert.deepEqual(l.map((t) => t.id), ['B-1', 'B-2']);
});

test('groupFindings: worst first, unknown severity counts as info, empty groups dropped', () => {
  const g = groupFindings({ findings: [{ severity: 'info', rule: 'A8' }, { severity: 'error', rule: 'A5' }, { severity: 'warn', rule: 'A1' }, { severity: 'odd', rule: 'X' }, null] });
  assert.deepEqual(g.map((x) => x.severity), ['error', 'warn', 'info']);
  assert.equal(g[2].findings.length, 2);
  assert.deepEqual(groupFindings({ findings: [{ severity: 'warn' }] }).map((x) => x.severity), ['warn']);
  assert.deepEqual(groupFindings(undefined), []);
});

test('findingsForTask and branchesForTask filter by task id', () => {
  const audit = { findings: [{ taskId: 'A-1', rule: 'A3' }, { taskId: 'A-2', rule: 'A6' }, { branch: 'x' }] };
  assert.equal(findingsForTask(audit, 'A-1').length, 1);
  assert.deepEqual(findingsForTask(null, 'A-1'), []);
  assert.deepEqual(branchesForTask([{ taskId: 'A-1', branch: 'a' }, { taskId: 'A-2', branch: 'b' }], 'A-2').map((b) => b.branch), ['b']);
  assert.deepEqual(branchesForTask(undefined, 'A-2'), []);
});

test('pickProject keeps a wanted project that still exists, else the first; handles none', () => {
  const ps = [{ id: 'one', name: 'One' }, { id: 'two' }];
  assert.equal(pickProject(ps, 'two').selected, 'two');
  assert.equal(pickProject(ps, 'gone').selected, 'one');
  assert.equal(pickProject(ps, null).selected, 'one');
  assert.deepEqual(pickProject(ps, 'two').options.map((o) => o.name), ['One', 'two']);      // a missing name falls back to the id
  assert.deepEqual(pickProject([], 'x'), { options: [], selected: null });
  assert.deepEqual(pickProject(undefined, 'x'), { options: [], selected: null });
});

test('keepTask drops a selection that vanished', () => {
  assert.equal(keepTask([{ id: 'A-1' }], 'A-1'), 'A-1');
  assert.equal(keepTask([{ id: 'A-1' }], 'A-2'), null);
  assert.equal(keepTask(null, 'A-1'), null);
});

test('labels: known and unknown statuses and verdicts', () => {
  assert.equal(statusLabel('REVIEW_READY'), 'Review ready');
  assert.equal(statusLabel('__proto__'), '__proto__');          // unknown text is passed through (the UI uses textContent)
  assert.equal(statusLabel(undefined), 'Unknown');
  assert.equal(verdictLabel('unmerged'), 'not merged');
  assert.equal(verdictLabel(undefined), 'not checked');
  assert.equal(verdictLabel('__proto__'), 'not checked');
});

test('ago: minutes, hours, days, bad input', () => {
  const now = Date.parse('2026-11-20T12:00:00Z');
  assert.equal(ago('2026-11-20T11:59:30Z', now), 'just now');
  assert.equal(ago('2026-11-20T11:15:00Z', now), '45 min ago');
  assert.equal(ago('2026-11-20T07:00:00Z', now), '5 h ago');
  assert.equal(ago('2026-11-10T12:00:00Z', now), '10 d ago');
  assert.equal(ago('nope', now), '');
  assert.equal(ago(undefined, now), '');
});

test('itemText reads strings, text items, decisions and tests', () => {
  assert.equal(itemText('plain'), 'plain');
  assert.equal(itemText({ text: 'did it', by: 'cli', at: 'x' }), 'did it');
  assert.equal(itemText({ text: 'use X', why: 'faster' }), 'use X (why: faster)');
  assert.equal(itemText({ command: 'npm test', result: 'pass' }), 'npm test (pass)');
  assert.equal(itemText({ other: 1 }), '');
  assert.equal(itemText(null), '');
});

test('checkedOutText, canVerify, summary', () => {
  assert.equal(checkedOutText({ folder: 'cover-a', dirty: 2, ahead: 1, behind: 0 }), 'checked out in cover-a: 2 uncommitted, 1 ahead, 0 behind');
  assert.equal(checkedOutText(null), '');
  assert.equal(canVerify({ id: 'A-1' }, [{}]), true);
  assert.equal(canVerify({ id: 'A-1' }, []), false);
  assert.equal(canVerify(null, [{}]), false);
  const s = summary({ tasks: [T('A-1', 'ACTIVE'), T('A-2', 'BLOCKED'), T('A-3', 'REVIEW_READY')], audit: { summary: { total: 4 } } });
  assert.deepEqual(s, { tasks: 3, active: 1, review: 1, blocked: 1, findings: 4 });
  assert.equal(summary(null).tasks, 0);
});

test('verifyMessage: MERGED is only reported as Git said; contradictions are plain', () => {
  assert.match(verifyMessage({ outcome: 'merged', changed: true, task: { status: 'MERGED' } }), /Task is now Merged/);
  assert.match(verifyMessage({ outcome: 'merged', changed: false }), /No change/);
  assert.match(verifyMessage({ outcome: 'probable', changed: true, task: { status: 'REVIEW_READY' } }), /Review ready/);
  assert.match(verifyMessage({ outcome: 'contradicted' }), /says MERGED but Git says/);
  assert.match(verifyMessage({ outcome: '???' }), /could not decide/);
});

test('unregisteredLive: a registered P does not hide its sibling folder P2 (or P-old)', () => {
  const reg = [{ repoPath: 'C:\\dev\\P' }];
  assert.deepEqual(unregisteredLive(['C:\\dev\\P', 'C:\\dev\\P2', 'C:\\dev\\P-old', 'C:\\dev\\P\\sub'], reg).map((x) => x.folder), ['C:\\dev\\P2', 'C:\\dev\\P-old', 'C:\\dev\\P\\sub']);
});

test('unregisteredLive: Windows separators, case and trailing slashes compare equal; junk skipped; each folder once', () => {
  const reg = [{ id: 'a', repoPath: 'C:\\Dev\\Alpha' }, { id: 'b', repoPath: 'c:/dev/beta/' }];
  const live = [{ id: 'handler-1', folder: 'c:/DEV/alpha/' }, { folder: 'C:\\dev\\Beta' }, { folder: 'C:\\dev\\Gamma' }, { folder: 'C:/dev/gamma/' }, { folder: '' }, { folder: 7 }, null, { id: 'x' }];
  assert.deepEqual(unregisteredLive(live, reg), [{ folder: 'C:\\dev\\Gamma', name: 'Gamma' }]);
  assert.deepEqual(unregisteredLive(['C:\\x\\y'], null), [{ folder: 'C:\\x\\y', name: 'y' }]);
  assert.deepEqual(unregisteredLive(null, reg), []);
  assert.equal(pathKey('C:\\A\\\\B\\'), 'c:/a/b');
  assert.equal(pathKey(null), '');
});
