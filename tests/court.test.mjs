// Office layout: the pickleball court room, the Range beside the Shredder, the Clearance Desk by the elevators,
// the 1v1 match between two real Handlers (court.js) and the residents' 2v2 scene (life.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { World } from '../ops-room/world.js';
import { Ops } from '../ops-room/state.js';
import { Range } from '../ops-room/range.js';
import { Court, MATCH_MIN_MS, MATCH_MAX_MS, REST_MS } from '../ops-room/court.js';
import { Life, isIdle, rallyBall } from '../ops-room/life.js';
import { COL, MIN_FIGURE_CONTRAST, luminance } from '../ops-room/scene-style.js';

const map = JSON.parse(readFileSync(new URL('../ops-room/map.json', import.meta.url), 'utf8'));
const furniture = (type) => map.furniture.find((f) => f.type === type);
const rectOf = (f) => ({ x: f.x, y: f.y, w: f.w ?? 1, h: f.h ?? 1 });

// ───────────────────────────── the map ─────────────────────────────

test('layout: three desk pods (24 seats), the old pod beside the Range is gone', () => {
  const w = new World(map);
  assert.equal(map.pods.length, 3);
  assert.equal(w.pods.length, 3);
  assert.equal(w.deskSeats.length, 24);
  assert.ok(!map.pods.some((p) => p.x === 20 && p.y === 25), 'no pod at 20,25');
});

test('court room: walls along y=20 and x=29, doors to the lobby and to the ops floor, the court is walkable', () => {
  const w = new World(map);
  const doors = new Set(['14,26', '27,20', '28,20']);
  for (let x = 14; x <= 29; x++) assert.equal(w.walkable(x, 20), doors.has(`${x},20`), `north wall ${x},20`);
  for (let y = 20; y <= 32; y++) assert.equal(w.walkable(29, y), false, `east wall 29,${y}`);
  for (let y = 21; y <= 32; y++) assert.equal(w.walkable(14, y), doors.has(`14,${y}`), `west wall 14,${y}`);
  for (const d of doors) { const [x, y] = d.split(',').map(Number); assert.equal(w.kind[w.idx(x, y)], 'door'); }
  const c = rectOf(furniture('pickleball'));
  assert.deepEqual(c, { x: 16, y: 24, w: 11, h: 5 });
  const net = rectOf(furniture('pickle_net'));
  assert.deepEqual(net, { x: 21, y: 24, w: 1, h: 5 }, 'the net spans the court on the centre line');
  for (let y = c.y; y < c.y + c.h; y++) for (let x = c.x; x < c.x + c.w; x++) assert.equal(w.walkable(x, y), x !== net.x, `court tile ${x},${y}: only the net tile is blocked`);
  const zone = w.zones.find((z) => z.id === 'court');
  assert.equal(zone.name, 'PICKLEBALL');
  assert.ok(c.x >= zone.x && c.x + c.w <= zone.x + zone.w && c.y >= zone.y && c.y + c.h <= zone.y + zone.h, 'the court lies in its zone');
});

test('court spots: 2 for 1v1, 4 for 2v2, all on the court, walkable and reachable from the entrance through the lobby door', () => {
  const w = new World(map);
  const c = rectOf(furniture('pickleball'));
  assert.equal(w.spots.pickle_1v1.length, 2);
  assert.equal(w.spots.pickle_2v2.length, 4);
  const entrance = w.spots.entrance[0];
  for (const s of [...w.spots.pickle_1v1, ...w.spots.pickle_2v2]) {
    assert.ok(s.x >= c.x && s.x < c.x + c.w && s.y >= c.y && s.y < c.y + c.h, `${s.id} is on the court`);
    const p = w.path(entrance, s);
    assert.notEqual(p, null, `${s.id} is unreachable from the entrance`);
    assert.ok(p.some((t) => t.x === 14 && t.y === 26), `${s.id}: residents walk in through the lobby door`);
  }
  // players face each other across the net, on opposite halves
  const net = c.x + c.w / 2;
  for (const s of w.spots.pickle_1v1) assert.equal(s.face, s.x + 0.5 < net ? 'r' : 'l');
  for (const s of w.spots.pickle_2v2) assert.equal(s.face, s.x + 0.5 < net ? 'r' : 'l');
  assert.equal(new Set(w.spots.pickle_2v2.map((s) => s.x + 0.5 < net)).size, 2, 'doubles stand on both halves');
});

