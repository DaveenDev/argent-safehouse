// Idle chat: everyone who is not working (agents and office residents) chats when 2 or 3 are within 4 tiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { World } from '../ops-room/world.js';
import { Ops } from '../ops-room/state.js';
import { Range } from '../ops-room/range.js';
import { Life } from '../ops-room/life.js';
import { drawBubble, wrapBubble, bubbleText } from '../ops-room/render.js';
import { poseOf } from '../ops-room/pose.js';
import { NewsFeed, LoungeChat, StoryMemory, castTalk, cleanItems, cleanTalk, NEAR_TILES, POLL_MS, EMPTY_RETRY_MS, SCRIPT_RETRY_MS } from '../ops-room/news.js';

const map = JSON.parse(readFileSync(new URL('../ops-room/map.json', import.meta.url), 'utf8'));
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
const story = (id, title, extra = {}) => ({ id, title, source: 'Src', category: 'tech', mood: 'tech', url: `https://ex.test/${id}`, publishedAt: 0, summary: '', score: 50, ...extra });
const TALK = [
  { s: 0, t: 'Did you read the model launch post?' }, { s: 1, t: 'Skimmed it. The benchmarks look odd.' },
  { s: 2, t: 'Odd how? Faster or slower?' }, { s: 0, t: 'Faster, but the cost line is vague.' },
  { s: 1, t: 'Vague costs, classic.' }, { s: 2, t: 'Ping me when there is a changelog.' },
];

function rig({ stories = [story('s1', 'Anthropic ships a new model')], range = false, residents = 0 } = {}) {
  const ops = new Ops(new World(map));
  const feed = new NewsFeed({ storage: mem(), fetchFn: () => { throw new Error('no network in tests'); } });
  feed.items = stories; feed.status = 'ok';
  let seed = 7; const rng = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const life = residents ? new Life(ops.world, ops, { seed: 3, storage: null, calm: () => true, force: true, enabled: true, count: residents }) : null;
  const lc = new LoungeChat(ops, feed, { rng, life });
  const rg = new Range(ops, ops.world, { storage: null, enabled: range, idleAfterMs: 12_000 });
  rg.hold = (h) => lc.holds(h.id);
  const r = {
    ops, feed, lc, rg, life, now: 0,
    step(ms, { lifeToo = false } = {}) { const end = r.now + ms; while (r.now < end) { r.now += 100; ops.tick(0.1, r.now); rg.update(0.1, r.now); if (lifeToo) life.update(0.1, r.now); lc.update(r.now); } },
    ev(e) { const ev = { at: r.now, ...e }; ops.apply(ev); rg.onEvent(ev); lc.onEvent(ev); },
    h(sid) { return ops.ents.get(ops.sessions.get(sid).handler); },
    idler(sid) { r.ev({ event: 'SessionStart', session: sid, project: sid }); r.step(4000); r.ev({ event: 'Stop', session: sid, project: sid }); },
    news() { return ops.log.filter((l) => l.kind === 'news'); },
    settle(sid) { for (let i = 0; i < 300 && (r.h(sid).walking || !['break', 'training', 'watching'].includes(r.h(sid).state)); i++) r.step(100); },
    arrive() { life.update(0.1, (r.now += 100)); },   // residents walk in (calm: placed at once)
  };
  return r;
}

const until = (r, fn, ms = 40_000) => { for (let i = 0; i < ms / 100 && !fn(); i++) r.step(100); };

