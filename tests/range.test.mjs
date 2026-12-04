import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { World } from '../ops-room/world.js';
import { Ops, AWAY_MS } from '../ops-room/state.js';
import { Range, skillOf } from '../ops-room/range.js';

const map = JSON.parse(readFileSync(new URL('../ops-room/map.json', import.meta.url), 'utf8'));
const fixture = readFileSync(new URL('../wire/fixtures/range-demo.jsonl', import.meta.url), 'utf8')
  .split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));

/** Ops + Range on a simulated clock (100 ms ticks), mirroring main.js: apply -> onEvent, tick -> update. */
function rig(opts = {}) {
  const ops = new Ops(new World(map));
  const range = new Range(ops, ops.world, { storage: null, ...opts });
  const r = {
    ops, range, now: 0,
    step(ms) { const end = r.now + ms; while (r.now < end) { r.now += 100; ops.tick(0.1, r.now); range.update(0.1, r.now); } },
    ev(e) { const ev = { at: r.now, ...e }; ops.apply(ev); range.onEvent(ev); },
    handler(sid) { return ops.ents.get(ops.sessions.get(sid).handler); },
    /** Session starts, works briefly, stops, and gets to its lounge spot. */
    idler(sid, project = sid) {
      r.ev({ event: 'SessionStart', session: sid, project });
      r.step(4000);
      r.ev({ event: 'Stop', session: sid, project });
    },
  };
  return r;
}

const laneOf = (r, sid) => r.range.stateOf(sid)?.lane;

test('an agent idle for 20 s after Stop walks to a lane mark and throws', () => {
  const r = rig();
  r.idler('a');
  r.step(19_000);
  assert.equal(r.handler('a').state, 'break', 'not training at 19 s');
  assert.equal(r.range.stateOf('a'), null);
  r.step(1_500);
  const h = r.handler('a');
  assert.equal(h.state, 'training');
  assert.equal(r.range.stateOf('a').kind, 'train');
  r.step(15_000);
  const mark = r.ops.world.spots.range[laneOf(r, 'a')];
  assert.ok(Math.abs(h.x - mark.x) < 1e-6 || h.walking, 'stands on its mark (or is walking the lane)');
  assert.ok(r.range.thrown > 0, 'projectiles were spawned');
  r.step(60_000);
  assert.ok(r.range.thrown >= 6);
});

test('scores accumulate on the board for a skilled agent', () => {
  const r = rig();
  r.idler('a', 'api');
  r.step(20_000 + 120_000);
  const top = r.range.topScores();
  assert.equal(top.length, 1);
  assert.equal(top[0][0], 'Handler·api');
  assert.ok(top[0][1] > 0);
});

test('operatives never train', () => {
  const r = rig();
  r.ev({ event: 'SessionStart', session: 'a', project: 'p' });
  r.step(3000);
  r.ev({ event: 'PreToolUse', session: 'a', project: 'p', tool: 'Task', subagent: 'sweeper' });
  r.step(3000);
  r.ev({ event: 'SubagentStop', session: 'a', project: 'p', agentType: 'sweeper' });
  r.ev({ event: 'Stop', session: 'a', project: 'p' });
  r.step(40_000);
  for (const rec of r.range.recs.values()) assert.equal(r.ops.ents.get(rec.h).kind, 'handler');
  assert.ok(![...r.ops.ents.values()].some((e) => e.kind === 'op' && (e.state === 'training' || e.state === 'watching')));
});

test('5 idle agents: 4 train on distinct lanes, the 5th watches', () => {
  const r = rig();
  for (const id of ['a', 'b', 'c', 'd', 'e']) r.idler(id);
  r.step(26_000);
  const recs = ['a', 'b', 'c', 'd', 'e'].map((id) => r.range.stateOf(id));
  assert.equal(recs.filter((x) => x?.kind === 'train').length, 4);
  assert.equal(recs.filter((x) => x?.kind === 'watch').length, 1);
  assert.equal(new Set(recs.filter((x) => x.kind === 'train').map((x) => x.lane)).size, 4);
  const states = ['a', 'b', 'c', 'd', 'e'].map((id) => r.handler(id).state).sort();
  assert.deepEqual(states, ['training', 'training', 'training', 'training', 'watching']);
});