test('court room is its own room: from the ops floor every route in goes through a door', () => {
  const w = new World(map);
  for (const s of w.spots.pickle_1v1) {
    const p = w.path({ x: 24, y: 19 }, s);
    assert.notEqual(p, null);
    assert.ok(p.some((t) => w.kind[w.idx(t.x, t.y)] === 'door'), 'crosses a door');
    assert.ok(p.some((t) => t.y === 20 && (t.x === 27 || t.x === 28)), 'through the ops-floor doors in the east margin');
  }
});

test('Clearance Desk: by the elevators, its spots face it and are reachable', () => {
  const w = new World(map);
  const desk = rectOf(furniture('reception'));
  assert.deepEqual(desk, { x: 8, y: 23, w: 4, h: 1 });
  const gap = (a, b) => ({ x: Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w)), y: Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h)) });
  const near = map.decor.filter((d) => d.type === 'elevator').some((d) => { const g = gap(desk, rectOf(d)); return g.x <= 1 && g.y <= 1; });
  assert.ok(near, 'within one tile of an elevator');
  assert.equal(w.spots.clearance.length, 6);
  for (const s of w.spots.clearance) {
    assert.ok(w.walkable(s.x, s.y), `${s.id} is blocked`);
    assert.notEqual(w.path(w.spots.entrance[0], s), null, `${s.id} is unreachable`);
    assert.ok(s.y > desk.y && s.y <= desk.y + 2, `${s.id} stands below the desk`);
  }
  const z = w.zones.find((x) => x.id === 'clearance');
  assert.ok(desk.x >= z.x && desk.x + desk.w <= z.x + z.w && desk.y >= z.y && desk.y + desk.h <= z.y + z.h);
});

test('Range lower right, beside the Shredder: four east-throwing lanes, nothing overlaps', () => {
  const ops = new Ops(new World(map));
  const range = new Range(ops, ops.world, { storage: null });
  assert.equal(range.lanes.length, 4);
  for (const lane of range.lanes) {
    assert.ok(lane.tx > lane.x0 + 24, 'the target is ahead of the thrower, east of the mark');
    assert.ok(range.back.x > lane.tx, 'the backboard is behind the target');
    assert.ok(lane.pick.x < lane.tx / 16 && lane.pick.x > lane.mark.x, 'the pick spot lies between the mark and the target');
  }
  const zone = (id) => map.zones.find((z) => z.id === id);
  const r = zone('range'), s = zone('shredder');
  assert.ok(r.x >= 30 && r.x + r.w <= s.x, 'the Range is left of the Shredder');
  assert.ok(r.y >= 28 && s.y >= 28, 'both in the lower right');
  const sh = rectOf(furniture('shredder'));
  assert.ok(sh.x >= s.x && sh.x < s.x + s.w && sh.y >= s.y && sh.y < s.y + s.h);
  for (const sp of ops.world.spots.shredder) assert.ok(sp.x >= s.x && sp.x < s.x + s.w, 'shredder spots stay in its zone');
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  for (let i = 0; i < map.zones.length; i++) for (let j = i + 1; j < map.zones.length; j++) {
    assert.ok(!hit(map.zones[i], map.zones[j]), `zones ${map.zones[i].id} and ${map.zones[j].id} overlap`);
  }
});

test('court colours stay in the spy palette and keep figures readable', () => {
  const dark = 0.04, light = 0.33;   // the luminance of dark and light figures (scene-style.js FLOOR)
  const L = luminance(COL.pbSurface);
  assert.ok((L + 0.05) / (dark + 0.05) >= MIN_FIGURE_CONTRAST, 'dark figures are readable on the court');
  assert.ok((light + 0.05) / (L + 0.05) >= MIN_FIGURE_CONTRAST, 'light figures are readable on the court');
  const spread = (hex) => { const n = parseInt(hex.slice(1), 16); const ch = [n >> 16, (n >> 8) & 255, n & 255]; return Math.max(...ch) - Math.min(...ch); };
  for (const k of ['pbSurface', 'pbKitchen', 'pbLine', 'pbNet', 'pbPost', 'pbBall']) assert.ok(spread(COL[k]) <= 100, `${k} is muted`);
});

