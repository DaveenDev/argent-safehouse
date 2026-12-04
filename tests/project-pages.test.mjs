// The Projects pages: the pure rules (project-pages-state.js), the project part of the URL hash, and the Wire's
// "skipped or unreadable" notes on their way through the Dossier feed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute, projectHash, isProjectId, viewFromHash } from '../ops-room/nav-state.js';
import { boardProgress, progressText, projectRows, listNotes, readNotes, projectNext, runningMissions, blockedText } from '../ops-room/project-pages-state.js';
import { createDossierFeed } from '../ops-room/dossier-feed.js';

test('the hash carries the project and its tab; anything that is not an id or a tab is dropped', () => {
  assert.equal(projectHash('argent-safehouse', 'board'), '#projects/argent-safehouse/board');
  assert.equal(projectHash('sample-tracker'), '#projects/sample-tracker/overview');
  assert.equal(projectHash('a', 'nope'), '#projects/a/overview');
  assert.deepEqual(parseRoute('#projects/Sample-App.v2/activity'), { view: 'projects', project: 'Sample-App.v2', tab: 'activity' });
  assert.deepEqual(parseRoute('#projects/sample-app'), { view: 'projects', project: 'sample-app', tab: 'overview' });
  assert.deepEqual(parseRoute('#projects/sample-app/<script>'), { view: 'projects', project: 'sample-app', tab: 'overview' });
  for (const bad of ['..', 'a..b', '.hidden', 'a b', '%2e%2e', 'x"onload=1', 'a\\b', '', 'x'.repeat(65)]) {
    assert.ok(!isProjectId(bad), bad);
    assert.deepEqual(parseRoute(`#projects/${bad}`), { view: 'projects' }, bad);
    assert.equal(projectHash(bad), '#projects');
  }
  assert.deepEqual(parseRoute('#main', { view: 'projects', project: 'a', tab: 'board' }), { view: 'projects', project: 'a', tab: 'board' });
  assert.equal(viewFromHash('#projects/a/board'), 'projects');
});

test('progress is counted from the board, without cancelled items, and never made up', () => {
  assert.deepEqual(boardProgress({ DONE: 3, READY: 1, CANCELLED: 4 }), { done: 3, total: 4, percent: 75, cancelled: 4 });
  assert.equal(boardProgress({}), null);
  assert.equal(boardProgress({ CANCELLED: 2 }), null);
  assert.equal(progressText(null), 'No board items, so no progress figure.');
});

const mission = (id, status, extra = {}) => ({ id, title: `Title ${id}`, status, updated: '2026-11-20', blockers: [], nextAction: [], ...extra });

test('the project list: phase, progress, active mission and blocked; unread missions are unknown, not none', () => {
  assert.equal(projectRows({ projects: null }), null);
  const rows = projectRows({
    projects: [
      { id: 'a', hasBoard: true, missionCount: 3, counts: { DONE: 1, BLOCKED: 1 }, currentPhase: { number: 2, name: 'Two' } },
      { id: 'b', hasBoard: false, missionCount: 1, counts: {}, currentPhase: null },
      { id: 'c', hasBoard: true, missionCount: 0, counts: { DONE: 2 }, currentPhase: null },
    ],
    missions: { a: [mission('M-001', 'ACTIVE'), mission('M-002', 'VERIFYING'), mission('M-003', 'PLANNED', { blockers: ['- waits'] })], c: [] },
  });
  assert.deepEqual([rows[0].phase, rows[0].mission, rows[0].blocked, rows[0].isBlocked], ['Phase 2: Two', 'M-001 Title M-001 (and 1 more)', '1 board item, M-003', true]);
  assert.deepEqual([rows[1].phase, rows[1].mission, rows[1].blocked, rows[1].progress], ['No board.md.', 'Unknown: the mission files were not read.', 'Unknown', null]);
  assert.deepEqual([rows[2].phase, rows[2].mission, rows[2].blocked], ['No open phase on the board.', 'No running mission.', 'None recorded']);
});

test('the project list leaves out a project with no board.md and no mission files', () => {
  const rows = projectRows({ projects: [
    { id: 'empty', hasBoard: false, missionCount: 0, counts: {}, currentPhase: null },
    { id: 'board-only', hasBoard: true, missionCount: 0, counts: { DONE: 1 }, currentPhase: null },
    { id: 'missions-only', hasBoard: false, missionCount: 2, counts: {}, currentPhase: null },
  ], missions: {} });
  assert.deepEqual(rows.map((r) => r.id), ['board-only', 'missions-only']);
});

test('blocked ignores closed missions and empty markers', () => {
  assert.equal(blockedText({}, [mission('M-001', 'COMPLETED', { blockers: ['- old'] }), mission('M-002', 'ACTIVE', { blockers: ['- (none)'] })]), null);
  assert.equal(runningMissions([mission('M-001', 'COMPLETED')]).length, 0);
});

test('next: the written next actions of open missions, else READY board items, else nothing', () => {
  const missions = [mission('M-001', 'COMPLETED', { nextAction: ['- stale'] }), mission('M-002', 'ACTIVE', { nextAction: ['- brief Forger'] })];
  assert.deepEqual(projectNext(missions, []), { source: 'missions', lines: [{ id: 'M-002', text: 'brief Forger' }] });
  assert.deepEqual(projectNext([], [{ id: 'A-1', title: 'Build', status: 'READY' }, { id: 'A-2', title: 'Later', status: 'BACKLOG' }]), { source: 'board', lines: [{ id: 'A-1', text: 'Build' }] });
  assert.deepEqual(projectNext([], []), { source: 'none', lines: [] });
});

test('skipped and unreadable files are listed, for the list and per project, through the feed', async () => {
  assert.deepEqual(readNotes({}), []);
  assert.deepEqual(readNotes({ unreadable: ['M-001'], warnings: ['w'] }, 'a'), ['a: Unreadable mission files, left out: M-001. Check them by hand.', 'a: w']);
  const ok = (data) => ({ ok: true, data });
  const client = {
    projects: async () => ok({ projects: [{ id: 'a', hasBoard: true, missionCount: 2, counts: {} }], warnings: ['a: board.md cannot be read: it is over 512 KB'] }),
    missions: async () => ok({ missions: [], unreadable: ['M-002'], warnings: ['1 mission files were not read'] }),
    overview: async () => ok({ id: 'a', blockers: [], activity: [] }),
    mission: async () => ok({}),
  };
  const feed = createDossierFeed({ client, isHidden: () => false, setTimer: () => 1, clearTimer: () => {} });
  await feed.refresh();
  assert.deepEqual(listNotes(feed.snapshot()), [
    'a: board.md cannot be read: it is over 512 KB', 'a: Unreadable mission files, left out: M-002. Check them by hand.', 'a: 1 mission files were not read',
  ]);
  assert.deepEqual(listNotes({ missionErrors: { b: 'refused' } }), ['b: refused']);
});
