import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBoard } from '../bin/board-lib.mjs';
import { parseMission } from '../bin/mission-lib.mjs';
import {
  intelligence, progress, blockedWork, overdueWork, missionHistory, activeAgents, abandonedMissions,
  recurringBlockers, velocity, missionActivity, leadingDate,
} from '../bin/intelligence-lib.mjs';

// Friday 2026-11-27; the week starts Monday 2026-11-23.
const NOW = new Date('2026-11-27T12:00:00Z');

const BOARD = parseBoard([
  '# Demo: Mission Board',
  '**Prefix:** DEM',
  '**Last ID:** DEM-008',
  '',
  '## Phase 1 — First',
  '- [x] DEM-001 — Done long ago',
  '  status: DONE',
  '  mission: M-001',
  '- [x] DEM-002 — Done this week',
  '  status: DONE',
  '  mission: M-002',
  '- [ ] DEM-003 — Stalled work',
  '  status: IN_PROGRESS',
  '  mission: M-003',
  '- [ ] DEM-004 — Ready, no mission',
  '  status: READY',
  '- [ ] DEM-005 — Stuck',
  '  status: BLOCKED',
  '  notes: Waiting on the boss',
  '- [ ] DEM-006 — Dropped',
  '  status: CANCELLED',
  '',
  '## Phase 2 — Second',
  '- [ ] DEM-007 — Later',
  '  status: BACKLOG',
  '- [x] DEM-008 — Done, undated',
  '  status: DONE',
  '',
].join('\n'));

function mission({ id, status, owner = 'Forger', updated, blockers = [], log = [], tasks = [] }) {
  return parseMission([
    `# ${id} — Title ${id}`, '', `**Status:** ${status}`, '**Project:** demo', '**Board items:** DEM-001',
    `**Owner:** ${owner}`, `**Updated:** ${updated ?? ''}`, '',
    '## Tasks', ...tasks, '',
    '## Blockers', ...blockers.map((b) => `- ${b}`), '',
    '## Next action', '- go', '',
    '## Checkpoint log', ...log.map((l) => `- ${l}`), '',
  ].join('\n'));
}

const MISSIONS = [
  mission({ id: 'M-001', status: 'COMPLETED', updated: '2026-11-10T09:00:00Z', tasks: ['- [x] T-1 — a', '  status: DONE'],
    log: ['2026-11-09T09:00:00Z — created', '2026-11-10T09:00:00Z — Forger — status=COMPLETED'] }),
  mission({ id: 'M-002', status: 'ACTIVE', updated: '2026-11-26T09:00:00Z',
    log: ['2026-11-20T09:00:00Z — created', '2026-11-26T09:00:00Z — Forger — T-2 DONE; DEM-002 DONE on the board'] }),
  mission({ id: 'M-003', status: 'ACTIVE', owner: 'Tracker', updated: '2026-11-01T09:00:00Z',
    log: ['2026-11-01T09:00:00Z — started', '2026-11-01T10:00:00Z — replaced Blockers: waiting  on the BOSS'] }),
  mission({ id: 'M-004', status: 'BLOCKED', owner: 'Case Officer', updated: '2026-11-26T09:00:00Z', blockers: ['Waiting on the boss', '(none)'],
    log: ['2026-11-26T09:00:00Z — blocked'] }),
  mission({ id: 'M-005', status: 'ABANDONED', updated: '2026-10-01T09:00:00Z' }),
  mission({ id: 'M-006', status: 'PLANNED', updated: '2026-10-01T09:00:00Z' }),
  mission({ id: 'M-007', status: 'INTERRUPTED', updated: '' }),
];

test('leadingDate reads ISO dates and timestamps, and nothing else', () => {
  assert.equal(leadingDate('2026-11-27 — x'), Date.UTC(2026, 10, 27));
  assert.equal(leadingDate('- 2026-11-27T10:00:00Z — x'), Date.UTC(2026, 10, 27, 10));
  assert.equal(leadingDate('yesterday'), null);
  assert.equal(leadingDate('2026-13-45'), null);
});

