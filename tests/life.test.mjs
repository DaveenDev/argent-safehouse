import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { World } from '../ops-room/world.js';
import { Ops } from '../ops-room/state.js';
import { Kanban } from '../ops-room/tactical-kanban.js';
import { stageSummary } from '../ops-room/a11y.js';
import { bubbleOf } from '../ops-room/render.js';
import { Life, RESIDENTS, TALK, PLAY_TALK, TALK_MAX, COUNT, isIdle, loadLifeEnabled, STORE_KEY, seeded } from '../ops-room/life.js';
import { WorkChat, REVIEWS, GOT_IT, SYNC } from '../ops-room/work-chat.js';

const map = JSON.parse(readFileSync(new URL('../ops-room/map.json', import.meta.url), 'utf8'));
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), m }; };
const story = (id, title) => ({ id, title, source: 'Src', category: 'tech', mood: 'tech', url: `https://ex.test/${id}`, publishedAt: 0, summary: '', score: 50 });

/** Ops + Life on a simulated clock (100 ms ticks), wired like main.js. */
function office(opts = {}) {
  const ops = new Ops(new World(map));
  const life = new Life(ops.world, ops, { seed: 11, storage: null, ...opts });
  const r = {
    ops, life, now: 0, seen: [],
    step(ms, each) { const end = r.now + ms; while (r.now < end) { r.now += 100; ops.tick(0.1, r.now); life.update(0.1, r.now); each?.(r.now); } },
    ev(e, instant = false) { const ev = { at: r.now, ...e }; ops.apply(ev, { instant }); return ev; },
  };
  return r;
}
const sig = (life) => JSON.stringify(life.list.map((x) => [x.id, +x.x.toFixed(2), +x.y.toFixed(2), x.scene?.type ?? null, x.bubble?.text ?? null]));

test('seven residents with their own generic names appear when the office is idle, one after another', () => {
  const o = office();
  assert.equal(o.life.list.length, 0);
  o.step(5_000);
  assert.equal(o.life.list.length, 0, 'not before the idle gate (6 s) has passed');
  o.step(6_000);
  assert.ok(o.life.list.length >= 1 && o.life.list.length < COUNT, 'they arrive one at a time');
  o.step(40_000);
  assert.equal(o.life.list.length, 7);
  assert.equal(new Set(o.life.list.map((r) => r.name)).size, 7);
  assert.deepEqual(RESIDENTS.map((r) => r.name), ['Ada', 'Bo', 'Cy', 'Di', 'Eli', 'Flo', 'Gus']);
  assert.ok(o.life.list.every((r) => r.kind === 'resident' && r.ambient), 'marked as ambient staff, not an agent role');
});

test('court spots stay reserved: a resident called over to a chat never stands on one', () => {
  const o = office();
  o.step(60_000);
  const courtSpots = new Set([...o.ops.world.spots.pickle_1v1, ...o.ops.world.spots.pickle_2v2].map((s) => `${s.x},${s.y}`));
  assert.ok(courtSpots.size >= 4);
  const goals = [];
  for (const target of [{ x: 18, y: 26 }, { x: 18, y: 25 }, { x: 24, y: 26 }, { x: 24, y: 27 }, { x: 17, y: 26 }]) {
    const r = o.life.summon(target, o.now);
    if (r) goals.push(`${r.goal.x},${r.goal.y}`);
  }
  assert.ok(goals.length >= 3, 'residents did come over');
  for (const g of goals) assert.equal(courtSpots.has(g), false, `a resident was sent to the court spot ${g}`);
});

test('the scheduler is deterministic for a seed, and differs for another', () => {
  const run = (seed) => { const o = office({ seed }); const out = []; o.step(150_000, (t) => { if (t % 5000 === 0) out.push(sig(o.life)); }); return out.join('|'); };
  assert.equal(run(5), run(5));
  assert.notEqual(run(5), run(6));
  const a = seeded(9), b = seeded(9);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
});