test('a watcher is promoted when a lane frees', () => {
  const r = rig();
  for (const id of ['a', 'b', 'c', 'd', 'e']) r.idler(id);
  r.step(26_000);
  const watcher = ['a', 'b', 'c', 'd', 'e'].find((id) => r.range.stateOf(id).kind === 'watch');
  const trainer = ['a', 'b', 'c', 'd', 'e'].find((id) => id !== watcher);
  const lane = laneOf(r, trainer);
  r.ev({ event: 'UserPromptSubmit', session: trainer, project: trainer });
  assert.equal(r.range.stateOf(watcher).kind, 'train', 'promoted in the same call');
  assert.equal(laneOf(r, watcher), lane);
  assert.equal(r.handler(watcher).state, 'training');
});

test('watchers cheer now and then', () => {
  const r = rig();
  for (const id of ['a', 'b', 'c', 'd', 'e']) r.idler(id);
  r.step(26_000);
  const watcher = ['a', 'b', 'c', 'd', 'e'].find((id) => r.range.stateOf(id).kind === 'watch');
  let cheered = false;
  for (let i = 0; i < 200 && !cheered; i++) { r.step(500); cheered = r.handler(watcher).bubble?.icon === '👏'; }
  assert.ok(cheered);
});

test('a prompt interrupts in the same call: state briefed, goal is the desk, no new throws', () => {
  const r = rig();
  r.idler('a');
  r.step(30_000);
  assert.equal(r.handler('a').state, 'training');
  // let a throw fly, then interrupt
  let guard = 0;
  while (!r.range.pool.some((p) => p.on && p.state === 1) && guard++ < 600) r.step(100);
  assert.ok(r.range.pool.some((p) => p.on && p.state === 1), 'something is in flight');
  const thrown = r.range.thrown;
  r.ev({ event: 'UserPromptSubmit', session: 'a', project: 'a' });
  const h = r.handler('a');
  assert.equal(h.state, 'briefed');
  assert.equal(h.goal.kind, 'desk');
  assert.equal(r.range.stateOf('a'), null);
  assert.equal(r.range.laneOwner.filter(Boolean).length, 0);
  const board = JSON.stringify(r.range.board);
  r.step(1_500);
  assert.equal(r.range.thrown, thrown, 'no new throws');
  assert.equal(r.range.pool.filter((p) => p.on && p.state === 1).length, 0, 'in-flight projectiles finished or vanished');
  assert.equal(JSON.stringify(r.range.board), board, 'vanished projectiles score nothing');
  r.step(3_000);
  assert.equal(r.range.pool.filter((p) => p.on).length, 0);
});

test('Notification sends the agent straight from the Range to the Clearance Desk; Task goes to the Tactical Operations Room', () => {
  const r = rig();
  r.idler('a'); r.idler('b');
  r.step(30_000);
  assert.equal(r.handler('a').state, 'training');
  r.ev({ event: 'Notification', session: 'a', project: 'a', note: 'needs permission' });
  assert.equal(r.handler('a').state, 'clearance');
  assert.equal(r.handler('a').goal.kind, 'clearance');
  r.ev({ event: 'PreToolUse', session: 'b', project: 'b', tool: 'Task', subagent: 'sweeper' });
  assert.equal(r.handler('b').state, 'briefing');
  assert.equal(r.handler('b').goal.kind, 'briefing');
});

test('an event Ops does not route to the handler (SubagentStart) still ends training', () => {
  const r = rig();
  r.idler('a');
  r.step(30_000);
  r.ev({ event: 'SubagentStart', session: 'a', project: 'a', agent: 'x1', agentType: 'sweeper' });
  assert.notEqual(r.handler('a').state, 'training');
  assert.equal(r.range.stateOf('a'), null);
  assert.equal(r.handler('a').goal.kind, 'desk');
});

