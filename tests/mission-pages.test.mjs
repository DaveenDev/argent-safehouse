// The Missions, Agents, Inbox and Settings pages: the pure rules (mission-pages-state.js, the Inbox in report-state.js),
// the mission part of the URL hash, what the Dossier feed reads for them, and the page markup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseRoute, missionHash } from '../ops-room/nav-state.js';
import { MISSION_GROUPS, groupMissions, missionBriefing, ownerKey, agentRows } from '../ops-room/mission-pages-state.js';
import { buildReport, allBlockers, INFO_LIMIT } from '../ops-room/report-state.js';
import { createDossierFeed, DETAILS_MAX } from '../ops-room/dossier-feed.js';
import { MISSION_STATUSES } from '../bin/mission-lib.mjs';

const src = (f) => readFileSync(new URL(`../ops-room/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('the hash carries a mission or the live board; anything else is the list', () => {
  assert.equal(missionHash('sample-app', 'M-024'), '#missions/sample-app/M-024');
  assert.equal(missionHash('..', 'M-024'), '#missions');
  assert.equal(missionHash('a', 'M-1'), '#missions');
  assert.deepEqual(parseRoute('#missions/sample-app/M-024'), { view: 'missions', project: 'sample-app', mission: 'M-024' });
  assert.deepEqual(parseRoute('#missions/live'), { view: 'missions', sub: 'live' });
  assert.deepEqual(parseRoute('#missions/live/M-001'), { view: 'missions', project: 'live', mission: 'M-001' }, 'a project may be called live');
  for (const bad of ['#missions', '#missions/sample-app', '#missions/sample-app/../M-001', '#missions/a b/M-001', '#missions/sample-app/<b>']) assert.deepEqual(parseRoute(bad), { view: 'missions' }, bad);
});

const mission = (id, status, extra = {}) => ({ id, title: `Title ${id}`, status, owner: null, updated: '2026-11-20', progress: { done: 0, total: 0 }, blockers: [], nextAction: [], ...extra });

test('every mission status has one group; abandoned stays visible and an unreadable status is not hidden', () => {
  assert.deepEqual(MISSION_GROUPS.flatMap((g) => g.statuses).sort(), [...MISSION_STATUSES].sort());
  assert.equal(groupMissions({ projects: null }), null);
  const feed = { projects: [{ id: 'a' }, { id: 'b' }], missions: {
    a: [mission('M-001', 'COMPLETED', { blockers: ['- old'], nextAction: ['- stale'] }), mission('M-002', 'ABANDONED'), mission('M-003', 'VERIFYING', { progress: { done: 1, total: 4 }, updated: '2026-11-21' }), mission('M-004', 'ACTIVE')],
    b: [mission('M-001', 'PLANNED', { nextAction: ['- start'] }), mission('M-002', 'INTERRUPTED'), mission('M-003', 'BLOCKED', { blockers: ['- (none)', '- waits'] }), mission('M-004', 'ODD')],
  } };
  const groups = groupMissions(feed);
  assert.deepEqual(groups.map((g) => [g.title, g.rows.map((r) => `${r.project}/${r.id}`)]), [
    ['Active', ['a/M-003', 'a/M-004']], ['Waiting', ['b/M-002', 'b/M-001']], ['Blocked', ['b/M-003']], ['Completed', ['a/M-002', 'a/M-001']], ['Status not readable', ['b/M-004']],
  ]);
  const done = groups[3].rows.find((r) => r.id === 'M-001');
  assert.deepEqual([done.blockers, done.next, done.progress], [0, '', null], 'a closed mission shows no blocker or next action, and no percentage without tasks');
  assert.equal(groups[0].rows[0].progress.percent, 25);
  assert.equal(groups[2].rows[0].blockers, 1);
  assert.equal(groupMissions({ projects: [], missions: {} }).length, 4);
});

test('the mission briefing says only what the file says', () => {
  const text = (m) => Object.fromEntries(missionBriefing(m).map((b) => [b.label, b.lines.join(' | ')]));
  const empty = text({ id: 'M-001', status: 'PLANNED', tasks: [], sections: {} });
  assert.equal(empty['What happened'], 'No checkpoint is recorded.');
  assert.match(empty['Current state'], /M-001 is PLANNED, with no owner written\. \| The mission file lists no tasks\./);
  assert.match(empty['Blocked?'], /^No:/);
  assert.match(empty['Do you need to decide?'], /^No blocker in the mission file names you/);
  const stuck = text({ id: 'M-002', status: 'ACTIVE', owner: 'Forger', tasks: [{ status: 'DONE' }, { status: 'READY' }], sections: { 'Last checkpoint': ['- saved'], Blockers: ['- Gate not met. Who: the boss.'] } });
  assert.equal(stuck['What happened'], 'saved');
  assert.match(stuck['Current state'], /1 of 2 tasks are marked done/);
  assert.match(stuck['Blocked?'], /^Yes: 1 open blocker/);
  assert.match(stuck['Do you need to decide?'], /A blocker names you: Gate not met/);
  assert.match(text({ id: 'M-003', status: 'BLOCKED', sections: {} })['Blocked?'], /status is BLOCKED/);
  assert.match(text({ id: 'M-004', status: 'COMPLETED', sections: { Blockers: ['- old'] } })['Blocked?'], /^No:/);
});

test('an owner names an agent only when the written words are that agent', () => {
  assert.equal(ownerKey('Case Officer (session 12)'), 'case-officer');
  assert.equal(ownerKey('Handler·argent'), 'handler');
  assert.equal(ownerKey('forger, resumed'), 'forger');
  assert.equal(ownerKey('Forger and Sweeper'), 'forger-and-sweeper');
  assert.equal(ownerKey(null), '');
});

const FEED = {
  state: 'ok', projects: [{ id: 'alpha' }],
  missions: { alpha: [mission('M-001', 'ACTIVE', { owner: 'Case Officer' }), mission('M-002', 'COMPLETED', { owner: 'Forger' }), mission('M-003', 'PLANNED', { owner: 'Forger and Sweeper' })] },
  details: [{ project: 'alpha', id: 'M-001', status: 'ACTIVE', tasks: [
    { id: 'T-1', title: 'Done one', status: 'DONE', owner: 'Forger' }, { id: 'T-2', title: 'Moving', status: 'IN_PROGRESS', owner: 'Forger' }, { id: 'T-3', title: 'Later', status: 'READY', owner: 'Tracker' },
  ] }],
};

test('agent rows: mission facts and live facts side by side, never matched by guess', () => {
  const rows = agentRows({
    wireLive: true, feed: FEED, team: ['handler', 'forger', 'sweeper', 'chameleon'],
    agents: [{ kind: 'op', type: 'argent:forger', project: 'other-project', state: 'typing', desc: 'fix the thing' }, { kind: 'handler', type: 'handler', project: 'x', state: 'break' }, { kind: 'op', type: 'general-purpose', project: 'x', state: 'clearance' }],
    cards: [{ id: 'e1', type: 'forger', report: 'old', reportedAt: 1, project: 'p' }, { id: 'e2', type: 'forger', report: 'newest report', reportedAt: 2, project: 'p', session: 'demo:1' }],
    log: [{ at: 1, who: 'Forger', text: 'edited a.js' }, { at: 2, who: 'Handler·x', text: 'completed the mission' }],
  });
  const by = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.deepEqual(rows.slice(0, 2).map((r) => r.name), ['Handler', 'Case Officer']);
  assert.ok(by.tracker, 'a task owner known only from a mission file is listed');
  assert.deepEqual([by.handler.status.text, by['case-officer'].status.text, by.forger.status.text, by['general-purpose'].status.text], ['Idle', 'Not on the Wire', 'Working', 'Needs Clearance']);
  assert.deepEqual(by['case-officer'].missions.map((m) => m.id), ['M-001']);
  assert.deepEqual(by.forger.missions, [], 'a closed mission and "Forger and Sweeper" are not its current missions');
  assert.deepEqual(by.forger.tasks.map((t) => t.task), ['T-2']);
  assert.deepEqual(by.tracker.tasks, [], 'a READY task is not its current objective');
  assert.deepEqual(by.forger.live.map((l) => [l.text, l.brief]), [['other-project: typing', 'fix the thing']]);
  assert.deepEqual([by.forger.report.card, by.forger.report.text, by.forger.report.demo], ['e2', 'newest report', true]);
  assert.deepEqual(by.forger.activity.map((a) => a.text), ['edited a.js']);
  assert.deepEqual(by.handler.activity.map((a) => a.text), ['completed the mission']);
  const offline = agentRows({ wireLive: false, feed: FEED, agents: [{ kind: 'op', type: 'forger', state: 'typing' }] });
  assert.equal(offline.find((r) => r.key === 'forger').status.text, 'Unknown: the Wire is offline');
});

const boardRow = (id, text) => ({ source: 'board', id, title: id, text });

test('Inbox: Action required plus Decision are exactly the items Command counts; the rest is Information', () => {
  const feed = {
    state: 'ok', projectId: 'alpha', missionErrors: {},
    projects: [{ id: 'alpha', counts: {} }, { id: 'beta', counts: { BLOCKED: 2 } }, { id: 'gamma', counts: {} }],
    missions: { alpha: [mission('M-001', 'COMPLETED')], beta: [], gamma: [mission('M-002', 'ACTIVE', { blockers: ['- needs the boss'] }), mission('M-003', 'ABANDONED', { blockers: ['- needs the boss'] })] },
    overview: { id: 'alpha', blockers: [], activity: [] },
    overviews: { beta: { id: 'beta', blockers: [boardRow('B-001', 'waiting on the boss'), boardRow('B-002', 'waits for CI')] } },
  };
  const r = buildReport({
    feed, agents: [{ id: 'e1', state: 'clearance', name: 'Forger', kind: 'op', project: 'beta' }],
    issues: [{ n: 4, status: 'open', title: 'leak', from: 'Counterintel', project: 'beta' }],
    cards: [{ id: 'e9', name: 'Sweeper', project: 'beta', report: '- 12 tests pass', reportedAt: 5, session: 's' }],
  });
  assert.deepEqual(r.inbox.action.map((a) => a.kind), ['clearance', 'issue']);
  assert.deepEqual(r.inbox.decision.map((a) => [a.go, a.project, a.ref]), [['board', 'beta', 'B-001'], ['mission', 'gamma', 'M-002']], 'every project, not only the briefed one');
  assert.equal(r.inbox.action.length + r.inbox.decision.length, r.actions.length);
  assert.deepEqual(r.inbox.information.map((a) => [a.kind, a.go]), [['report', 'report'], ['completed', 'mission'], ['blocker', 'board']]);
  assert.equal(r.actionsKnown, true);
  assert.match(r.briefing.decision.text, /4 items outside this project/);
});

test('an unread board with blocked items makes the Inbox "not all known", never "nothing"', () => {
  const feed = { state: 'ok', projectId: 'a', missionErrors: {}, projects: [{ id: 'a', counts: {} }, { id: 'b', counts: { BLOCKED: 1 } }], missions: {}, overview: { id: 'a', blockers: [] } };
  assert.equal(allBlockers(feed).known, false);
  assert.equal(buildReport({ feed }).actionsKnown, false);
  const many = { projects: [{ id: 'a' }], missions: { a: Array.from({ length: 20 }, (_, i) => mission(`M-${100 + i}`, 'COMPLETED')) } };
  assert.equal(buildReport({ feed: many }).inbox.information.length, INFO_LIMIT);
});

test('the feed reads other projects\' blocked boards, and open mission files only when a view asks', async () => {
  const calls = [];
  const ok = (data) => ({ ok: true, data });
  const open = Array.from({ length: DETAILS_MAX + 2 }, (_, i) => mission(`M-${100 + i}`, 'ACTIVE'));
  const client = {
    projects: async () => ok({ projects: [{ id: 'a', missionCount: open.length + 1, counts: {} }, { id: 'b', missionCount: 0, counts: { BLOCKED: 1 } }] }),
    missions: async () => ok({ missions: [...open, mission('M-001', 'COMPLETED')] }),
    overview: async (p) => { calls.push(`overview ${p}`); return ok({ id: p, blockers: [] }); },
    mission: async (p, m) => { calls.push(`mission ${m}`); return ok({ project: p, id: m, status: 'ACTIVE', tasks: [] }); },
  };
  let details = false;
  const feed = createDossierFeed({ client, wanted: () => ({ details }), setTimer: () => 1, clearTimer: () => {}, isHidden: () => false });
  await feed.refresh();
  assert.deepEqual(calls.filter((c) => c.startsWith('overview')), ['overview a', 'overview b']);
  assert.deepEqual(Object.keys(feed.snapshot().overviews), ['b']);
  assert.equal(feed.snapshot().details, null);
  calls.length = 0; details = true;
  await feed.refresh();
  assert.equal(feed.snapshot().details.length, DETAILS_MAX);
  assert.equal(feed.snapshot().detailsSkipped, 2);
  assert.ok(!calls.includes('mission M-001'), 'a closed mission is not read');
});

test('the page code writes dossier and report text as text only', () => {
  for (const f of ['projects-page-ui.js', 'missions-page-ui.js', 'agents-page-ui.js', 'mission-pages-state.js', 'project-pages-state.js']) {
    assert.doesNotMatch(src(f), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|localStorage|post[A-Z]\w*\(/, f);
  }
});

test('markup: mission views, agent cards above the Roster, and the Settings sections with real content only', () => {
  const html = src('index.html');
  const missions = html.slice(html.indexOf('id="view-missions"'), html.indexOf('id="view-agents"'));
  for (const id of ['ms-nav-list', 'ms-nav-live', 'ms-groups', 'ms-state', 'ms-notes', 'ms-mission', 'ms-live', 'kanban']) assert.ok(missions.includes(`id="${id}"`), id);
  const agents = html.slice(html.indexOf('id="view-agents"'), html.indexOf('id="view-inbox"'));
  assert.ok(agents.indexOf('id="ag-list"') < agents.indexOf('id="agents-host"'));
  const settings = html.slice(html.indexOf('id="view-settings"'), html.indexOf('id="detail"'));
  assert.deepEqual([...settings.matchAll(/<(?:legend|h3)>([^<]+)</g)].map((m) => m[1]), ['General', 'Agents', 'Appearance', 'Notifications', 'Integrations / Accounts', 'Wire', 'Developer / More']);
  for (const id of ['pj-board', 'ms-mission']) assert.equal(html.split(`id="${id}"`).length, 2, id);
  const main = src('main.js');
  assert.match(main, /mountMissionBoard\(\$\('ms-mission'\), \{ only: 'mission', prefix: 'mbm'/);
  assert.match(main, /if \(ops\.log\[0\] !== before && ops\.log\[0\]\?\.kind === 'alert'\) chime\(\);/, 'sound only for Clearance');
  assert.equal(main.split('chime()').length, 4, 'the declaration, the Clearance line and the bell button, nothing else');
});

test('the new styles use tokens and no text under 12px', () => {
  const css = src('style.css');
  const added = css.slice(css.indexOf('/* Missions page: sub views'));
  assert.ok(added.length > 1000);
  assert.doesNotMatch(added, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/);
  assert.doesNotMatch(added, /font-size: (?:[0-9]|10|11)px/);
});