// ───────────── the REAL app: map.json, the real Range idle time, residents that walk in from the entrance ─────────────
// Nothing is placed by hand: positions come from the Ops state, the Range and Life exactly as main.js wires them.
const TALK_LONG = [
  { s: 0, t: 'Did you see the lab shipped a brand new model family with a much longer context window?' },
  { s: 1, t: 'Skimmed it. The benchmarks look odd, though, and the cost line is vague.' },
  { s: 0, t: 'Faster, but vague costs, classic.' }, { s: 1, t: 'Ping me when there is a changelog.' },
];
function real({ stories, seed = 3 } = {}) {
  const ops = new Ops(new World(map));
  const feed = new NewsFeed({ storage: mem(), fetchFn: () => { throw new Error('no network in tests'); } });
  // like the live Wire: most stories have a written script; the residents leave two untold for a real agent
  feed.items = cleanItems(stories ?? [1, 2, 3, 4].map((i) => story(`t${i}`, `Model launch ${i}`, { talk: TALK_LONG })).concat(story('plain', 'Bridge opens in Davao')));
  feed.status = 'ok';
  let s = 7; const rng = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const memory = new StoryMemory();
  const rg = new Range(ops, ops.world, { storage: null, enabled: true });              // the real 20 s idle time
  const life = new Life(ops.world, ops, { seed, storage: null, enabled: true, idleAfterMs: () => rg.idleAfterMs, stories: () => feed.stories(), memory });
  const lc = new LoungeChat(ops, feed, { rng, life, memory });
  rg.hold = (h) => lc.holds(h.id) || lc.waiting(h);
  const r = {
    ops, feed, lc, rg, life, now: 0,
    step(ms) {
      const end = r.now + ms;
      while (r.now < end) {
        r.now += 100; ops.tick(0.1, r.now); rg.update(0.1, r.now); lc.update(r.now); life.update(0.1, r.now);   // the order of main.js
      }
    },
    ev(e) { const ev = { at: r.now, ...e }; ops.apply(ev); rg.onEvent(ev); lc.onEvent(ev); },
    h(sid) { return ops.ents.get(ops.sessions.get(sid).handler); },
  };
  return r;
}
const sim = (r, fn, ms) => { const end = r.now + ms; while (r.now < end && !fn()) r.step(100); return fn(); };

test('REAL MAP: one Handler Stop, 20 s idle, residents walk in: a chat group forms within 120 s with a talk script', () => {
  const r = real();
  r.step(60_000);                                                      // an empty office: the residents are on the floor
  assert.equal(r.life.list.length, 7);
  r.ev({ event: 'SessionStart', session: 'a', project: 'proj' });
  r.step(4000);
  assert.ok(r.life.list.every((x) => x.mode === 'leaving'), 'real work: every resident is leaving (staggered)');
  const stopAt = r.now;
  r.ev({ event: 'Stop', session: 'a', project: 'proj' });
  const h = r.h('a');
  const formed = sim(r, () => r.lc.started > 0, 120_000);
  assert.ok(formed, `a chat group formed (Handler ${h.state} at ${h.x.toFixed(1)},${h.y.toFixed(1)})`);
  assert.ok(r.now - stopAt <= 120_000);
  const c = r.lc.convo;
  assert.ok(c.ids.includes(h.id), 'the Handler is in the chat');
  assert.ok(c.ids.some((id) => id.startsWith('r')), 'with a resident');
  assert.equal(h.state, 'break', 'the Handler stayed in the Lounge instead of leaving for the Range');
  assert.ok(c.story.talk?.length, 'the story has a Wire script');
  assert.ok(c.lines.length >= 4 && c.lines.every((l) => l.full.length <= 90), 'a Wire talk script, lines up to 90 characters');
  const res = r.life.byId.get(c.ids.find((id) => id !== h.id));
  assert.ok(Math.hypot(res.x - h.x, res.y - h.y) <= NEAR_TILES, 'the resident stands within NEAR_TILES of the Handler');
  assert.equal(res.held, true);
  // the whole script is spoken; every bubble wraps into at most 4 lines and nothing is cut to the old 25 characters
  const spoken = new Set();
  until(r, () => { for (const e of [...r.ops.ents.values(), ...r.life.list]) if (e.bubble?.news) spoken.add(e.bubble.text); return !r.lc.convo; }, 60_000);
  r.step(500);
  assert.equal(r.lc.convo, null);
  assert.ok([...spoken].some((t) => t.length > 25), 'a line longer than the old 25-character cut was shown');
  for (const t of spoken) { assert.ok(TALK_LONG.some((l) => l.t === t), `a Wire line, whole: ${t}`); assert.ok(wrapBubble(`💬 ${t}`).length <= 4); }
  assert.equal(res.held, false, 'the resident is released afterwards');
  r.step(15_000);
  assert.ok(['training', 'watching'].includes(h.state), `then the Range has the Handler (${h.state})`);
});

test('REAL MAP: without residents (life off) nothing is held and the Handler goes to the Range as before', () => {
  const r = real();
  r.life.setEnabled(false);
  r.ev({ event: 'SessionStart', session: 'a', project: 'proj' }); r.step(4000);
  r.ev({ event: 'Stop', session: 'a', project: 'proj' });
  r.step(40_000);
  assert.equal(r.lc.started, 0);
  assert.ok(['training', 'watching'].includes(r.h('a').state));
});