test('over a few minutes the scenes cover coffee, news, play, huddle and sit or wander, each 20 to 60 s', () => {
  const o = office({ stories: () => [story('s1', 'A tool explains its own errors'), story('s2', 'Bridge opens')] });
  const lengths = {};
  const open = new Map();
  o.step(600_000, (t) => {
    for (const sc of o.life.scenes) if (sc.phase === 'act' && !open.has(sc)) open.set(sc, t);
    for (const [sc, t0] of [...open]) if (!o.life.scenes.includes(sc)) { (lengths[sc.type] ??= []).push((t - t0) / 1000); open.delete(sc); }
  });
  for (const k of ['coffee', 'news', 'play', 'huddle']) assert.ok(o.life.started[k] > 0, `${k} scene ran`);
  assert.ok((o.life.started.sit ?? 0) + (o.life.started.wander ?? 0) > 0, 'one resident idles');
  for (const [k, list] of Object.entries(lengths)) {
    if (k === 'wander') continue;
    for (const s of list) assert.ok(s >= 19 && s <= 62, `${k} lasted ${s}s`);
  }
});

test('spots are reserved once and released: no two residents share one, nothing leaks', () => {
  const o = office();
  o.step(240_000, () => {
    const spots = o.life.list.filter((r) => r.spot).map((r) => r.spot.id);
    assert.equal(new Set(spots).size, spots.length, 'a spot has one resident');
    assert.equal(o.life.taken.size, spots.length, 'every reservation belongs to a resident');
    for (const [sid, rid] of o.life.taken) assert.equal(o.life.byId.get(rid)?.spot?.id, sid);
    assert.equal(o.ops.taken.size, 0, 'the real reservation map is never written');
  });
  o.life.setEnabled(false);
  assert.equal(o.life.taken.size, 0);
});

test('a real agent wins a spot: scenes skip taken spots and abandon a scene whose spot gets taken', () => {
  const o = office();
  for (const s of o.ops.world.spots.coffee) o.ops.taken.set(s.id, 'e99');
  o.step(300_000);
  assert.equal(o.life.started.coffee, undefined, 'no coffee scene while a real agent holds the coffee spots');
  const o2 = office();
  let live = null;
  while (!live && o2.now < 600_000) { o2.step(100); live = o2.life.scenes.find((s) => s.phase === 'act') ?? null; }
  assert.ok(live, 'a scene reached its act phase');
  o2.ops.taken.set(live.spots[0].id, 'e1');
  o2.life.update(0.1, o2.now + 100);
  assert.ok(!o2.life.scenes.includes(live), 'the scene is abandoned');
  for (const r of live.rs) { assert.equal(r.scene, null); assert.equal(r.spot, null); }
});

test('residents leave when real activity starts, and come back when the office is idle again', () => {
  const o = office();
  o.step(60_000);
  assert.equal(o.life.list.length, 7);
  o.ev({ event: 'SessionStart', session: 'a', project: 'p' });
  o.step(100);
  assert.ok(o.life.list.every((r) => r.mode === 'leaving'), 'everybody heads for the door at once');
  assert.equal(o.life.scenes.length, 0);
  o.step(60_000, (t) => { if (t % 5000 === 0) o.ev({ event: 'UserPromptSubmit', session: 'a', project: 'p' }); });   // the session stays busy
  assert.equal(o.life.list.length, 0, 'all gone through the entrance');
  assert.equal(o.life.taken.size, 0);
  o.ev({ event: 'Stop', session: 'a', project: 'p' });
  o.step(15_000);
  assert.equal(o.life.list.length, 0, 'not while the Range threshold (20 s) has not passed');
  o.step(40_000);
  assert.ok(o.life.list.length > 0, 'back once the office is idle');
});

test('isIdle: zero sessions, recent events and a pending Clearance', () => {
  const o = office();
  assert.equal(isIdle(o.ops, 1000, 20_000), true);
  o.ev({ event: 'SessionStart', session: 'a', project: 'p' }, true);
  assert.equal(isIdle(o.ops, o.now + 5_000, 20_000), false);
  assert.equal(isIdle(o.ops, o.now + 25_000, 20_000), true);
  o.ev({ event: 'Notification', session: 'a', note: 'permission' }, true);
  assert.equal(isIdle(o.ops, o.now + 600_000, 20_000), false, 'a Clearance request is never idle');
});