test('a duplicate Stop keeps training', () => {
  const r = rig();
  r.idler('a');
  r.step(30_000);
  r.ev({ event: 'Stop', session: 'a', project: 'a' });
  assert.equal(r.handler('a').state, 'training');
  assert.ok(r.range.stateOf('a'));
});

test('SessionEnd while training walks the agent out', () => {
  const r = rig();
  r.idler('a');
  r.step(30_000);
  r.ev({ event: 'SessionEnd', session: 'a' });
  assert.equal(r.range.stateOf('a'), null);
  assert.ok([...r.ops.ents.values()][0].leaving);
  r.step(30_000);
  assert.equal(r.ops.ents.size, 0);
});

test('after 30 minutes of silence the agent leaves the Range for its desk and is away', () => {
  const r = rig();
  r.idler('a');
  r.step(30_000);
  assert.equal(r.handler('a').state, 'training');
  r.step(AWAY_MS);
  const h = r.handler('a');
  assert.equal(r.range.stateOf('a'), null);
  assert.equal(h.goal.kind, 'desk');
  assert.equal(h.away, true);
});

test('turning the Range off sends agents to their desks; on again resumes', () => {
  const r = rig();
  r.idler('a'); r.idler('b');
  r.step(30_000);
  r.range.setEnabled(false);
  assert.equal(r.range.recs.size, 0);
  for (const id of ['a', 'b']) assert.equal(r.handler(id).goal.kind, 'desk');
  r.step(60_000);
  for (const id of ['a', 'b']) assert.notEqual(r.handler(id).state, 'training');
  assert.equal(r.range.pool.filter((p) => p.on).length, 0, 'projectiles are gone');
  r.range.setEnabled(true);
  r.step(1_000);
  assert.equal(r.range.recs.size, 2, 'idle agents are picked up again');
});

test('with the Range off, Stop still sends agents to the lounge as before', () => {
  const r = rig({ enabled: false });
  r.idler('a');
  r.step(60_000);
  assert.equal(r.handler('a').state, 'break');
  assert.equal(r.handler('a').goal.kind, 'lounge');
});

test('Idle after is configurable', () => {
  const r = rig({ idleAfterMs: 10_000 });
  r.idler('a');
  r.step(11_000);
  assert.equal(r.handler('a').state, 'training');
  r.range.setIdleAfter(60_000);
  assert.equal(r.range.idleAfterMs, 60_000);
});

test('the pool never exceeds 16 and the ticker has one Range line and no throw lines per idle period', () => {
  const r = rig();
  for (const id of ['a', 'b', 'c', 'd']) r.idler(id);
  let max = 0;
  for (let i = 0; i < 3000; i++) { r.step(100); max = Math.max(max, r.range.pool.filter((p) => p.on).length); }
  assert.ok(max <= 16 && max > 0);
  assert.equal(r.range.pool.length, 16);
  assert.equal(r.range.fx.length, 12);
  const lines = r.ops.log.map((l) => `${l.who} ${l.text}`);
  assert.equal(r.ops.log.filter((l) => l.text === 'went to the Range').length, 4, 'one per agent');
  assert.ok(!lines.some((l) => /throw|shuriken|kunai|score/i.test(l)));
});

test('nobody at the Range and nothing in the air: update does no work', () => {
  const r = rig();
  r.ev({ event: 'SessionStart', session: 'a', project: 'p' });
  r.step(3000);
  const clock = r.range.clock;
  r.step(5000);
  assert.equal(r.range.clock, clock, 'animation clock did not advance');
});

test('skill is stable per session id and within 0.55..0.90', () => {
  for (const id of ['a', 'b', 'session-123', 'x'.repeat(40)]) {
    const s = skillOf(id);
    assert.equal(s, skillOf(id));
    assert.ok(s >= 0.55 && s <= 0.9, String(s));
  }
});

