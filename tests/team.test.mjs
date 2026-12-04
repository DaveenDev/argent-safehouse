import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_INFO, LATER_CODENAMES, KNOWN_CODENAMES, describe, DEFAULT_TEAM, TEAM_KEY, normalizeCodename, normalizeAdded, teamOf, menuOptions, loadAdded, saveAdded, Team, standbyKeys, keyOfType, keyOfEntity, DISMISSED_KEY, GENERIC, MAX_ADDED } from '../ops-room/team.js';
import { World } from '../ops-room/world.js';
import { Ops } from '../ops-room/state.js';
import { readFileSync, existsSync } from 'node:fs';
import { agentsFrom } from '../ops-room/tactical-compose.js';
import { seniorTitle } from '../ops-room/tactical-state.js';

const mapStore = () => { const m = new Map(); return { m, get: (k) => m.get(k) ?? null, set: (k, v) => m.set(k, v) }; };

test('default team is exactly Handler, Forger, Sweeper, Chameleon', () => {
  assert.deepEqual([...DEFAULT_TEAM], ['handler', 'forger', 'sweeper', 'chameleon']);
  assert.deepEqual(teamOf([]), [...DEFAULT_TEAM]);
});

test('normalizeCodename: [a-z0-9-]{1,32}, trimmed, lower-cased, leading @ dropped', () => {
  assert.equal(normalizeCodename('  Tracker '), 'tracker');
  assert.equal(normalizeCodename('@handler-web'), 'handler-web');
  for (const bad of ['', '  ', 'a b', 'under_score', 'x'.repeat(33), 'é', '../x', null, 5]) assert.equal(normalizeCodename(bad), null, String(bad));
  assert.equal(normalizeCodename('x'.repeat(32)), 'x'.repeat(32));
});

test('normalizeAdded drops invalid, duplicate and default entries and survives junk', () => {
  assert.deepEqual(normalizeAdded(['Tracker', 'tracker', 'forger', 'bad name', 7, 'handler-web']), ['tracker', 'handler-web']);
  assert.deepEqual(normalizeAdded('nope'), []);
  assert.deepEqual(normalizeAdded(null), []);
});

test('menuOptions hides what is already on the team', () => {
  assert.deepEqual(menuOptions([]), ['cartographer', 'tracker', 'counterintel', 'projectionist', 'case-officer']);
  assert.deepEqual(menuOptions(['tracker']), ['cartographer', 'counterintel', 'projectionist', 'case-officer']);
});

test('A6: the Case Officer is a known, installed agent that writes mission files only', () => {
  assert.ok(KNOWN_CODENAMES.includes('case-officer'));
  assert.equal(AGENT_INFO['case-officer'].name, 'Case Officer');
  assert.equal(AGENT_INFO['case-officer'].installed, true);
  assert.match(describe('case-officer'), /^Case Officer: .*\(Mission files only\)$/);
  assert.equal(normalizeCodename('Case-Officer'), 'case-officer');
  assert.ok(existsSync(new URL('../agents/case-officer.md', import.meta.url)), 'an agent file ships for it');
  assert.deepEqual(teamOf(['case-officer']), [...DEFAULT_TEAM, 'case-officer']);
});

test('load/save round-trip through an injectable store; bad or missing storage gives an empty list', () => {
  const s = mapStore();
  saveAdded(s, ['tracker', 'Bad Name', 'handler-web']);
  assert.equal(s.m.get(TEAM_KEY), '[{"key":"tracker","source":"manual"},{"key":"handler-web","source":"manual"}]');
  assert.deepEqual(loadAdded(s), ['tracker', 'handler-web']);
  s.m.set(TEAM_KEY, '{not json');
  assert.deepEqual(loadAdded(s), []);
  s.m.set(TEAM_KEY, '{"a":1}');
  assert.deepEqual(loadAdded(s), []);
  assert.deepEqual(loadAdded(null), []);
  assert.doesNotThrow(() => saveAdded(null, ['x']));
  const boom = { get() { throw new Error('denied'); }, set() { throw new Error('denied'); } };
  assert.deepEqual(loadAdded(boom), []);
  assert.doesNotThrow(() => saveAdded(boom, ['x']));
});

