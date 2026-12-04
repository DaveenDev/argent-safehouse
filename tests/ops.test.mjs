import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { World } from '../ops-room/world.js';
import { Ops, tickerText } from '../ops-room/state.js';

const map = JSON.parse(readFileSync(new URL('../ops-room/map.json', import.meta.url), 'utf8'));
const demo = readFileSync(new URL('../ops-room/demo.jsonl', import.meta.url), 'utf8')
  .split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));

test('every seat and spot is walkable and reachable from the entrance', () => {
  const w = new World(map);
  const door = w.spots.entrance[0];
  const all = [...w.deskSeats, ...Object.values(w.spots).flat()];
  for (const s of all) {
    assert.ok(w.walkable(s.x, s.y), `${s.id} at ${s.x},${s.y} is blocked`);
    assert.ok(w.path(door, s) !== null, `${s.id} at ${s.x},${s.y} is unreachable`);
  }
});

/** Run events through the state machine, simulating time between them. */
function play(events, until = Infinity) {
  const ops = new Ops(new World(map));
  let now = 0;
  for (const ev of events) {
    if (ev.at > until) break;
    while (now < ev.at) { now += 100; ops.tick(0.1, now); }
    ops.apply(ev);
  }
  for (let i = 0; i < 300; i++) { now += 100; ops.tick(0.1, now); }
  return ops;
}

test('demo: handler + operatives appear, move and leave', () => {
  const mid = play(demo, 35_000);
  const s1 = [...mid.sessions.values()].find((s) => s.id === 's1');
  assert.ok(s1, 'session s1 exists');
  const types = s1.ops.map((id) => mid.ents.get(id).type).sort();
  assert.deepEqual(types, ['counterintel', 'sweeper'], 'cartographer and forger left; sweeper (bg) and counterintel present');
  const s2h = mid.ents.get(mid.sessions.get('s2').handler);
  assert.equal(s2h.state, 'working');

  const end = play(demo);
  assert.equal(end.sessions.size, 0, 'all sessions ended');
  assert.equal(end.ents.size, 0, 'everyone walked out');
  assert.equal(end.taken.size, 0, 'all seats released');
});

test('ticker entries from demo sessions are tagged demo, live ones are not', () => {
  const ops = new Ops(new World(map));
  ops.apply({ event: 'SessionStart', session: 'demo:ab12:s1', at: 0, cwd: '/x/proj' });
  ops.apply({ event: 'SessionStart', session: 'real-1', at: 10, cwd: '/x/proj' });
  assert.ok(ops.log.length >= 2);
  const demoLine = ops.log.find((l) => l.kind === 'start' && l.demo);
  const liveLine = ops.log.find((l) => l.kind === 'start' && !l.demo);
  assert.ok(demoLine && liveLine, 'one tagged, one untagged');
  assert.equal(ops.log.filter((l) => l.demo).length, 1);
  assert.equal(tickerText(demoLine), `DEMO · ${demoLine.text}`);
  assert.equal(tickerText(liveLine), liveLine.text);
});

test('the 50-entry log cap still holds with the demo tag', () => {
  const ops = new Ops(new World(map));
  ops.apply({ event: 'SessionStart', session: 'demo:ab12:s1', at: 0, cwd: '/x/proj' });
  for (let i = 1; i < 80; i++) ops.apply({ event: 'UserPromptSubmit', session: 'demo:ab12:s1', at: i * 10 });
  assert.equal(ops.log.length, 50);
  assert.ok(ops.log.every((l) => l.demo === true));
});

test('replaying the same dead drop gives the same scene', () => {
  const snap = (o) => JSON.stringify([...o.ents.values()].map((e) => [e.type, e.state, e.x, e.y, e.seat?.id]));
  assert.equal(snap(play(demo, 40_000)), snap(play(demo, 40_000)));
});

test('instant (snapshot) replay settles everyone at their destination', () => {
  const ops = new Ops(new World(map));
  for (const ev of demo.filter((e) => e.at <= 30_000)) ops.apply(ev, { instant: true });
  ops.settle(30_000);
  for (const e of ops.ents.values()) {
    assert.equal(e.walking, false);
    assert.equal(e.x, e.goal.x); assert.equal(e.y, e.goal.y);
  }
  const s2h = ops.ents.get(ops.sessions.get('s2').handler);
  assert.equal(s2h.state, 'clearance', 'web handler waits at the Clearance Desk');
});

test('Notification sends the actor to the Clearance Desk; next tool brings it back', () => {
  const ops = new Ops(new World(map));
  ops.apply({ at: 0, event: 'SessionStart', session: 'x', project: 'p' }, { instant: true });
  ops.apply({ at: 1, event: 'Notification', session: 'x', note: 'needs permission' }, { instant: true });
  const h = ops.ents.get(ops.sessions.get('x').handler);
  assert.equal(h.state, 'clearance'); assert.equal(h.goal.kind, 'clearance');
  ops.apply({ at: 2, event: 'PostToolUse', session: 'x', tool: 'Bash' }, { instant: true });
  assert.equal(h.goal.kind, 'desk');
});

test('subagents without agent ids are matched first in, first out', () => {
  const ops = new Ops(new World(map));
  const I = { instant: true };
  ops.apply({ at: 0, event: 'SessionStart', session: 'x', project: 'p' }, I);
  ops.apply({ at: 1, event: 'PreToolUse', session: 'x', tool: 'Task', subagent: 'sweeper' }, I);
  ops.apply({ at: 2, event: 'PreToolUse', session: 'x', tool: 'Task', subagent: 'sweeper' }, I);
  const [first, second] = ops.sessions.get('x').ops;
  ops.apply({ at: 3, event: 'SubagentStop', session: 'x' }, I);
  ops.apply({ at: 4, event: 'PostToolUse', session: 'x', tool: 'Task', subagent: 'sweeper' }, I);
  assert.deepEqual(ops.sessions.get('x').ops, [second], 'SubagentStop + PostToolUse retire one operative, not two');
  assert.ok(!ops.ents.has(first));
});

test('a session keeps its project name when its shell moves into a subfolder', () => {
  const ops = new Ops(new World(map));
  ops.apply({ at: 0, event: 'SessionStart', session: 'x', project: 'api' }, { instant: true });
  ops.apply({ at: 1, event: 'PreToolUse', session: 'x', project: 'src', tool: 'Bash', target: 'ls' }, { instant: true });
  assert.equal(ops.sessions.get('x').project, 'api');
});

test('silent sessions go away after 30 min and are dropped after 6 h', () => {
  const ops = new Ops(new World(map));
  ops.apply({ at: 0, event: 'SessionStart', session: 'x', project: 'p' }, { instant: true });
  ops.tick(0.1, 31 * 60_000);
  assert.equal(ops.ents.get(ops.sessions.get('x').handler).away, true);
  ops.tick(0.1, 7 * 3600_000);
  assert.equal(ops.sessions.size, 0);
});