test('REAL MAP: another seed, same result (the resident chosen may have been busy in a scene)', () => {
  const r = real({ seed: 5 });
  r.step(60_000);
  r.ev({ event: 'SessionStart', session: 'a', project: 'proj' }); r.step(4000);
  r.ev({ event: 'Stop', session: 'a', project: 'proj' });
  assert.ok(sim(r, () => r.lc.started > 0, 120_000));
  assert.equal(r.life.scenes.filter((sc) => sc.rs.some((x) => r.lc.holds(x.id))).length, 0, 'a chatting resident is in no scene');
});

test('a Handler that gets new work stops waiting: the resident is released and the Range is not consulted', () => {
  const r = real();
  r.step(60_000);
  r.ev({ event: 'SessionStart', session: 'a', project: 'proj' }); r.step(4000);
  r.ev({ event: 'Stop', session: 'a', project: 'proj' });
  r.step(40_000);
  const rid = r.lc.meet?.rid;
  r.ev({ event: 'PreToolUse', session: 'a', project: 'proj', tool: 'Edit', target: 'x.js' });
  r.step(500);
  assert.equal(r.lc.waiting(r.h('a')), false);
  assert.equal(r.lc.meet, null);
  if (rid) assert.ok(!r.life.byId.get(rid)?.held, 'released');
});

test('REAL MAP: no resident on the floor (another session works): the lone Handler is not held, the Range takes it after about 20 s', () => {
  const r = real();
  r.ev({ event: 'SessionStart', session: 'b', project: 'proj' });
  r.ev({ event: 'SessionStart', session: 'a', project: 'proj' });
  r.step(4000);
  assert.equal(r.life.list.filter((x) => x.mode === 'in').length, 0, 'no resident on the floor');
  r.ev({ event: 'Stop', session: 'a', project: 'proj' });
  const stopAt = r.now;
  const keepB = () => r.ev({ event: 'PreToolUse', session: 'b', project: 'proj', tool: 'Edit', target: 'x.js' });
  while (r.now - stopAt < 30_000) { keepB(); r.step(2000); }          // b keeps working, so no resident appears
  const h = r.h('a');
  assert.equal(r.lc.waiting(h), false, 'not waiting for a partner that cannot come');
  assert.ok(['training', 'watching'].includes(h.state), `the Range has the Handler after about 20 s (${h.state})`);
});

test('two idle agents far apart do not chat; moved within NEAR_TILES they do', () => {
  const r = rig();
  r.idler('a'); r.idler('b'); r.settle('a'); r.settle('b');
  const a = r.h('a'), b = r.h('b');
  b.x = a.x + NEAR_TILES + 3; b.y = a.y; b.dx = 0;
  r.step(30_000);
  assert.equal(r.lc.started, 0, 'too far apart');
  b.x = a.x + NEAR_TILES - 0.5;
  until(r, () => r.lc.started);
  assert.equal(r.lc.started, 1);
  assert.equal(NEAR_TILES, 4);
});

test('castTalk: every participant who can speak gets a line; a script with fewer speakers shrinks the group', () => {
  const three = castTalk(TALK, 3);
  assert.equal(three.cast, 3);
  assert.deepEqual([...new Set(three.lines.map((l) => l.who))].sort(), [0, 1, 2]);
  const two = castTalk(TALK, 2);
  assert.equal(two.cast, 2);
  assert.deepEqual([...new Set(two.lines.map((l) => l.who))].sort(), [0, 1], 'three speakers on two people: both speak');
  const duo = [{ s: 0, t: 'a' }, { s: 2, t: 'b' }, { s: 0, t: 'c' }, { s: 2, t: 'd' }];
  const mapped = castTalk(duo, 3);
  assert.equal(mapped.cast, 2, 'two speakers: the third person is not dragged in mute');
  assert.deepEqual([...new Set(mapped.lines.map((l) => l.who))].sort(), [0, 1]);
  assert.equal(cleanTalk(TALK.map((l) => ({ ...l, s: 0 }))), null, 'a monologue is not a script');
});

test('StoryMemory: scripted first, 6 h memory, residents keep some back', () => {
  const m = new StoryMemory();
  const list = [story('p', 'Plain', { score: 99 }), story('t', 'Talk', { talk: TALK }), story('q', 'Other', { score: 5 })];
  assert.equal(m.take(list, 0, () => 0, 3), null, 'keep: nothing is taken while 3 or fewer are left');
  assert.equal(m.take(list, 0, () => 0).id, 't');
  assert.equal(m.take(list, 1000, () => 0).id, 'p', 'then the best score');
  assert.equal(m.fresh(list, 1000).length, 1);
  assert.equal(m.fresh(list, 6 * 3600_000 + 1001).length, 3, 'forgotten after 6 h');
});