// ───────────────────────────── 1v1 between real Handlers ─────────────────────────────

/** Ops + Court + Range on a simulated clock (100 ms ticks), wired like main.js. */
function rig(opts = {}) {
  const ops = new Ops(new World(map));
  const court = new Court(ops, ops.world, { seed: 4, ...opts });
  const range = new Range(ops, ops.world, { storage: null });
  range.courtHolds = (sid) => court.holds(sid);
  court.range = range;
  const r = {
    ops, court, range, now: 0,
    step(ms, each) { const end = r.now + ms; while (r.now < end) { r.now += 100; ops.tick(0.1, r.now); court.update(0.1, r.now); range.update(0.1, r.now); each?.(); } },
    ev(e) { const ev = { at: r.now, ...e }; ops.apply(ev); range.onEvent(ev); court.onEvent(ev); return ev; },
    handler(sid) { return ops.ents.get(ops.sessions.get(sid).handler); },
    idler(sid) { r.ev({ event: 'SessionStart', session: sid, project: sid }); r.step(4000); r.ev({ event: 'Stop', session: sid, project: sid }); },
    /** Another session keeps working (an event every 5 s) for `ms`. */
    busy(ms, each) { for (let t = 0; t < ms; t += 5000) { r.ev({ event: 'PreToolUse', session: 'w', project: 'w', tool: 'Read', target: 'x.js' }); r.step(Math.min(5000, ms - t), each); } },
    start() { r.ev({ event: 'SessionStart', session: 'w', project: 'w' }); },
  };
  return r;
}

/** Two idlers and a worker, run until the match is playing. */
function match() {
  const r = rig();
  r.start(); r.idler('a'); r.idler('b');
  let guard = 0;
  while (r.court.state()?.phase !== 'play' && guard++ < 120) r.busy(1000);
  assert.equal(r.court.state()?.phase, 'play', 'a match is playing');
  return r;
}

test('singles start only with two eligible break Handlers while another session works', () => {
  const r = rig();
  r.start(); r.idler('a');
  r.busy(40_000);
  assert.equal(r.court.state(), null, 'one idle Handler is not a match');
  assert.equal(r.court.started, 0);
  r.idler('b');
  r.busy(15_000);
  assert.equal(r.court.state(), null, 'not before the idle threshold (20 s) has passed');
  r.busy(20_000);
  assert.ok(r.court.state(), 'two idle Handlers and a busy office: a match');
  assert.deepEqual(r.court.state().players.sort(), ['a', 'b']);
  assert.equal(r.handler('a').state, 'play');
  assert.equal(r.handler('b').state, 'play');
  assert.ok(r.court.holds('a') && r.court.holds('b') && !r.court.holds('w'));
  assert.ok(r.ops.log.some((l) => l.kind === 'court'), 'a line in the Wire ticker');
});

test('the players walk to the 1v1 spots, face each other, and the match is 60 to 120 s', () => {
  const r = match();
  const [s0, s1] = r.ops.world.spots.pickle_1v1;
  const at = (sid) => { const h = r.handler(sid); return [h.x, h.y, h.face]; };
  const places = [at('a'), at('b')];
  assert.deepEqual(places.find((p) => p[0] === s0.x), [s0.x, s0.y, 'r']);
  assert.deepEqual(places.find((p) => p[0] === s1.x), [s1.x, s1.y, 'l']);
  const t0 = r.now;
  r.busy(MATCH_MAX_MS + 1000);
  assert.equal(r.court.state(), null, 'the match is over after at most 120 s');
  assert.ok(r.now - t0 >= 0);
  assert.ok(MATCH_MIN_MS === 60_000 && MATCH_MAX_MS === 120_000 && REST_MS === 30_000);
  assert.notEqual(r.handler('a').state, 'play', 'off the court: back in the lounge (or on to the Range)');
});