test('leadingDate reads offsets, is timezone independent, and handles short timestamps', () => {
  const was = process.env.TZ;
  try {
    for (const tz of ['UTC', 'Pacific/Auckland', 'America/Los_Angeles']) {
      process.env.TZ = tz;
      assert.equal(leadingDate('2026-11-27T10:00:00'), Date.UTC(2026, 10, 27, 10), tz);
      assert.equal(leadingDate('2026-11-27T10:00:00+02:00'), Date.UTC(2026, 10, 27, 8), tz);
      assert.equal(leadingDate('2026-11-27T10:00:00-0530'), Date.UTC(2026, 10, 27, 15, 30), tz);
      assert.equal(leadingDate('2026-11-27T10:00:00.250Z'), Date.UTC(2026, 10, 27, 10, 0, 0, 250), tz);
      assert.equal(leadingDate('2026-11-27T10:30'), Date.UTC(2026, 10, 27, 10, 30), tz);
      assert.equal(leadingDate('2026-11-27T10'), Date.UTC(2026, 10, 27, 10), tz);
      assert.equal(leadingDate('2026-11-27T99:00:00Z'), Date.UTC(2026, 10, 27), tz);
      assert.equal(leadingDate('2026-11-27'), Date.UTC(2026, 10, 27), tz);
    }
  } finally {
    if (was === undefined) delete process.env.TZ; else process.env.TZ = was;
  }
});

test('NO_BLOCKER placeholders: a bare dash and (none) are not blockers, real text starting with none is', () => {
  const m = mission({ id: 'M-001', status: 'BLOCKED', updated: '2026-11-26', blockers: ['-', '(none)', 'N/A', 'none of the tests pass'] });
  assert.deepEqual(blockedWork(BOARD, [m]).missions[0].reasons, ['none of the tests pass']);
});

const DONE_BOARD = parseBoard(['# D: Mission Board', '**Prefix:** DEM', '**Last ID:** DEM-001', '', '## Phase 1 — P',
  '- [x] DEM-001 — Thing', '  status: DONE', '  mission: M-001', ''].join('\n'));
const doneWeek = (log, status = 'COMPLETED') => velocity(DONE_BOARD, [mission({ id: 'M-001', status, updated: '2026-11-26T09:00:00Z', log })], NOW, { weeks: 4 });

test('done date: the ID must be followed by DONE (optionally after ->, = or :), or "board done ID"', () => {
  for (const line of ['DEM-001 DONE', 'DEM-001 -> DONE', 'DEM-001=DONE', 'DEM-001: DONE', 'board done DEM-001']) {
    // the entry on 11-24 is the match; a later line on 11-26 must not be used as the date
    const v = doneWeek([`2026-11-24T09:00:00Z — Forger — ${line}`, '2026-11-26T09:00:00Z — Forger — status=COMPLETED']);
    assert.equal(v.weeks.at(-1).done, 1, line);
    assert.equal(v.undated, 0, line);
  }
  // loose lines naming the ID and, elsewhere, DONE are not a match: the closing entry dates it (11-10, an earlier week)
  const loose = doneWeek(['2026-11-24T09:00:00Z — DEM-001 not DONE yet, T-1 DONE', '2026-11-10T09:00:00Z — Forger — status=COMPLETED']);
  assert.equal(loose.weeks.at(-1).done, 0);
  assert.equal(loose.weeks[1].done, 1);
});

test('done date: "marked DONE" wording and a list of IDs date each named item', () => {
  for (const line of ['DEM-001 marked DONE', 'DEM-001 is now DONE on the board', 'DEM-001 and DEM-002 DONE', 'DEM-002, DEM-001 and DEM-003 DONE', 'DEM-001, DEM-002 marked DONE', 'DEM-001 set to DONE']) {
    const v = doneWeek([`2026-11-24T09:00:00Z — Forger — ${line}`, '2026-11-10T09:00:00Z — Forger — status=COMPLETED']);
    assert.equal(v.weeks.at(-1).done, 1, line);
  }
  // an ID that merely sits after the DONE list is not dated by it
  const after = doneWeek(['2026-11-24T09:00:00Z — Forger — DEM-002 DONE, DEM-001 pending', '2026-11-10T09:00:00Z — Forger — status=COMPLETED']);
  assert.equal(after.weeks.at(-1).done, 0);
});