test('the Lounge chat and the residents share one memory: a story told by one is not told by the other', () => {
  const r = real({ stories: [story('t1', 'One', { talk: TALK_LONG }), story('t2', 'Two', { talk: TALK_LONG }), story('t3', 'Three', { talk: TALK_LONG })] });
  assert.equal(r.lc.discussed, r.life.memory.told);
  r.step(120_000);                                                       // an empty office: residents tell what they may (one of three)
  assert.equal(r.life.memory.told.size, 1, 'the residents kept two stories back');
  const told = [...r.life.memory.told.keys()][0];
  r.ev({ event: 'SessionStart', session: 'a', project: 'proj' }); r.step(4000);
  r.ev({ event: 'Stop', session: 'a', project: 'proj' });
  assert.ok(sim(r, () => r.lc.started > 0, 120_000));
  assert.notEqual(r.lc.convo.story.id, told);
});

test('resident-only news scenes: the Wire talk script when there is one (whole lines), templates (25-character quips) when not', () => {
  const run = (stories) => {
    const r = real({ stories });
    const seen = new Set();
    for (let i = 0; i < 6000; i++) { r.step(100); for (const x of r.life.list) if (x.bubble?.text) seen.add(x.bubble.text); }
    return [...seen];
  };
  const withTalk = run([1, 2, 3, 4, 5, 6].map((i) => story(`t${i}`, `Headline ${i}`, { talk: TALK_LONG })).map((s) => ({ ...s, talk: cleanTalk(s.talk) })));
  const longLines = withTalk.filter((t) => t.length > 25);
  assert.ok(longLines.length > 0, 'a talk line longer than the old 25-character cut was spoken by residents');
  assert.ok(longLines.every((t) => TALK_LONG.some((l) => l.t === t || (l.t.length > 90 && t.endsWith('…')))), 'whole Wire lines, not cut');
  const plain = run([1, 2, 3, 4, 5, 6].map((i) => story(`p${i}`, `Bridge number ${i} opens in Davao ahead of the schedule`)));
  assert.ok(plain.some((t) => /Bridge|Davao/.test(t)), 'template quips about the headline');
  assert.ok(plain.every((t) => Array.from(t).length <= 25), 'template quips keep the 25-character limit');
});

test('a talk script is preferred over templates; a story without one uses the templates', () => {
  const r = rig({ stories: [story('plain', 'Bridge opens in Davao', { score: 99 }), story('t1', 'Model launch', { talk: TALK, score: 10 })] });
  r.idler('a'); r.idler('b'); r.settle('a'); r.settle('b');
  until(r, () => r.lc.started);
  assert.equal(r.lc.convo.story.id, 't1', 'scripted story first, whatever the score');
  assert.equal(r.lc.convo.lines.length, 6);
  r.step(60_000);
  const first = r.news().reverse();
  assert.equal(first.length, 6);
  assert.equal(first[0].text, TALK[0].t);
  r.step(100_000);
  assert.equal(r.lc.started, 2);
  assert.equal(r.lc.convo?.story.id ?? 'plain', 'plain', 'then the template story');
  r.step(20_000);
  assert.ok(r.news().some((l) => /Davao/.test(l.text)), 'template lines mention the headline');
  assert.equal(r.lc.discussed.has('t1'), true, 'not reused within 6 h');
});

test('REAL MAP: a Handler already at the Range (no residents were there yet) gets a resident to come over', () => {
  const r = real();
  r.life.setEnabled(false);                                              // nobody to wait for: the Range takes the Handler
  r.ev({ event: 'SessionStart', session: 'a', project: 'proj' }); r.step(4000);
  r.ev({ event: 'Stop', session: 'a', project: 'proj' });
  r.step(40_000);
  const a = r.h('a');
  assert.ok(['training', 'watching'].includes(a.state), `a is at the Range: ${a.state}`);
  r.life.setEnabled(true);                                               // the residents come back (the checkbox)
  assert.ok(sim(r, () => r.lc.started > 0, 150_000), 'a chat group forms at the Range');
  assert.ok(r.lc.holds(a.id), 'range.hold covers the Handler while it chats');
  assert.ok(['training', 'watching'].includes(a.state));
});