test('residents never reach ops.ents, the Roster, the Kanban, the stage summary, the Wire ticker or onSpawn', () => {
  const o = office();
  let spawns = 0, notes = 0;
  o.ops.onSpawn = () => { spawns++; };
  const note = o.ops.note.bind(o.ops);
  o.ops.note = (...a) => { notes++; return note(...a); };
  const kanban = new Kanban();
  o.step(180_000, (t) => { if (t % 10_000 === 0) kanban.observe(o.ops, t); });
  assert.equal(o.life.list.length, 7);
  assert.equal(o.ops.ents.size, 0);
  assert.deepEqual(o.ops.roster(), []);
  assert.equal(o.ops.log.length, 0, 'no Wire line');
  assert.equal(kanban.cards.size, 0);
  assert.match(stageSummary(o.ops.ents.values(), '2d'), /No agents on duty/);
  assert.equal(spawns, 0); assert.equal(notes, 0);
  for (const r of o.life.list) assert.ok(!o.ops.ents.has(r.id));
});

test('a snapshot (ops.reset) does not remove or reset the residents', () => {
  const o = office();
  o.step(70_000);
  const before = o.life.list.map((r) => r.id).join();
  o.ops.reset();
  o.step(1000);
  assert.equal(o.life.list.map((r) => r.id).join(), before);
});

test('reduced motion: no walking, no wander scene, no fade, bubbles only', () => {
  const o = office({ calm: () => true, stories: () => [story('s1', 'Bridge opens ahead of schedule')] });
  let bubbles = 0;
  o.step(240_000, () => {
    for (const r of o.life.list) {
      assert.equal(r.walking, false, `${r.name} never walks`);
      assert.equal(r.alpha, 1);
      if (r.scene?.phase === 'act') assert.deepEqual([r.x, r.y], [r.spot.x, r.spot.y], 'stands on its scene spot');
      if (r.bubble) bubbles++;
    }
  });
  assert.equal(o.life.list.length, 7, 'all present at once');
  assert.equal(o.life.started.wander, undefined);
  assert.ok(bubbles > 0, 'they still talk');
  o.ev({ event: 'SessionStart', session: 'a', project: 'p' });
  o.step(2500);
  assert.equal(o.life.list.length, 0, 'and leave without a walk (staggered 0.3 s apart)');
});

test('every line the residents and the work chat can say fits the bubble (25 characters)', () => {
  const all = [...Object.values(TALK).flat().flat().map((l) => l[1]),...PLAY_TALK.map((x) => x[1]), ...REVIEWS.map((x) => x[1]), ...GOT_IT.map((x) => x[1]), ...Object.values(SYNC).map((x) => x[1])];
  assert.ok(all.length > 30);
  for (const t of all) assert.ok(typeof t === 'string' && t.length > 0 && t.length <= TALK_MAX, `"${t}" is ${t.length}`);
  const long = 'A very long headline about something enormous that definitely would not fit in a speech bubble at all, no really';
  const o = office({ stories: () => [story('s1', long), story('s2', long + ' 2')] });
  const seen = new Set();
  o.step(600_000, () => { for (const r of o.life.list) if (r.bubble) seen.add(r.bubble.text); });
  assert.ok(seen.size > 5);
  for (const t of seen) assert.ok(t.length <= TALK_MAX, `bubble "${t}"`);
});

test('news scenes use a real story when there is one, and small talk when there is none', () => {
  // the residents leave the last two stories untold for a real agent, so they need more than two to tell one
  const withNews = office({ stories: () => [1, 2, 3, 4].map((i) => story(`s${i}`, `Anthropic ships a new model ${i}`)) });
  const texts = new Set();
  withNews.step(400_000, () => { for (const r of withNews.life.list) if (r.bubble) texts.add(r.bubble.text); });
  assert.ok([...texts].some((t) => /Anthropic|new model/.test(t)), 'the headline is in a bubble');
  const without = office({ stories: () => [] });
  const small = new Set();
  without.step(400_000, () => { for (const r of without.life.list) if (r.bubble) small.add(r.bubble.text); });
  assert.ok(small.size > 0);
});

test('the toggle removes the residents, is remembered, and off at start means never', () => {
  const st = mem();
  const o = office({ storage: st });
  o.step(70_000);
  assert.equal(o.life.list.length, 7);
  o.life.setEnabled(false);
  assert.equal(o.life.list.length, 0);
  assert.equal(st.m.get(STORE_KEY), '0');
  o.step(70_000);
  assert.equal(o.life.list.length, 0, 'stays off');
  assert.equal(loadLifeEnabled(st), false);
  const again = office({ storage: st });
  again.step(70_000);
  assert.equal(again.life.list.length, 0, 'a saved off survives a reload');
  o.life.setEnabled(true);
  o.step(70_000);
  assert.equal(o.life.list.length, 7);
  assert.equal(loadLifeEnabled(mem()), true, 'on by default');
});