test('Team: add / remove persist, notify, validate, and never remove a default', () => {
  const s = mapStore();
  const t = new Team(s);
  let n = 0; t.onChange(() => n++);
  assert.deepEqual(t.add('Tracker'), { ok: true, key: 'tracker' });
  assert.equal(t.add('tracker').ok, false);
  assert.equal(t.add('forger').ok, false);          // already a default
  assert.equal(t.add('no spaces').ok, false);
  assert.deepEqual(t.keys, [...DEFAULT_TEAM, 'tracker']);
  assert.deepEqual(new Team(s).added, ['tracker']);  // a second page load sees it
  assert.equal(t.remove('forger'), false);
  assert.equal(t.remove('tracker'), true);
  assert.equal(t.remove('tracker'), false);
  assert.equal(n, 2);
  assert.deepEqual(new Team(s).added, []);
});

test('Team works with no storage at all', () => {
  const t = new Team(null);
  assert.equal(t.add('tracker').ok, true);
  assert.equal(t.keys.at(-1), 'tracker');
});

test('agentsFrom with a team: defaults listed as standby, live ones not, extras only when added', () => {
  const none = agentsFrom([], seniorTitle, teamOf([]));
  assert.deepEqual(none.map((a) => a.key), ['handler', 'forger', 'sweeper', 'chameleon']);
  assert.deepEqual(none.map((a) => a.standby), [false, true, true, true]);
  const live = [{ id: 'f', kind: 'op', name: 'Forger', type: 'forger' }];
  const a = agentsFrom(live, seniorTitle, teamOf([]));
  assert.equal(a.find((x) => x.key === 'forger').standby, false);
  assert.equal(a.filter((x) => x.key === 'forger').length, 1);
  assert.ok(!a.some((x) => x.key === 'tracker'));
  const withTracker = agentsFrom(live, seniorTitle, teamOf(['tracker', 'handler-web']));
  assert.deepEqual(withTracker.filter((x) => x.standby).map((x) => x.key), ['sweeper', 'chameleon', 'tracker', 'handler-web']);
});

test('agentsFrom: a live operative off the team is still listed, as live', () => {
  const live = [{ id: 'c', kind: 'op', name: 'Counterintel', type: 'counterintel' }];
  const a = agentsFrom(live, seniorTitle, teamOf([]));
  const c = a.find((x) => x.key === 'counterintel');
  assert.ok(c && c.standby === false);
  // once it is gone it is not offered any more
  assert.ok(!agentsFrom([], seniorTitle, teamOf([])).some((x) => x.key === 'counterintel'));
});

test('agentsFrom without a team keeps the old live-only behaviour', () => {
  assert.deepEqual(agentsFrom([], seniorTitle).map((a) => a.key), ['handler']);
});

test('standbyKeys: roster standby merge', () => {
  assert.deepEqual(standbyKeys(teamOf([]), []), [...DEFAULT_TEAM]);
  assert.deepEqual(standbyKeys(teamOf(['tracker']), ['handler', 'forger', 'plugin:Tracker']), ['sweeper', 'chameleon']);
  assert.deepEqual(standbyKeys(teamOf([]), ['handler', 'forger', 'sweeper', 'chameleon', 'counterintel']), []);
  assert.equal(keyOfType('pkg:Forger'), 'forger');
});