test('the Range cheer does not replace a chat bubble', () => {
  const r = rig({ range: true, stories: [story('t1', 'Model launch', { talk: TALK })] });
  r.idler('a'); r.settle('a');
  r.step(40_000);
  const h = r.h('a');
  h.bubble = { icon: '💬', text: 'chatting', at: r.ops.now, news: true };
  r.lc.convo = { ids: [h.id], story: story('x', 'x'), lines: [], i: 0, nextAt: Infinity, gap: 1 };
  for (let i = 0; i < 300; i++) r.rg.update(0.1, (r.now += 100));
  assert.equal(h.bubble.text, 'chatting');
});

test('empty first poll is retried after 30 s, 60 s, 120 s, then every POLL_MS', async () => {
  let items = [];
  const feed = new NewsFeed({ storage: mem(), fetchFn: async () => ({ ok: true, json: async () => ({ enabled: true, items }) }) });
  const delays = [], pending = [];
  const setTimer = (fn, ms) => { delays.push(ms); pending.push(fn); return pending.length; };
  await feed.start(setTimer);
  assert.deepEqual(delays, [30_000]);
  await pending.shift()(); await pending.shift()(); await pending.shift()();
  assert.deepEqual(delays, [30_000, 60_000, 120_000, POLL_MS]);
  assert.deepEqual(EMPTY_RETRY_MS, [30_000, 60_000, 120_000]);
  items = [{ id: 'a', title: 'One', url: 'https://ex.test/1', talk: TALK }];
  await pending.shift()();
  assert.equal(feed.items.length, 1);
  assert.equal(delays.at(-1), POLL_MS, 'stories with scripts found: the normal rhythm');
});

test('stories without scripts are looked at again after 90 s and 180 s, then the normal rhythm', async () => {
  let items = [{ id: 'a', title: 'One', url: 'https://ex.test/1' }];
  const feed = new NewsFeed({ storage: mem(), fetchFn: async () => ({ ok: true, json: async () => ({ enabled: true, items }) }) });
  const delays = [], pending = [];
  const setTimer = (fn, ms) => { delays.push(ms); pending.push(fn); return pending.length; };
  await feed.start(setTimer);
  assert.deepEqual(delays, [90_000], 'headlines only: the Wire is still writing the scripts');
  await pending.shift()();
  assert.deepEqual(delays, [90_000, 180_000]);
  items = [{ id: 'a', title: 'One', url: 'https://ex.test/1', talk: TALK }];
  await pending.shift()();
  assert.equal(feed.items[0].talk.length, TALK.length, 'the scripts arrived with the re-poll');
  assert.equal(delays.at(-1), POLL_MS, 'scripts found: the normal rhythm again');
  // a Wire that never writes scripts (ARGENT_NEWS_TALK=0): two extra looks, then POLL_MS, and the count starts over
  items = [{ id: 'b', title: 'Two', url: 'https://ex.test/2' }];
  await pending.shift()();
  assert.equal(delays.at(-1), 90_000);
  await pending.shift()(); await pending.shift()();
  assert.deepEqual(delays.slice(-3), [90_000, 180_000, POLL_MS]);
  assert.deepEqual(SCRIPT_RETRY_MS, [90_000, 180_000]);
});

test('cleanItems keeps a well-formed talk script and drops a bad one', () => {
  const good = { id: 'a', title: 'Fine', url: 'https://ex.test/a', talk: [...TALK, { s: 0, t: 'seventh line is dropped' }] };
  const got = cleanItems([
    good,
    { id: 'b', title: 'Few', url: 'https://ex.test/b', talk: TALK.slice(0, 3) },
    { id: 'c', title: 'Junk', url: 'https://ex.test/c', talk: 'nope' },
    { id: 'd', title: 'Mixed', url: 'https://ex.test/d', talk: [{ s: 3, t: 'bad speaker' }, { s: 0, t: 5 }, { s: 0, t: 'x'.repeat(300) }, ...TALK.slice(0, 3)] },
  ]);
  assert.equal(got[0].talk.length, 6, 'at most 6 lines');
  assert.equal('talk' in got[1], false);
  assert.equal('talk' in got[2], false);
  assert.equal(got[3].talk.length, 4, 'bad lines dropped, the rest kept');
  assert.equal(got[3].talk[0].t.length, 90, 'cut to 90 characters');
  assert.equal(cleanTalk([{ s: 0, t: 'a\u0007b' }, ...TALK.slice(0, 3)])[0].t, 'a b', 'control characters stripped');
});