test('done date: a task or mission named beside the item ID does not date the item', () => {
  for (const line of ['DEM-001, T-1 DONE', 'DEM-001 and M-007 DONE', 'DEM-001 and DEM-12 DONE']) {
    const v = doneWeek([`2026-11-24T09:00:00Z — Forger — ${line}`, '2026-11-10T09:00:00Z — Forger — status=COMPLETED']);
    assert.equal(v.weeks.at(-1).done, 0, line);
    assert.equal(v.weeks[1].done, 1, line);
  }
});

test('done date: a replaced line is skipped with or without the dash before "replaced"', () => {
  for (const sep of [' — ', ' - ', ' ']) {
    const v = doneWeek(['2026-11-10T09:00:00Z — Forger — status=COMPLETED', `2026-11-24T09:00:00Z${sep}replaced Remaining: DEM-001 DONE`]);
    assert.equal(v.weeks.at(-1).done, 0, JSON.stringify(sep));
  }
});

test('done date: a "replaced <section>:" line quoting an old DONE line does not date the item', () => {
  const v = doneWeek(['2026-11-10T09:00:00Z — Forger — status=COMPLETED',
    '2026-11-24T09:00:00Z — replaced Last checkpoint: 2026-11-05 — Forger — DEM-001 DONE',
    '2026-11-24T09:00:00Z — replaced Remaining: board done DEM-001']);
  assert.equal(v.weeks.at(-1).done, 0, 'the 11-24 replaced lines are not a DONE event');
  assert.equal(v.weeks[1].done, 1, 'the closing entry (11-10) dates it');
});

test('done date: a COMPLETED mission closed with a --note falls back to its activity date', () => {
  const v = doneWeek(['2026-11-20T09:00:00Z — Forger — T-1 finished', '2026-11-26T09:00:00Z — Forger — all checks passed']);
  assert.equal(v.weeks.at(-1).done, 1);
  assert.equal(v.undated, 0);
});

test('abandoned: a mission with no checkpoint log is judged by its Updated header', () => {
  const a = abandonedMissions([mission({ id: 'M-001', status: 'ACTIVE', updated: '2026-10-01' })], NOW);
  assert.deepEqual(a.missions.map((x) => x.id), ['M-001']);
});

test('missionActivity is the latest date; null when none is readable', () => {
  assert.equal(missionActivity(MISSIONS[1]), Date.UTC(2026, 10, 26, 9));
  assert.equal(missionActivity(MISSIONS[6]), null);
});

test('progress counts items per phase and for the project; CANCELLED is not counted', () => {
  const p = progress(BOARD);
  assert.equal(p.project.total, 8);
  assert.equal(p.project.counted, 7);
  assert.equal(p.project.done, 3);
  assert.equal(p.project.percent, 43);
  assert.deepEqual(p.phases.map((x) => [x.number, x.total, x.done, x.percent]), [[1, 6, 2, 40], [2, 2, 1, 50]]);
  assert.equal(p.phases[0].byStatus.BLOCKED, 1);
});

test('blocked work lists BLOCKED items with notes and BLOCKED missions with real blockers only', () => {
  const b = blockedWork(BOARD, MISSIONS);
  assert.deepEqual(b.items, [{ id: 'DEM-005', title: 'Stuck', reason: 'Waiting on the boss' }]);
  assert.deepEqual(b.missions.map((m) => [m.id, m.reasons]), [['M-004', ['Waiting on the boss']]]);
});

