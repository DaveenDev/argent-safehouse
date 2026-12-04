// Task 8: the Tactical room follows the selected project; View and Ask; the Issues tray and Roster show the selected project only.
// tor-follow.js is tested with fakes for the Chat panel and the room; the DOM files get a few source pins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTorFollow } from '../ops-room/tor-follow.js';
import { aboutIssue } from '../ops-room/tactical-compose.js';
import { emptyTableText } from '../ops-room/tactical-state.js';
import { inScope, IssueBook } from '../ops-room/issues-state.js';

const src = (f) => readFileSync(new URL(`../ops-room/${f}`, import.meta.url), 'utf8');

// A fake Chat panel with two running projects (A: session sA, B: session sB) and a stopped one; a fake room that records calls.
function rig({ selected = 'tA', busy = false } = {}) {
  const calls = [];
  const sessions = { tA: 'sA', tB: 'sB' };
  const names = { tA: 'alpha', tB: 'beta', tC: 'gamma' };
  const panel = {
    selected: () => selected,
    selectedSession: () => sessions[selected],
    selectedName: () => names[selected] ?? '',
    projectOfSession: (s) => Object.keys(sessions).find((t) => sessions[t] === s),
    select: async (tab, opts) => { calls.push(['select', tab, opts]); selected = tab; },
  };
  const tac = {
    followProject: (s, n) => calls.push(['follow', s, n]),
    unfollow: () => calls.push(['unfollow']),
    setSession: (s) => calls.push(['setSession', s]),
    onPin: () => calls.push(['pin']),
    explainIssue: (i) => calls.push(['explain', i.n]),
    ui: { busy: () => busy, composeAbout: (i) => calls.push(['composeAbout', i.n]) },
  };
  const send = () => calls.push(['SEND']);                 // nothing in the follow code may ever call a send
  tac.send = send; tac.ui.send = send;
  return { panel, tac, calls, follow: createTorFollow({ panel, tac }), select: (t) => { selected = t; } };
}

test('syncFollow: the room follows the selected project session; a project with no session yet gets the waiting name; no project: not following', () => {
  const r = rig();
  r.follow.syncFollow();
  assert.deepEqual(r.calls.at(-1), ['follow', 'sA', 'alpha']);
  r.select('tC');                                            // a project whose Handler has no session
  r.follow.syncFollow();
  assert.deepEqual(r.calls.at(-1), ['follow', undefined, 'gamma']);
  r.select(null);
  r.follow.syncFollow();
  assert.deepEqual(r.calls.at(-1), ['unfollow']);
});

test('View on an issue of project B while A is selected: B is selected (never started) before the room is shown', async () => {
  const r = rig({ selected: 'tA' });
  const issue = { n: 3, title: 'x', session: 'sB' };
  assert.equal(await r.follow.selectProjectOf(issue.session), true);
  r.follow.showIssue(issue);
  const names = r.calls.map((c) => c[0]);
  assert.deepEqual(r.calls[0], ['select', 'tB', { start: false, focus: false }]);
  assert.ok(names.indexOf('select') < names.indexOf('follow') && names.indexOf('follow') < names.indexOf('explain'));
  assert.deepEqual(r.calls.find((c) => c[0] === 'follow'), ['follow', 'sB', 'beta']);
  assert.ok(!names.includes('composeAbout') && !names.includes('SEND'));
});

test('View on an issue of the already selected project does not call select again', async () => {
  const r = rig({ selected: 'tA' });
  assert.equal(await r.follow.selectProjectOf('sA'), true);
  assert.ok(!r.calls.some((c) => c[0] === 'select'));
});

test('View on an external session (no project tab): the Chat selection stays, the room opens on that session', async () => {
  const r = rig({ selected: 'tA' });
  const issue = { n: 9, title: 'ext', session: 'sExternal' };
  assert.equal(await r.follow.selectProjectOf(issue.session), false);
  assert.ok(!r.calls.some((c) => c[0] === 'select' || c[0] === 'follow'));
  assert.equal(r.panel.selected(), 'tA');
  r.follow.showIssue(issue);
  assert.deepEqual(r.calls.find((c) => c[0] === 'setSession'), ['setSession', 'sExternal']);
  assert.equal(r.panel.selected(), 'tA');
});