test('wrapBubble: words wrapped to 22 characters, 4 lines at most, an ellipsis when longer', () => {
  const short = wrapBubble('Hello there, friend');
  assert.deepEqual(short, ['Hello there, friend']);
  const long = wrapBubble('💬 ' + 'The quick brown fox jumps over the lazy dog and keeps running far away from here, past the hills and the river and the old stone bridge');
  assert.equal(long.length, 4);
  assert.ok(long.every((l) => l.length <= 23), JSON.stringify(long));
  assert.ok(long[3].endsWith('…'));
  assert.equal(wrapBubble('x'.repeat(60)).length, 3, 'one long word is broken');
  assert.equal(bubbleText({ icon: '💬', text: 'y'.repeat(120) }).length, 3 + 90, 'the cut is now 90 characters');
});

test('drawBubble draws up to 4 lines and grows upward from the head', () => {
  const texts = [], rects = [];
  const c = new Proxy({}, { get: (t, k) => {
    if (k === 'measureText') return (s) => ({ width: s.length * 6 });
    if (k === 'fillText') return (s, x, y) => texts.push([s, y]);
    if (k === 'roundRect' || k === 'rect' || k === 'arcTo') return (...a) => rects.push(a);
    return k in t ? t[k] : () => {};
  }, set: (t, k, v) => { t[k] = v; return true; } });
  drawBubble(c, 100, 200, 'one', 10, false, 0);
  const oneTop = texts[0][1];
  texts.length = 0;
  drawBubble(c, 100, 200, '💬 ' + 'word '.repeat(40), 10, false, 0);
  assert.equal(texts.length, 4);
  assert.ok(texts[3][0].endsWith('…'));
  assert.ok(texts[0][1] < oneTop, 'a taller bubble starts higher: it grows upward');
  assert.ok(texts[3][1] < 200, 'the last line stays above the head');
});

test('an alert (Clearance) bubble keeps one short line and the old 26-character cut; wrapping splits by code points', () => {
  const texts = [];
  const c = new Proxy({}, { get: (t, k) => (k === 'measureText' ? (s) => ({ width: s.length * 6 }) : k === 'fillText' ? (s) => texts.push(s) : k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
  const long = 'needs you to approve a very long command line that would wrap in a chat bubble';
  drawBubble(c, 100, 200, bubbleText({ icon: '❗', text: long }, true), 10, true, 0);
  assert.equal(texts.length, 1, 'an alert is never wrapped to several lines');
  assert.ok(Array.from(texts[0]).length <= 2 + 26, texts[0]);
  assert.ok(Array.from(bubbleText({ icon: '💬', text: long }, false)).length > 2 + 26, 'a chat bubble is not cut at 26');
  const emojiWord = wrapBubble('😀'.repeat(30));
  assert.deepEqual(emojiWord.map((l) => Array.from(l).length), [22, 8], 'an emoji-only word breaks at 22 characters, not 22 UTF-16 units');
  assert.ok(emojiWord.every((l) => !/[\ud800-\udbff]$/.test(l) && !/^[\udc00-\udfff]/.test(l)), 'no surrogate pair is cut in half');
  const cut = cleanTalk([{ s: 0, t: '😀'.repeat(95) }, { s: 1, t: 'a' }, { s: 0, t: 'b' }, { s: 1, t: 'c' }])[0].t;
  assert.equal(Array.from(cut).length, 90);
  assert.ok(!/[\ud800-\udbff]$/.test(cut.slice(0, -1)));
});

test('pose: a lounge-chat bubble (bubble.news) makes a real agent talk', () => {
  const ops = { now: 10_000, sitting: () => false };
  const e = { kind: 'handler', state: 'break', walking: false, away: false, bubble: { icon: '💬', text: 'hi', at: 9_000, news: true }, chatter: null };
  assert.equal(poseOf(e, ops).kind, 'talk');
  assert.notEqual(poseOf({ ...e, bubble: { ...e.bubble, news: false } }, ops).kind, 'talk', 'an ordinary bubble does not');
  assert.notEqual(poseOf({ ...e, bubble: { ...e.bubble, at: 1_000 } }, ops).kind, 'talk', 'an old one stops');
});
