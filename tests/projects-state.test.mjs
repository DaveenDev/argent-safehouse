import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectName, runningCount, canStart, pickSelected, issueBadges, timeAgo, projectBarState, resumeEntries, folderEntries, fallbackCommand } from '../ops-room/projects-state.js';

test('folderEntries: recent folders joined with open tabs, capped at 12, junk dropped', () => {
  const now = 10_000_000;
  const folders = [{ folder: 'C:\\w\\Alpha', lastActive: now - 120_000 }, { folder: 'C:\\w\\beta', lastActive: now }, { folder: '', lastActive: now }, null, { folder: 7 }];
  const tabs = [{ id: 'handler-1', project: 'c:/w/alpha/', status: 'running' }, { id: 'handler-2', project: 'C:\\w\\beta', status: 'stopped' }];
  assert.deepEqual(folderEntries({ folders, tabs, now }), [
    { folder: 'C:\\w\\Alpha', name: 'Alpha', ago: '2 min ago', tab: 'handler-1', open: true, live: true },
    { folder: 'C:\\w\\beta', name: 'beta', ago: 'just now', tab: 'handler-2', open: true, live: false },
  ]);
  assert.equal(folderEntries({ folders: Array.from({ length: 20 }, (_, i) => ({ folder: `/p/${i}`, lastActive: now })), tabs: [], now }).length, 12);
  assert.deepEqual(folderEntries({}), []);
});

test('fallbackCommand: node "<app>\\bin\\argent.mjs" in the path style the Wire gave; empty without an app root', () => {
  assert.equal(fallbackCommand('E:\\DEV (WEB)\\ARGENT SAFEHOUSE'), 'node "E:\\DEV (WEB)\\ARGENT SAFEHOUSE\\bin\\argent.mjs"');
  assert.equal(fallbackCommand('/home/alice/argent/'), 'node "/home/alice/argent/bin/argent.mjs"');
  for (const j of ['', '  ', null, undefined, 5]) assert.equal(fallbackCommand(j), '');
});

const T = (id, status = 'running') => ({ tab: id, project: id, status });

test('projectName: last segment, capped at 60, empty for junk', () => {
  assert.equal(projectName('C:\\Users\\alice\\My App'), 'My App');
  assert.equal(projectName('/home/alice/proj/'), 'proj');
  assert.equal(projectName('x'.repeat(100)).length, 60);
  for (const j of ['', null, undefined, 42, {}, '/', '\\\\']) assert.equal(projectName(j), '');
});

test('runningCount and canStart cap at 4', () => {
  const tabs = [T('a'), T('b', 'stopped'), T('c'), T('d'), T('e')];
  assert.equal(runningCount(tabs), 4);
  assert.equal(canStart(tabs), false);
  assert.equal(canStart(tabs.slice(0, 4)), true);
  assert.equal(canStart(tabs, 5), true);
  assert.equal(runningCount(null), 0);
});

test('pickSelected: current, else first running, else first, else null', () => {
  const tabs = [T('a', 'stopped'), T('b'), T('c')];
  assert.equal(pickSelected(tabs, 'c'), 'c');
  assert.equal(pickSelected(tabs, 'gone'), 'b');
  assert.equal(pickSelected(tabs, null), 'b');
  assert.equal(pickSelected([T('a', 'stopped')], null), 'a');
  assert.equal(pickSelected([], 'a'), null);
});

test('issueBadges counts pending issues per project tab, ignoring unmapped sessions', () => {
  const map = new Map([['s1', 'handler-1'], ['s2', 'handler-2']]);
  const issues = [
    { session: 's1', status: 'open' }, { session: 's1', status: 'open' }, { session: 's2', status: 'open' },
    { session: 's1', status: 'resolved' }, { session: 'zz', status: 'open' },
  ];
  const b = issueBadges(issues, map);
  assert.equal(b.get('handler-1'), 2);
  assert.equal(b.get('handler-2'), 1);
  assert.equal(b.size, 2);
  assert.equal(issueBadges(null, map).size, 0);
});