test('after a match the court rests 30 s, then the next match starts', () => {
  const r = match();
  let guard = 0;
  while (r.court.state() && guard++ < 400) r.busy(1000);
  assert.equal(r.court.state(), null);
  assert.equal(r.court.started, 1);
  r.busy(25_000);
  assert.equal(r.court.state(), null, 'resting');
  r.busy(15_000);
  assert.equal(r.court.started, 2, 'the next match after the rest');
});

test('no singles while the office is idle: nobody works, the two idle Handlers go to the Range instead', () => {
  const r = rig();
  r.idler('a'); r.idler('b');
  r.step(60_000);
  assert.equal(isIdle(r.ops, r.now, 20_000), true);
  assert.equal(r.court.started, 0);
  assert.equal(r.court.state(), null);
  assert.equal(r.range.stateOf('a')?.kind, 'train');
});

test('a new event takes a player off the court at once; the other player goes back to the lounge', () => {
  const r = match();
  r.ev({ event: 'UserPromptSubmit', session: 'a', project: 'a' });
  assert.equal(r.court.state(), null, 'the match ends in the same call');
  assert.equal(r.court.holds('a'), false);
  assert.equal(r.handler('a').state, 'briefed');
  assert.equal(r.handler('b').state, 'break', 'sent back to the lounge');
  assert.equal(r.handler('b').goal.kind, 'lounge');
  r.busy(25_000);
  assert.equal(r.court.state(), null, 'one idle Handler left: no match');
});

test('a duplicate Stop keeps the player on the court; an event that Ops leaves standing still ends the match', () => {
  const r = match();
  r.ev({ event: 'Stop', session: 'a', project: 'a' });
  assert.equal(r.handler('a').state, 'play');
  assert.ok(r.court.holds('a'));
  r.ev({ event: 'SubagentStart', session: 'b', project: 'b', agent: 'x1', agentType: 'sweeper' });
  assert.equal(r.court.state(), null);
  assert.notEqual(r.handler('b').state, 'play');
  assert.notEqual(r.handler('a').state, 'play');
});

test('when the whole office turns idle the match ends and the players leave the court', () => {
  const r = match();
  r.step(30_000);   // the worker stops: after 20 s of silence the office is idle
  assert.equal(r.court.state(), null);
  assert.ok(r.handler('a').state !== 'play' && r.handler('b').state !== 'play');
});

test('a Handler the lounge chat holds does not play; the court is not entered with the switch off', () => {
  const r = rig();
  r.court.hold = (h) => h.session === 'b';
  r.start(); r.idler('a'); r.idler('b');
  r.busy(40_000);
  assert.equal(r.court.state(), null, 'b is held');
  r.court.hold = null;
  r.busy(2_000);
  assert.ok(r.court.state());
  r.court.setEnabled(false);
  assert.equal(r.court.state(), null);
  assert.equal(r.handler('a').state, 'break');
  r.busy(60_000);
  assert.equal(r.court.state(), null, 'switched off');
});

test('the Range skips Handlers the court holds, and trains the others', () => {
  const r = rig();
  r.start();
  for (const id of ['a', 'b', 'c', 'd']) r.idler(id);
  r.busy(30_000);
  const players = r.court.state().players;
  assert.equal(players.length, 2);
  for (const sid of players) assert.equal(r.range.stateOf(sid), null, `${sid} is not at the Range`);
  const others = ['a', 'b', 'c', 'd'].filter((id) => !players.includes(id));
  for (const sid of others) assert.equal(r.range.stateOf(sid)?.kind, 'train', `${sid} trains`);

  // the hook alone, with no court: a held session never gets a lane
  const p = rig();
  p.court.setEnabled(false);
  p.range.courtHolds = (sid) => sid === 'a';
  p.idler('a'); p.idler('b');
  p.step(30_000);
  assert.equal(p.range.stateOf('a'), null);
  assert.equal(p.range.stateOf('b')?.kind, 'train');
});