test('force (?life=on) shows them even while an agent works', () => {
  const o = office({ force: true });
  o.ev({ event: 'SessionStart', session: 'a', project: 'p' }, true);
  o.step(30_000, () => o.ev({ event: 'PreToolUse', session: 'a', tool: 'Read', target: 'x.js' }, true));
  assert.ok(o.life.list.length > 0);
});

test('the ping-pong ball moves while two residents play, stays still when calm, and is null otherwise', () => {
  const o = office();
  assert.equal(o.life.ball(0), null);
  let play = null;
  o.step(900_000, () => { play ??= o.life.scenes.find((s) => s.type === 'play' && s.phase === 'act') ?? null; });
  assert.ok(play, 'a play scene happened');
  const f = map.furniture.find((x) => x.type === 'pingpong');
  assert.ok(f);
  const p = office();
  p.step(900_000, () => { if (p.life.scenes.some((s) => s.type === 'play' && s.phase === 'act') && !p.found) { p.found = true; const a = { ...p.life.ball(0.2) }, b = { ...p.life.ball(0.7) }; assert.notDeepEqual(a, b); assert.ok(a.x >= f.x && a.x <= f.x + f.w); } });
  assert.ok(p.found);
  const c = office({ calm: () => true });
  c.step(900_000, () => { if (c.life.scenes.some((s) => s.type === 'play' && s.phase === 'act') && !c.found) { c.found = true; assert.deepEqual({ ...c.life.ball(0.2) }, { ...c.life.ball(0.7) }); } });
  assert.ok(c.found);
});

test('the new spots exist, are free floor and are reachable; the ping-pong table blocks its tiles', () => {
  const w = new World(map);
  for (const [kind, n] of [['coffee', 4], ['play', 2], ['huddle', 5], ['pickle_2v2', 4]]) {
    assert.equal(w.spots[kind].length, n);
    for (const s of w.spots[kind]) {
      assert.ok(w.walkable(s.x, s.y), `${s.id} is blocked`);
      for (const door of w.spots.entrance) assert.notEqual(w.path(door, s), null, `${s.id} is unreachable from the entrance`);
    }
  }
  assert.equal(w.walkable(36, 7), false);
  assert.equal(w.walkable(36, 8), false);
});

// ───────────────────────────── working scenes (real agents) ─────────────────────────────

const snapshotOf = (ops) => JSON.stringify([...ops.ents.values()].map((e) => [e.id, e.state, e.x, e.y, e.goal?.id ?? null, e.seat?.id ?? null, e.leaving, e.target]));

function crew() {
  const ops = new Ops(new World(map));
  const wc = new WorkChat(ops, { seed: 3 });
  const r = {
    ops, wc, now: 1_000_000,
    ev(e, instant = true) { const ev = { at: r.now, ...e }; ops.apply(ev, { instant }); wc.onEvent(ev, r.now); wc.update(r.now); return ev; },
    wait(ms) { const end = r.now + ms; while (r.now < end) { r.now += 100; ops.tick(0.1, r.now); wc.update(r.now); } },
  };
  r.ev({ event: 'SessionStart', session: 's', project: 'p' });
  return r;
}

test('handoff: a brief makes the briefer and the new operative swap two bubbles, nothing else changes', () => {
  const r = crew();
  const h = r.ops.ents.get(r.ops.sessions.get('s').handler);
  const logBefore = r.ops.log.length;
  r.ev({ event: 'PreToolUse', session: 's', tool: 'Task', subagent: 'forger', desc: 'build it' });
  const op = r.ops.ents.get(r.ops.sessions.get('s').ops[0]);
  const state = snapshotOf(r.ops), log = r.ops.log.length;
  assert.equal(h.chatter.text, 'Brief for Forger');
  assert.equal(op.chatter, undefined, 'the answer comes a moment later');
  r.wait(1700);
  assert.ok(GOT_IT.some((g) => g[1] === op.chatter.text));
  assert.equal(snapshotOf(r.ops), state, 'no state, position or seat changed');
  assert.equal(r.ops.log.length, log);
  assert.equal(log, logBefore + 1, 'only the real "briefed" line');
});