test('Ask opens the composer with the issue quoted and never sends anything', () => {
  const r = rig();
  r.follow.showIssue({ n: 4, title: 'token never expires', session: 'sA' }, { ask: true });
  const names = r.calls.map((c) => c[0]);
  assert.ok(names.includes('composeAbout'));
  assert.ok(!names.includes('SEND') && !names.includes('explain'), 'Ask neither sends nor explains');
  assert.equal(aboutIssue({ n: 4, title: 'token never expires' }), 'Re: issue #4 token never expires: ');
  assert.ok(aboutIssue({ n: 1, title: 'y'.repeat(300) }).length < 150, 'a long title is clipped');
});

test('showIssue does not move the room under a composer the boss is typing in', () => {
  const r = rig({ busy: true });
  r.follow.showIssue({ n: 2, title: 't', session: 'sB' });
  assert.ok(!r.calls.some((c) => c[0] === 'setSession'));
});

test('autoAllowed: with a project selected only its own session may pull the room; with none, as before', () => {
  const r = rig({ selected: 'tA' });
  assert.equal(r.follow.autoAllowed('sA'), true);
  assert.equal(r.follow.autoAllowed('sB'), false, 'another project never pulls the room away');
  assert.equal(r.follow.autoAllowed('sExternal'), false);
  r.select(null);
  assert.equal(r.follow.autoAllowed('sB'), true);
});

test('rosterTeams: the selected project team only; no project selected: every team', () => {
  const teams = [{ session: { id: 'sA' } }, { session: { id: 'sB' } }, { session: { id: 'sX' } }];
  const r = rig({ selected: 'tB' });
  assert.deepEqual(r.follow.rosterTeams(teams).map((t) => t.session.id), ['sB']);
  r.select('tC');                                            // selected but not bound yet: nobody to list
  assert.deepEqual(r.follow.rosterTeams(teams), []);
  r.select(null);
  assert.equal(r.follow.rosterTeams(teams).length, 3);
});

test('issue scope: the tray shows only the selected project session; a project without a session shows none; no project: all', () => {
  const book = new IssueBook();
  book.sync([
    { session: 'sA', project: 'alpha', name: 'forger', id: 'a1', issues: ['alpha bug'] },
    { session: 'sB', project: 'beta', name: 'sweeper', id: 'b1', issues: ['beta bug', 'beta bug two'] },
  ]);
  const all = book.list();
  assert.equal(all.length, 3);
  assert.deepEqual(all.filter((i) => inScope(i, { session: 'sB' })).map((i) => i.session), ['sB', 'sB']);
  assert.equal(all.filter((i) => inScope(i, { session: undefined })).length, 0);
  assert.equal(all.filter((i) => inScope(i, null)).length, 3);
});

test('the room says "waiting for <project>" for an empty followed table, and the usual line otherwise', () => {
  assert.match(emptyTableText('alpha'), /^waiting for alpha/);
  assert.match(emptyTableText(''), /No Handler on duty/);
});

test('wiring pins: Ask replaces Ask why in the tray, the room never re-picks a followed project, main.js uses the follow module', () => {
  const tray = src('issues-tray.js');
  assert.ok(!/Ask why/.test(tray), 'no "Ask why" text remains');
  assert.match(tray, /btn\('Ask'\)/);
  assert.match(tray, /`Ask about issue #\$\{i\.n\}`/);
  assert.ok(!/ask\.addEventListener\('click'[^\n]*submit\(/.test(tray), 'Ask sends nothing');
  assert.match(src('tactical.js'), /ensureFocus\(\) \{\s+if \(this\.following\) return this\.focus;/);
  const main = src('main.js');
  assert.match(main, /follow\.autoAllowed\(go\.session\)/);
  assert.match(main, /follow\.rosterTeams\(ops\.roster\(\)\)/);
  assert.match(main, /follow\.selectProjectOf\(sessionId\)/);
  assert.match(src('tactical-ui.js'), /composeAbout\(issue\)/);
});