test('the ball: none before a match, a rally over the net while it plays, still under reduced motion', () => {
  const r = rig();
  assert.equal(r.court.ball(1), null);
  const m = match();
  const c = rectOf(furniture('pickleball'));
  const a = { ...m.court.ball(0.3) }, b = { ...m.court.ball(0.9) };
  assert.notDeepEqual(a, b);
  for (const t of [0, 0.4, 0.8, 1.2, 2.5, 7.1]) {
    const q = m.court.ball(t);
    assert.ok(q.x >= c.x && q.x <= c.x + c.w && q.y >= c.y && q.y <= c.y + c.h, `ball on the court at t=${t}`);
    assert.ok(q.h > 0 && q.h < 1);
  }
  const calm = rig({ calm: () => true });
  calm.start(); calm.idler('a'); calm.idler('b');
  let guard = 0;
  while (calm.court.state()?.phase !== 'play' && guard++ < 120) calm.busy(1000);
  assert.deepEqual({ ...calm.court.ball(0.2) }, { ...calm.court.ball(0.9) });
  // the pure helper: over the net it is at its highest (a net is 0.55 tall), at the baseline players it is low
  const o = { x: 0, y: 0, h: 0 };
  rallyBall(o, c, 0.5 / 0.7, false);
  assert.ok(Math.abs(o.x - (c.x + c.w / 2)) < 1e-9 && o.h > 0.6, 'mid-court, above the net');
  rallyBall(o, c, 0, false);
  assert.ok(Math.abs(o.x - (c.x + 1.5)) < 1e-9 && o.h < 0.2, 'at the near baseline player');
});

test('SessionEnd forgets the ticker note, so a reused session id is noted again', () => {
  const r = match();
  assert.ok(r.court.noted.has('a') && r.court.noted.has('b'));
  r.ev({ event: 'SessionEnd', session: 'a', project: 'a' });
  assert.equal(r.court.noted.has('a'), false);
  assert.equal(r.court.noted.has('b'), true);
});

test('the Training Range checkbox also switches the court; the court starts as the Range does', async () => {
  const handlers = {};
  const el = (id) => ({ id, checked: true, value: '20', hidden: true, contains: () => false, setAttribute() {}, addEventListener: (ev, fn) => { handlers[`${id}:${ev}`] = fn; } });
  const els = Object.fromEntries(['settings', 'settings-pop', 'range-on', 'range-idle'].map((id) => [id, el(id)]));
  globalThis.document = { addEventListener() {} };
  const { mountRangeSettings } = await import('../ops-room/range-settings.js');
  const ops = new Ops(new World(map));
  const court = new Court(ops, ops.world, { enabled: false });
  const range = new Range(ops, ops.world, { storage: null, enabled: false });
  assert.equal(court.enabled, false);
  mountRangeSettings(range, (id) => els[id], court);
  els['range-on'].checked = true; handlers['range-on:change']();
  assert.deepEqual([range.enabled, court.enabled], [true, true]);
  els['range-on'].checked = false; handlers['range-on:change']();
  assert.deepEqual([range.enabled, court.enabled], [false, false]);
  delete globalThis.document;
});

test('pickleball players hold a silver paddle, ping-pong keeps its red one', async () => {
  const { drawAgent } = await import('../ops-room/render.js');
  const paddle = (kind) => {
    const fills = [];
    let style = '';
    const g = new Proxy({}, { get: (_, k) => (k === 'fillRect' ? () => fills.push(style) : () => {}), set: (_, k, v) => { if (k === 'fillStyle') style = v; return true; } });
    drawAgent(g, { id: 'r1', session: 'life', type: 'staff:forger', kind: 'resident', state: 'play', walking: false, face: 'r', dx: 0, alpha: 1, goal: { kind } }, 50, 50, 0, false);
    return fills;
  };
  assert.ok(paddle('pickle_2v2').includes('#aab2bd') && !paddle('pickle_2v2').includes('#c0392b'));
  assert.ok(paddle('pickle_1v1').includes('#aab2bd'));
  assert.ok(paddle('play').includes('#c0392b') && !paddle('play').includes('#aab2bd'));
});

// ───────────────────────────── 2v2 between residents ─────────────────────────────