test('higher skill scores more on average (monotonic accuracy)', () => {
  const total = (skill) => {
    const r = rig();
    r.idler('a');
    r.step(21_000);
    const rec = r.range.recs.get('a');
    rec.skill = skill;
    let sum = 0;
    for (let i = 0; i < 300; i++) {
      r.range.setIdleAfter(1e9);
      rec.weapon = 0; rec.relLeft = 1; rec.setLeft = 9; rec.roundLeft = 9;
      r.range.pool.forEach((p) => { p.on = false; }); r.range.liveP = 0;
      r.range.thrown = 0;
      // spawn through the public path: one throw straight from the phase machine
      rec.phase = 'windup'; rec.t = 0;
      r.step(100);
      sum += r.range.pool.filter((p) => p.on).reduce((a, p) => a + p.pts, 0);
    }
    return sum;
  };
  assert.ok(total(0.9) > total(0.55));
});

test('board resets when the day changes and survives a bad storage', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const r = rig({ storage });
  r.range.board = { day: '1999-01-01', best: { x: 9 } };
  r.range.wall = Date.now();
  r.range.boardV++;
  // a score on a new day wipes the old board
  r.idler('a');
  r.step(120_000);
  assert.ok(!('x' in r.range.board.best));
  const saved = JSON.parse(store.get('argent.range') ?? '{}');
  assert.equal(typeof saved.day, 'string');
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const r2 = rig({ storage: broken });
  r2.idler('a');
  assert.doesNotThrow(() => r2.step(120_000));
});

test('board resets at midnight even when nobody scores', () => {
  const r = rig();
  r.range.board = { day: '1999-01-01', best: { x: 9 } };
  const v = r.range.boardV;
  r.step(1_000);
  assert.notEqual(r.range.board.day, '1999-01-01');
  assert.deepEqual(r.range.board.best, {});
  assert.ok(r.range.boardV > v, 'board canvas cache invalidated');
});

test('range-demo fixture: 3 train, one returns to its desk on a prompt, one goes to Clearance on a Notification', () => {
  const r = rig();
  const seen = { trained: new Set(), prompt: null, note: null };
  let i = 0;
  while (r.now < 100_000) {
    while (i < fixture.length && fixture[i].at <= r.now) {
      r.ev({ ...fixture[i], at: r.now }); i++;
      if (fixture[i - 1].event === 'UserPromptSubmit' && fixture[i - 1].at > 30_000) seen.prompt = r.handler('r2');
      if (fixture[i - 1].event === 'Notification') seen.note = r.handler('r3');
    }
    if (r.now === 47_000) for (const id of ['r1', 'r2', 'r3']) if (r.range.stateOf(id)?.kind === 'train') seen.trained.add(id);
    r.step(100);
  }
  assert.equal(seen.trained.size, 3, 'all three trained before the interrupts');
  assert.equal(seen.prompt.state, 'briefed');
  assert.equal(seen.prompt.goal.kind, 'desk');
  assert.equal(seen.note.state, 'clearance');
  assert.equal(seen.note.goal.kind, 'clearance');
  assert.equal(r.handler('r1').state, 'training', 'the quiet one is still at the Range');
  assert.equal(fixture.length, 17);
});

test('drawing paths (2D layer, screen, 3D overlay) run against a stub canvas', () => {
  const calls = [];
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : (...a) => { calls.push(k); return k === 'measureText' ? { width: 5 } : undefined; }),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const canvas = () => ({ width: 0, height: 0, getContext: () => ctx });
  globalThis.document = { createElement: canvas };
  try {
    const r = rig();
    r.idler('a', 'api'); r.idler('b', 'web');
    r.step(40_000);
    const view = { scale: 3, ox: 0, oy: 0 };
    const project = (x, h, z) => ({ x: x * 20 + z * 4, y: z * 14 - h * 12 });
    let drew = 0;
    for (let i = 0; i < 400; i++) {
      r.step(100);
      r.range.drawWorld(ctx, r.now, r.now / 1000);
      r.range.drawScreen(ctx, view, r.now / 1000);
      r.range.drawOverlay3D(ctx, project, r.now / 1000);
      drew++;
    }
    assert.ok(calls.includes('drawImage') && calls.includes('fillText'));
    assert.equal(drew, 400);
  } finally { delete globalThis.document; }
});