test('timeAgo', () => {
  const now = 1_000_000_000_000;
  assert.equal(timeAgo(now - 30_000, now), 'just now');
  assert.equal(timeAgo(now - 5 * 60_000, now), '5 min ago');
  assert.equal(timeAgo(now - 3 * 3600_000, now), '3 h ago');
  assert.equal(timeAgo(now - 2 * 86400_000, now), '2 d ago');
  assert.equal(timeAgo('junk', now), '');
});

test('timeAgo: null, empty, NaN, undefined and booleans give an empty string', () => {
  for (const v of [null, '', NaN, undefined, true, false, {}]) assert.equal(timeAgo(v, 1_000_000), '');
  assert.equal(timeAgo(5, NaN), '');
});

test('pickSelected does not throw on null or junk elements', () => {
  assert.equal(pickSelected([null, T('a')], 'a'), 'a');
  assert.equal(pickSelected([null, undefined, T('b', 'stopped')], null), 'b');
  assert.equal(pickSelected([null], null), null);
  assert.equal(runningCount([null, T('a')]), 1);
});

test('issueBadges uses the issue book rule: anything not resolved or skipped counts', () => {
  const map = new Map([['s1', 'handler-1']]);
  const b = issueBadges([{ session: 's1', status: 'open' }, { session: 's1', status: 'progress' }, { session: 's1', status: 'skipped' }, { session: 's1', status: 'resolved' }, null], map);
  assert.equal(b.get('handler-1'), 2);
});

test('projectBarState: per-tab rows, running text, badges kept per tab id', () => {
  const tabs = [
    { id: 'handler-1', project: 'C:\\work\\app', status: 'running' },
    { id: 'handler-2', project: 'D:\\other\\app', status: 'stopped' },
    { id: 'handler-3', project: 'E:\\work\\Café été', status: 'exited', missing: true },
  ];
  const s = projectBarState({ tabs, selected: 'handler-2', working: new Map([['handler-1', 3], ['handler-2', 1]]) });
  assert.equal(s.runningText, '1 of 4 running');
  assert.deepEqual(s.items.map((i) => [i.id, i.name, i.badge, i.running, i.missing, i.selected]), [
    ['handler-1', 'app', 3, true, false, false],
    ['handler-2', 'app', 1, false, false, true],           // same name as handler-1: separate badge
    ['handler-3', 'Café été', 0, false, true, false],      // non-ASCII stays intact
  ]);
  assert.equal(s.items[2].folder, 'E:\\work\\Café été');
  assert.equal(projectBarState({ tabs, working: { 'handler-1': 2 } }).items[0].badge, 2);
  assert.deepEqual(projectBarState({}), { items: [], runningText: '0 of 4 running' });
  assert.equal(projectBarState({ tabs: [null, { id: 'x' }] }).items.length, 1);
});

test('resumeEntries: folder name, age, 8-char id; marks folders that are already open or live', () => {
  const now = 1_000_000_000_000;
  const tabs = [{ id: 'handler-1', project: 'C:\\Work\\App', status: 'running' }, { id: 'handler-2', project: 'C:\\Work\\Old', status: 'stopped' }];
  const recents = [
    { sessionId: '12345678-aaaa-bbbb-cccc-1234567890ab', folder: 'c:/work/app/', lastActive: now - 5 * 60_000 },
    { sessionId: 'abcdefgh-aaaa', folder: 'C:\\Work\\Old', lastActive: now - 3 * 3600_000 },
    { sessionId: 'zzzzzzzz-1', folder: 'C:\\Work\\New', lastActive: 'junk' },
    { sessionId: '', folder: 'C:\\x' }, null,
  ];
  const r = resumeEntries({ recents, tabs, now });
  assert.equal(r.length, 3);
  assert.deepEqual([r[0].name, r[0].ago, r[0].short, r[0].tab, r[0].open, r[0].live], ['app', '5 min ago', '12345678', 'handler-1', true, true]);
  assert.deepEqual([r[1].tab, r[1].open, r[1].live], ['handler-2', true, false]);
  assert.deepEqual([r[2].tab, r[2].open, r[2].ago], [null, false, '']);
  assert.deepEqual(resumeEntries({}), []);
});