const map = JSON.parse(readFileSync(new URL('../ops-room/map.json', import.meta.url), 'utf8'));
const delegate = (ops, session, type, agent = 'a1') => {
  ops.apply({ at: 1, event: 'SessionStart', session, project: 'p' });
  ops.apply({ at: 2, event: 'SubagentStart', session, project: 'p', agent, agentType: type });
};
const wired = (session, type, team = new Team(mapStore())) => {
  const ops = new Ops(new World(map));
  ops.onSpawn = (op, s) => { if (!String(s.id).startsWith('demo:')) team.autoJoin(op.type); };   // same wiring as main.js
  delegate(ops, session, type);
  return { ops, team };
};

test('auto-join: a spawned operative joins once, tagged spawned, and stays after its mission', () => {
  const s = mapStore();
  const team = new Team(s);
  let n = 0; team.onChange(() => n++);
  const { ops } = wired('real1', 'tracker', team);
  assert.deepEqual(team.keys.at(-1), 'tracker');
  assert.equal(team.sourceOf('tracker'), 'spawned');
  ops.apply({ at: 3, event: 'SubagentStop', session: 'real1', project: 'p', agent: 'a1', agentType: 'tracker' });
  assert.ok(team.keys.includes('tracker'));
  delegate(ops, 'real1', 'tracker', 'a2');           // spawned again: no second write
  assert.equal(n, 1);
  assert.equal(new Team(s).sourceOf('tracker'), 'spawned');
});

test('auto-join: defaults and already-added keys are left alone; demo sessions are ignored', () => {
  const { team } = wired('real2', 'forger');
  assert.equal(team.added.length, 0);
  const d = wired('demo:x:1', 'tracker');
  assert.deepEqual(d.team.added, []);
  assert.equal(d.ops.sessions.size, 1);
  assert.equal(new Team(null).autoJoin('under_score'), false);
});

test('legacy string storage loads as manual; mixed storage works', () => {
  const s = mapStore();
  s.m.set(TEAM_KEY, JSON.stringify(['tracker', { key: 'Spy', source: 'spawned' }, { key: 'bad key' }, 'forger']));
  const t = new Team(s);
  assert.deepEqual(t.added, ['tracker', 'spy']);
  assert.equal(t.sourceOf('tracker'), 'manual');
  assert.equal(t.sourceOf('spy'), 'spawned');
});

test('manual add of a spawned key turns it manual without a duplicate; spawned can be removed', () => {
  const t = new Team(mapStore());
  t.autoJoin('tracker');
  assert.equal(t.add('tracker').ok, true);
  assert.equal(t.sourceOf('tracker'), 'manual');
  assert.deepEqual(t.added, ['tracker']);
  t.autoJoin('plugin:Spy');
  assert.equal(t.sourceOf('spy'), 'spawned');
  assert.equal(t.remove('spy'), true);
  assert.deepEqual(t.added, ['tracker']);
});

test('shared key helper: Tactical and Office agree, including type-less entities', () => {
  const e = { kind: 'op', name: 'Plugin-Spy', type: 'pkg:Spy' };
  assert.equal(keyOfEntity(e), 'spy');
  assert.equal(agentsFrom([e], seniorTitle).at(-1).key, keyOfEntity(e));
  const n = { kind: 'op', name: 'Ghost' };
  assert.equal(agentsFrom([n], seniorTitle).at(-1).key, keyOfEntity(n));
  assert.deepEqual(standbyKeys(['ghost'], [keyOfEntity(n)]), []);
});

test('a removed spawned agent stays removed after a reload with snapshot replay; manual re-add works', () => {
  const s = mapStore();
  const first = wired('real3', 'tracker', new Team(s)).team;
  assert.equal(first.remove('tracker'), true);
  assert.deepEqual(JSON.parse(s.m.get(DISMISSED_KEY)), ['tracker']);
  const reloaded = wired('real3', 'tracker', new Team(s)).team;   // fresh page: the snapshot replays the delegation
  assert.deepEqual(reloaded.added, []);
  assert.equal(reloaded.add('tracker').ok, true);
  assert.equal(reloaded.sourceOf('tracker'), 'manual');
  assert.deepEqual(JSON.parse(s.m.get(DISMISSED_KEY)), []);
  assert.deepEqual(new Team(s).added, ['tracker']);
});

