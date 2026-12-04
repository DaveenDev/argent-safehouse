import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { World } from '../ops-room/world.js';
import { Ops } from '../ops-room/state.js';
import {
  seniorTitle, slotAngle, seatPose, assignSeats, MAX_SEATS, pickSpeaker, pickSession,
  AutoEnter, isDelegation, loadAutoEnter, saveAutoEnter,
} from '../ops-room/tactical-state.js';

const map = JSON.parse(readFileSync(new URL('../ops-room/map.json', import.meta.url), 'utf8'));

test('senior titles, with a fallback for unknown types', () => {
  assert.equal(seniorTitle('forger'), 'Sr. Programmer');
  assert.equal(seniorTitle('counterintel'), 'Sr. Security Officer');
  assert.equal(seniorTitle('cartographer'), 'Sr. Recon Analyst');
  assert.equal(seniorTitle('sweeper'), 'QA Lead');
  assert.equal(seniorTitle('chameleon'), 'Sr. Designer');
  assert.equal(seniorTitle('tracker'), 'Sr. Debugger');
  assert.equal(seniorTitle('plugin:Forger'), 'Sr. Programmer');
  assert.equal(seniorTitle('general-purpose'), 'Sr. General-Purpose');
  assert.equal(seniorTitle(undefined), 'Sr. Operative');
});

test('slots alternate right and left of the Handler; the Handler faces the camera', () => {
  assert.equal(slotAngle(0), 0);
  assert.ok(slotAngle(1) > 0 && slotAngle(2) < 0 && slotAngle(1) === -slotAngle(2));
  assert.ok(slotAngle(3) > slotAngle(1));
  const h = seatPose(0, 3);
  assert.ok(Math.abs(h.x) < 1e-9 && Math.abs(h.z + 3) < 1e-9);
  assert.equal(h.face, 'd');
  assert.equal(seatPose(7, 3).face, 'l');    // far right of the arc looks left, at the orb
  assert.equal(seatPose(8, 3).face, 'r');
});

test('seats are stable while people come and go; new joiners fill the gaps', () => {
  const H = { id: 'h', kind: 'handler' };
  const a = assignSeats(null, [H, { id: 'a', kind: 'op' }, { id: 'b', kind: 'op' }, { id: 'c', kind: 'op' }]);
  assert.deepEqual([...a.seats], [['h', 0], ['a', 1], ['b', 2], ['c', 3]]);
  const b = assignSeats(a.seats, [H, { id: 'a', kind: 'op' }, { id: 'c', kind: 'op' }]);   // b leaves
  assert.equal(b.seats.get('a'), 1);
  assert.equal(b.seats.get('c'), 3);                                                        // c does not shuffle
  const c = assignSeats(b.seats, [H, { id: 'a', kind: 'op' }, { id: 'c', kind: 'op' }, { id: 'd', kind: 'op' }]);
  assert.equal(c.seats.get('d'), 2);                                                        // d takes the gap
  assert.equal(c.overflow, 0);
});

test('the Handler always takes the middle seat; extra operatives overflow', () => {
  const ops = Array.from({ length: 12 }, (_, i) => ({ id: `o${i}`, kind: 'op' }));
  const r = assignSeats(new Map(), [{ id: 'h', kind: 'handler' }, ...ops]);
  assert.equal(r.seats.get('h'), 0);
  assert.equal(r.seats.size, MAX_SEATS);
  assert.equal(r.overflow, 12 - (MAX_SEATS - 1));
  assert.equal(new Set(r.seats.values()).size, MAX_SEATS);
});

test('the most recent bubble speaks; ties go to the Handler; old lines fall silent', () => {
  const m = [{ id: 'h', at: 1000, text: 'briefing Forger' }, { id: 'f', at: 1000, text: 'new mission' }, { id: 's', at: 400, text: 'x' }];
  assert.deepEqual(pickSpeaker(m, 1500), { id: 'h', speaking: true, text: 'briefing Forger' });
  m[1].at = 2000;
  assert.equal(pickSpeaker(m, 2500).id, 'f');
  const idle = pickSpeaker(m, 2000 + 9000);
  assert.equal(idle.id, 'f'); assert.equal(idle.speaking, false);
  assert.deepEqual(pickSpeaker([{ id: 'h', at: 0 }], 5), { id: null, speaking: false, text: '' });
  assert.equal(pickSpeaker([], 5).id, null);
});

test('session pick: last delegating Handler, else most recently active', () => {
  const list = [{ id: 'a', lastAt: 5 }, { id: 'b', lastAt: 9 }];
  assert.equal(pickSession(list, 'a'), 'a');
  assert.equal(pickSession(list, 'gone'), 'b');
  assert.equal(pickSession(list), 'b');
  assert.equal(pickSession([]), null);
});

const task = (session, extra = {}) => ({ event: 'PreToolUse', session, tool: 'Task', subagent: 'forger', ...extra });

test('only a Handler delegating counts (Task or Agent, not a subagent)', () => {
  assert.ok(isDelegation(task('s')));
  assert.ok(isDelegation(task('s', { tool: 'Agent' })));
  assert.ok(!isDelegation(task('s', { agent: 'a1' })));
  assert.ok(!isDelegation({ event: 'PreToolUse', session: 's', tool: 'Read' }));
  assert.ok(!isDelegation({ event: 'PostToolUse', session: 's', tool: 'Task' }));
});

test('auto-enter: a delegation enters; off means never; in the room later ones re-focus', () => {
  const a = new AutoEnter(true);
  assert.deepEqual(a.onEvent(task('s1')), { action: 'enter', session: 's1' });
  a.entered();
  assert.deepEqual(a.onEvent(task('s2')), { action: 'focus', session: 's2' });
  a.pin();                                                   // the user picked a session by hand
  assert.equal(a.onEvent(task('s1')), null);
  const off = new AutoEnter(false);
  assert.equal(off.onEvent(task('s1')), null);
  assert.equal(off.lastDelegating, 's1');                    // still remembered for the manual button
});