test('a map without a court does not starve the other scenes (pickleDue needs the court and four spots)', () => {
  const bare = { ...map, furniture: map.furniture.filter((f) => f.type !== 'pickleball'), spots: { ...map.spots, pickle_2v2: [] } };
  const run = (m, ms) => { const ops = new Ops(new World(m)); const life = new Life(ops.world, ops, { seed: 11, storage: null }); for (let t = 0; t < ms; t += 100) { ops.tick(0.1, t); life.update(0.1, t); } return life.started; };
  const total = (s) => Object.values(s).reduce((a, b) => a + b, 0);
  const early = total(run(bare, 150_000)), late = total(run(bare, 600_000));
  assert.ok(late > early * 2, `scenes keep starting after 120 s (${early} -> ${late})`);
  assert.equal(run(bare, 600_000).pickle, undefined);
  assert.ok(run(map, 600_000).pickle > 0, 'with the court they play');
});

function office(opts = {}) {
  const ops = new Ops(new World(map));
  const life = new Life(ops.world, ops, { seed: 11, storage: null, ...opts });
  const r = { ops, life, now: 0, step(ms, each) { const end = r.now + ms; while (r.now < end) { r.now += 100; ops.tick(0.1, r.now); life.update(0.1, r.now); each?.(r.now); } } };
  return r;
}

test('the resident pickle scene needs four residents, stands on the 2v2 spots and runs only while the office is idle', () => {
  const few = office({ count: 3 });
  few.step(600_000);
  assert.equal(few.life.started.pickle, undefined, 'three residents cannot play 2v2');

  const o = office();
  const spots = o.ops.world.spots.pickle_2v2.map((s) => s.id);
  let seen = 0;
  o.step(900_000, () => {
    const sc = o.life.scenes.find((s) => s.type === 'pickle' && s.phase === 'act');
    if (!sc) return;
    seen++;
    assert.equal(sc.rs.length, 4);
    assert.deepEqual(sc.spots.map((s) => s.id).sort(), [...spots].sort());
    assert.ok(sc.rs.every((x) => x.state === 'play' && !x.walking), 'four players, paddles out');
    assert.ok(!o.life.scenes.some((s) => s.type === 'play'), 'ping-pong and pickleball share one ball: never together');
  });
  assert.ok(o.life.started.pickle > 0 && seen > 0, 'a 2v2 game happened');

  // real activity: everybody leaves, the scene is gone
  const p = office();
  p.step(60_000, () => {});
  p.ops.apply({ at: p.now, event: 'SessionStart', session: 'a', project: 'p' }, { instant: true });
  p.step(100);
  assert.equal(p.life.scenes.length, 0);
  assert.equal(p.life.courtBall(1), null);
});

test('the 2v2 ball: a rally over the court while they play, null otherwise, still when calm; the court shares it', () => {
  const c = rectOf(furniture('pickleball'));
  const o = office();
  const court = new Court(o.ops, o.ops.world, { seed: 1 });
  court.life = o.life;
  assert.equal(o.life.courtBall(0), null);
  assert.equal(court.ball(0), null);
  let checked = 0;
  o.step(900_000, () => {
    if (!o.life.scenes.some((s) => s.type === 'pickle' && s.phase === 'act')) { assert.equal(o.life.courtBall(1), null); return; }
    const a = { ...o.life.courtBall(0.3) }, b = { ...o.life.courtBall(0.9) };
    assert.notDeepEqual(a, b);
    assert.ok(a.x >= c.x && a.x <= c.x + c.w && a.y >= c.y && a.y <= c.y + c.h);
    assert.deepEqual({ ...court.ball(0.3) }, a, 'the Court hands out the residents ball');
    checked++;
  });
  assert.ok(checked > 0);
  const calm = office({ calm: () => true });
  let still = 0;
  calm.step(900_000, () => { if (calm.life.scenes.some((s) => s.type === 'pickle' && s.phase === 'act')) { still++; assert.deepEqual({ ...calm.life.courtBall(0.2) }, { ...calm.life.courtBall(0.9) }); } });
  assert.ok(still > 0);
});