test('overdue: open items whose missions are idle past the threshold; no mission means unknown age', () => {
  const o = overdueWork(BOARD, MISSIONS, NOW);
  assert.deepEqual(o.items.map((i) => [i.id, i.idleDays]), [['DEM-003', 26]]);
  assert.deepEqual(o.unknownAge, ['DEM-004']);
  assert.equal(overdueWork(BOARD, MISSIONS, NOW, { thresholdDays: 30 }).items.length, 0);
  assert.equal(overdueWork(BOARD, MISSIONS, NOW, { thresholdDays: 25 }).items.length, 1);
});

test('mission history is sorted by ID with dates and task counts', () => {
  const h = missionHistory([...MISSIONS].reverse());
  assert.deepEqual(h.map((m) => m.id), ['M-001', 'M-002', 'M-003', 'M-004', 'M-005', 'M-006', 'M-007']);
  assert.equal(h[0].started, '2026-11-09T09:00:00.000Z');
  assert.equal(h[0].lastActivity, '2026-11-10T09:00:00.000Z');
  assert.deepEqual([h[0].tasksDone, h[0].tasksTotal], [1, 1]);
  assert.equal(h[6].started, null);
});

test('active agents are the owners of ACTIVE missions only', () => {
  assert.deepEqual(activeAgents(MISSIONS), [{ agent: 'Forger', missions: ['M-002'] }, { agent: 'Tracker', missions: ['M-003'] }]);
});

test('abandoned: marked ABANDONED, or not closed and stale; undated ones are unknown', () => {
  const a = abandonedMissions(MISSIONS, NOW);
  assert.deepEqual(a.missions.map((m) => [m.id, m.reason]), [['M-003', 'stale'], ['M-005', 'marked'], ['M-006', 'stale']]);
  assert.deepEqual(a.unknownAge, ['M-007']);
});

test('recurring blockers: same text (case and spacing ignored) on 2+ missions or items', () => {
  const r = recurringBlockers(BOARD, MISSIONS);
  assert.equal(r.length, 1);
  assert.equal(r[0].count, 3);
  assert.deepEqual(r[0].holders, ['DEM-005', 'M-003', 'M-004']);
  assert.deepEqual(recurringBlockers(BOARD, MISSIONS.filter((m) => m.id !== 'M-003' && m.id !== 'M-004')), []);
});

test('velocity: DONE items per Monday-start week; undated DONE items are counted apart', () => {
  const v = velocity(BOARD, MISSIONS, NOW);
  assert.deepEqual(v.weeks.map((w) => w.weekStart), ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23']);
  assert.deepEqual(v.weeks.map((w) => w.done), [0, 1, 0, 1]);   // DEM-001 closed 11-10, DEM-002 named 11-26
  assert.equal(v.doneInWindow, 2);
  assert.equal(v.perWeek, 0.5);
  assert.equal(v.totalDone, 3);
  assert.equal(v.undated, 1);   // DEM-008 has no mission
});

test('velocity window drops items older than the window', () => {
  const v = velocity(BOARD, MISSIONS, NOW, { weeks: 2 });
  assert.deepEqual(v.weeks.map((w) => w.done), [0, 1]);
});

test('empty board and no missions give zeros, not errors', () => {
  const r = intelligence({ board: parseBoard(''), missions: [], now: NOW });
  assert.equal(r.progress.project.total, 0);
  assert.equal(r.progress.project.percent, 0);
  assert.deepEqual(r.overdue.items, []);
  assert.deepEqual(r.activeAgents, []);
  assert.equal(r.velocity.doneInWindow, 0);
});

test('intelligence is pure: same input and now, same output; inputs are not changed', () => {
  const before = JSON.stringify(missionHistory(MISSIONS));
  const a = intelligence({ board: BOARD, missions: MISSIONS, now: NOW });
  const b = intelligence({ board: BOARD, missions: MISSIONS, now: NOW });
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(missionHistory(MISSIONS)), before);
  assert.equal(a.generatedAt, '2026-11-27T12:00:00.000Z');
  assert.deepEqual(Object.keys(a), ['generatedAt', 'progress', 'blocked', 'overdue', 'missionHistory', 'recurringBlockers', 'activeAgents', 'abandoned', 'velocity']);
});