test('auto-enter happens only while Command is shown; elsewhere it does nothing and queues nothing', () => {
  const a = new AutoEnter(true);
  assert.equal(a.onEvent(task('s1'), { officeShown: false }), null);
  assert.equal(a.inRoom, false);
  assert.equal(a.lastDelegating, 's1');
  assert.equal(a.onEvent({ event: 'Stop', session: 's1' }, { officeShown: true }), null);   // coming back brings no late jump
  assert.deepEqual(a.onEvent(task('s1'), { officeShown: true }), { action: 'enter', session: 's1' });   // a delegation seen on Command still enters
  a.entered();
  assert.deepEqual(a.onEvent(task('s2'), { officeShown: false }), { action: 'focus', session: 's2' });   // the room already open (hidden): only its session follows
  const main = readFileSync(new URL('../ops-room/main.js', import.meta.url), 'utf8');
  assert.match(main, /auto\.onEvent\(ev, \{ officeShown: officeVisible\(\) \}\)/);
});

test('manual exit: the same delegation does not pull the user back; a new one does', () => {
  const a = new AutoEnter(true);
  a.onEvent({ event: 'UserPromptSubmit', session: 's1' });
  a.onEvent(task('s1')); a.entered();
  a.exited({ manual: true, session: 's1' });
  assert.equal(a.onEvent(task('s1', { subagent: 'sweeper' })), null);   // parallel Task in the same run
  assert.equal(a.onEvent(task('s1', { subagent: 'tracker' })), null);
  a.onEvent({ event: 'Stop', session: 's1' });                          // the run ends...
  a.onEvent({ event: 'UserPromptSubmit', session: 's1' });
  assert.deepEqual(a.onEvent(task('s1')), { action: 'enter', session: 's1' });   // ...a new delegation may re-enter
});

test('an automatic exit (session gone) does not silence later delegations', () => {
  const a = new AutoEnter(true);
  a.onEvent(task('s1')); a.entered(); a.exited({ manual: false });
  assert.deepEqual(a.onEvent(task('s1')), { action: 'enter', session: 's1' });
});

test('auto-enter setting: default ON, persisted, survives broken storage', () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  assert.equal(loadAutoEnter(storage), true);
  saveAutoEnter(false, storage);
  assert.equal(loadAutoEnter(storage), false);
  saveAutoEnter(true, storage);
  assert.equal(loadAutoEnter(storage), true);
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.equal(loadAutoEnter(broken), true);
  assert.doesNotThrow(() => saveAutoEnter(false, broken));
  assert.equal(loadAutoEnter(null), true);
});

test('with the real Ops: Handler + live operatives are the members; the zone is renamed', () => {
  assert.equal(map.zones.find((z) => z.id === 'briefing').name, 'TACTICAL OPS ROOM');
  const ops = new Ops(new World(map));
  let at = 1000;
  const ev = (e) => ops.apply({ at: (at += 100), session: 's', project: 'api', ...e });
  ev({ event: 'SessionStart' });
  ev(task('s', { project: 'api' }));
  ev({ event: 'SubagentStart', agent: 'a1', agentType: 'forger' });
  const s = ops.sessions.get('s');
  const live = [ops.ents.get(s.handler), ...s.ops.map((id) => ops.ents.get(id))].filter((e) => e && !e.leaving);
  assert.deepEqual(live.map((e) => e.kind), ['handler', 'op']);
  assert.equal(seniorTitle(live[1].type), 'Sr. Programmer');
  const sp = pickSpeaker(live.map((e) => ({ id: e.id, at: e.bubble?.at ?? 0, text: e.bubble?.text })), at + 50);
  assert.ok(sp.id && sp.speaking);
});

test('pinning (typing or picking a session) stops delegations from switching the focus', () => {
  const a = new AutoEnter(true);
  a.onEvent(task('s1')); a.entered();
  a.pin('s1');
  assert.equal(a.onEvent(task('s2')), null);
  assert.equal(a.lastDelegating, 's2');                       // remembered, just not followed
});

test('the pin is dropped when the pinned session ends; other sessions ending leave it alone', () => {
  const a = new AutoEnter(true);
  a.onEvent(task('s1')); a.entered();
  a.pin('s1');
  a.onEvent({ event: 'SessionEnd', session: 's2' });
  assert.equal(a.pinned, true);
  a.onEvent({ event: 'SessionEnd', session: 's1' });
  assert.equal(a.pinned, false);
  assert.deepEqual(a.onEvent(task('s3')), { action: 'focus', session: 's3' });
  a.pin('s3'); a.unpin();
  assert.deepEqual(a.onEvent(task('s4')), { action: 'focus', session: 's4' });
});

test('duplicateAliases: only a shared codename gets a stable, distinct alias; the Handler never does', async () => {
  const { duplicateAliases, ALIASES } = await import('../ops-room/tactical-state.js');
  const m = [{ id: 'h', kind: 'handler' }, { id: 'a1', type: 'forger', name: 'Forger' }, { id: 'a2', type: 'plugin:forger', name: 'Forger' }, { id: 's1', type: 'sweeper', name: 'Sweeper' }];
  const r = duplicateAliases(m);
  assert.deepEqual([...r.keys()].sort(), ['a1', 'a2']);
  assert.notEqual(r.get('a1'), r.get('a2'));
  assert.ok(ALIASES.includes(r.get('a1')));
  assert.equal(duplicateAliases(m).get('a1'), r.get('a1'));
  assert.equal(duplicateAliases(m.slice(0, 2)).size, 0);
});