test('review: when an operative reports back, a working agent of another role nearby answers', () => {
  const r = crew();
  r.ev({ event: 'PreToolUse', session: 's', tool: 'Task', subagent: 'forger' });
  r.ev({ event: 'PreToolUse', session: 's', tool: 'Task', subagent: 'sweeper' });
  r.ev({ event: 'PreToolUse', session: 's', agent: 'a1', agentType: 'forger', tool: 'Read', target: 'x.js' });
  r.ev({ event: 'PreToolUse', session: 's', agent: 'a2', agentType: 'sweeper', tool: 'Read', target: 'y.js' });
  const sweeper = [...r.ops.ents.values()].find((e) => e.type === 'sweeper');
  const logBefore = r.ops.log.length;
  r.ev({ event: 'SubagentStop', session: 's', agent: 'a1', agentType: 'forger' }, false);
  const forger = [...r.ops.ents.values()].find((e) => e.type === 'forger');
  assert.equal(forger.leaving, true);
  assert.equal(forger.chatter.text, 'Report is ready');
  r.wait(2100);
  assert.ok(REVIEWS.some((x) => x[1] === sweeper.chatter?.text), `the reviewer answered: ${sweeper.chatter?.text}`);
  assert.equal(sweeper.state, 'reading', 'the reviewer keeps working');
  assert.equal(r.ops.log.length, logBefore + 1, 'only the real "reported back" line');
  const said = r.wc.said;
  r.ev({ event: 'PostToolUse', session: 's', tool: 'Task', subagent: 'forger' }, false);
  r.wait(3000);
  assert.equal(r.wc.said, said, 'one report, one exchange');
});

test('review: with two operatives finishing together the one named by the event speaks, and nothing is written onto entities', () => {
  const r = crew();
  for (const [t, a] of [['forger', 'a1'], ['sweeper', 'a2'], ['tracker', 'a3']]) {
    r.ev({ event: 'PreToolUse', session: 's', tool: 'Task', subagent: t });
    r.ev({ event: 'PreToolUse', session: 's', agent: a, agentType: t, tool: 'Read', target: `${t}.js` });
  }
  const byType = (t) => [...r.ops.ents.values()].find((e) => e.type === t);
  const stop = (a, t) => ({ at: r.now, event: 'SubagentStop', session: 's', agent: a, agentType: t });
  r.ops.apply(stop('a1', 'forger')); r.ops.apply(stop('a2', 'sweeper'));   // both are leaving before the work chat hears either
  assert.ok(byType('forger').leaving && byType('sweeper').leaving);
  r.wc.onEvent(stop('a2', 'sweeper'), r.now); r.wc.update(r.now);
  assert.equal(byType('sweeper').chatter?.text, 'Report is ready', 'the sweeper reported');
  assert.equal(byType('forger').chatter, undefined, 'not the forger');
  assert.ok(!Object.keys(byType('sweeper')).some((k) => k.startsWith('_rep')), 'no marker written onto a real entity');
});

test('handoff names the operative of the briefed type, not just the newest', () => {
  const r = crew();
  r.ev({ event: 'PreToolUse', session: 's', tool: 'Task', subagent: 'forger' });
  r.ev({ event: 'PreToolUse', session: 's', tool: 'Task', subagent: 'sweeper' });
  const h = r.ops.ents.get(r.ops.sessions.get('s').handler);
  assert.equal(h.chatter.text, 'Brief for Sweeper');
});

test('residents wait on a sit or wander spot after arriving, never on the entrance tiles', () => {
  const o = office();
  o.step(12_000);
  assert.ok(o.life.list.length >= 1);
  const door = o.ops.world.spots.entrance;
  o.step(8_000);
  for (const r of o.life.list) if (!r.walking) assert.ok(!door.some((d) => d.x === r.x && d.y === r.y), `${r.name} blocks the entrance`);
  assert.ok(o.life.list.every((r) => r.spot || r.scene), 'everyone holds a spot');
});