test('dismissed list: bad storage is safe, defaults stay unremovable', () => {
  const s = mapStore();
  s.m.set(DISMISSED_KEY, '{oops');
  const t = new Team(s);
  assert.deepEqual(t.dismissed, []);
  assert.equal(t.remove('forger'), false);
  assert.equal(s.m.get(DISMISSED_KEY), '{oops');
  assert.equal(t.autoJoin('tracker'), true);
});

test('generic built-in types never auto-join', () => {
  const t = new Team(mapStore());
  for (const g of GENERIC) assert.equal(t.autoJoin(g), false, g);
  assert.equal(t.autoJoin('Plugin:General-Purpose'), false);
  assert.deepEqual(t.added, []);
});

test('failed add keeps the dismissal; a successful one clears it', () => {
  const s = mapStore();
  const t = new Team(s);
  t.autoJoin('tracker'); t.remove('tracker');
  assert.equal(t.add('bad name').ok, false);
  assert.deepEqual(t.dismissed, ['tracker']);
  for (let i = 0; i < MAX_ADDED; i++) t.add('agent-' + i);
  assert.equal(t.add('tracker').ok, false);          // team full
  assert.deepEqual(t.dismissed, ['tracker']);
  t.remove('agent-0');
  assert.equal(t.add('tracker').ok, true);
  assert.deepEqual(t.dismissed, ['agent-0']);
});

test('a full team does not mark the key seen: it joins once a slot frees', () => {
  const t = new Team(mapStore());
  for (let i = 0; i < MAX_ADDED; i++) t.add('agent-' + i);
  assert.equal(t.autoJoin('tracker'), false);
  t.remove('agent-0');
  assert.equal(t.autoJoin('tracker'), true);
  assert.equal(t.sourceOf('tracker'), 'spawned');
});

test('a throwing onSpawn does not break Ops.apply: the op is still seated', () => {
  const ops = new Ops(new World(map));
  ops.onSpawn = () => { throw new Error('boom'); };
  assert.doesNotThrow(() => delegate(ops, 'real9', 'tracker'));
  const s = ops.sessions.get('real9');
  assert.equal(s.ops.length, 1);
  assert.ok(ops.ents.get(s.ops[0]).seat);
});

test('event types are normalized (case, prefix) or rejected (too long)', () => {
  const t = new Team(mapStore());
  assert.equal(t.autoJoin('Pkg:TRACKER'), true);
  assert.deepEqual(t.added, ['tracker']);
  assert.equal(t.autoJoin('x'.repeat(40)), false);
  assert.deepEqual(t.added, ['tracker']);
});

test('AGENT_INFO describes every default, known and later codename', () => {
  for (const k of [...DEFAULT_TEAM, ...KNOWN_CODENAMES, ...LATER_CODENAMES]) {
    const i = AGENT_INFO[k];
    assert.ok(i, k);
    assert.ok(i.name && i.does.length > 10, k);
    assert.ok(typeof i.writesCode === 'boolean' || typeof i.writesCode === 'string', k);
    assert.equal(typeof i.installed, 'boolean', k);
  }
  assert.ok(KNOWN_CODENAMES.every((k) => AGENT_INFO[k].installed));
  assert.ok(LATER_CODENAMES.every((k) => !AGENT_INFO[k].installed));
  assert.match(describe('tracker'), /Read-only/);
  assert.match(describe('forger'), /Writes code/);
  assert.equal(describe('nobody'), '');
  assert.equal(describe('constructor'), '');
  assert.equal(describe('__proto__'), '');
  assert.match(describe('handler'), /Small edits only/);
  assert.match(describe('chameleon'), /UI files only/);
  assert.match(describe('architect'), /Plans only/);
  assert.match(describe('archivist'), /Docs only/);
});