test('reduced motion switched on mid-walk stops the walk', () => {
  let calm = false;
  const o = office({ calm: () => calm });
  let walker = null;
  while (!walker && o.now < 120_000) { o.step(100); walker = o.life.list.find((r) => r.walking) ?? null; }
  assert.ok(walker);
  calm = true;
  o.step(100);
  assert.equal(walker.walking, false);
  assert.deepEqual([walker.x, walker.y], [walker.goal.x, walker.goal.y]);
});

test('told stories are remembered for 6 h and not told again; two are always kept back for a real agent', () => {
  const list = [1, 2, 3, 4, 5].map((i) => story(`s${i}`, `Story ${i}`));
  const o = office({ stories: () => list });
  o.step(600_000);
  assert.equal(o.life.memory.told.size, 3, 'five stories, two kept back: three told, once each');
  assert.equal(o.life.memory.fresh(list, o.now).length, 2);
  assert.equal(o.life.memory.fresh(list, o.now + 6 * 3600_000 + 1).length, 5, 'forgotten after 6 h');
});

test('sync: three or more working agents of a session now and then swap quick bubbles', () => {
  const r = crew();
  for (const t of ['forger', 'sweeper']) r.ev({ event: 'PreToolUse', session: 's', tool: 'Task', subagent: t });
  r.ev({ event: 'PreToolUse', session: 's', tool: 'Read', target: 'a.js' });   // the Handler works too
  const before = snapshotOf(r.ops), logLen = r.ops.log.length;
  r.wait(60_000);
  const talkers = [...r.ops.ents.values()].filter((e) => e.chatter && SYNC.ask.concat(SYNC.yes, SYNC.status).includes(e.chatter.text));
  assert.ok(talkers.length >= 1, 'a sync happened');
  assert.equal(snapshotOf(r.ops), before, 'no state, position or seat changed');
  assert.equal(r.ops.log.length, logLen);
});

test('bubbleOf: a newer chatter line shows, a newer real bubble or an alert wins, old chatter expires', () => {
  const base = { state: 'working', bubble: { icon: 'x', text: 'real', at: 1000 } };
  assert.equal(bubbleOf({ ...base, chatter: { icon: 'c', text: 'chat', at: 2000 } }, 2500).text, 'chat');
  assert.equal(bubbleOf({ ...base, chatter: { icon: 'c', text: 'chat', at: 500 } }, 1500).text, 'real');
  assert.equal(bubbleOf({ state: 'clearance', bubble: { icon: '!', text: 'needs you', at: 1000, sticky: true }, chatter: { icon: 'c', text: 'chat', at: 2000 } }, 2100).text, 'needs you');
  assert.equal(bubbleOf({ state: 'working', bubble: null, chatter: { icon: 'c', text: 'chat', at: 2000 } }, 2000 + 7000), null);
});

test('work chat off: nothing is queued or shown, and lines already shown are taken back', () => {
  const r = crew();
  r.ev({ event: 'PreToolUse', session: 's', tool: 'Task', subagent: 'forger' });
  const h = r.ops.ents.get(r.ops.sessions.get('s').handler);
  assert.ok(h.chatter);
  r.wc.setEnabled(false);
  assert.equal(h.chatter, null);
  r.ev({ event: 'PreToolUse', session: 's', tool: 'Task', subagent: 'sweeper' });
  assert.equal(r.wc.queue.length, 0);
});

test('source pins: renderers and main wire the residents in, the toggle exists, residents are not selectable', () => {
  const src = (f) => readFileSync(new URL(`../ops-room/${f}`, import.meta.url), 'utf8');
  const main = src('main.js'), html = src('index.html'), r2 = src('render.js'), r3 = src('render3d.js');
  assert.match(main, /life\.update\(dt, Date\.now\(\)\)/);
  assert.match(main, /workChat\.onEvent\(ev, Date\.now\(\)\)/);
  assert.match(main, /Off-duty staff \(ambient\)/);
  assert.match(html, /id="life-on"[^>]*> Office life \(idle staff\)/);
  assert.match(r2, /this\.life\?\.list/);
  assert.match(r3, /this\.life\?\.list/);
  assert.ok(!/aria-live/.test(src('life.js')) && !/innerHTML/.test(src('life.js')), 'canvas text only: nothing is announced');
  assert.ok(!/ops\.note\(|onSpawn\(/.test(src('life.js') + src('work-chat.js')), 'never writes the Wire ticker');
});
