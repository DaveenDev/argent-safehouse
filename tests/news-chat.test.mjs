import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { World } from '../ops-room/world.js';
import { Ops } from '../ops-room/state.js';
import { Range } from '../ops-room/range.js';
import { bubbleText } from '../ops-room/render.js';
import { NewsFeed, LoungeChat, cleanItems, safeHref, scriptFor, cannedStories, roleOf, MOODS, ROLES, ageText, DISCUSSED_MS, FETCH_TIMEOUT_MS } from '../ops-room/news.js';

const map = JSON.parse(readFileSync(new URL('../ops-room/map.json', import.meta.url), 'utf8'));
const html = readFileSync(new URL('../ops-room/index.html', import.meta.url), 'utf8');

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), m }; };
const story = (id, title, mood = 'tech', score = 50, category = 'tech') => ({ id, title, source: 'Src', category, mood, url: `https://ex.test/${id}`, publishedAt: 0, summary: '', score });

/** Ops + Range + LoungeChat on a simulated clock (100 ms ticks), wired like main.js. */
function rig({ stories = [story('s1', 'Anthropic ships a new model'), story('s2', 'Bridge opens in Davao', 'general', 40, 'local')], busy, chat = {}, range = false } = {}) {
  const ops = new Ops(new World(map));
  const feed = new NewsFeed({ storage: mem(), fetchFn: () => { throw new Error('no network in tests'); } });
  feed.items = stories; feed.status = 'ok';
  let seed = 7; const rng = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const lc = new LoungeChat(ops, feed, { rng, busy, ...chat });
  const rg = new Range(ops, ops.world, { storage: null, enabled: range, idleAfterMs: 12_000 });
  rg.hold = (h) => lc.holds(h.id);
  const r = {
    ops, feed, lc, rg, now: 0,
    step(ms) { const end = r.now + ms; while (r.now < end) { r.now += 100; ops.tick(0.1, r.now); rg.update(0.1, r.now); lc.update(r.now); } },
    ev(e) { const ev = { at: r.now, ...e }; ops.apply(ev); rg.onEvent(ev); lc.onEvent(ev); },
    h(sid) { return ops.ents.get(ops.sessions.get(sid).handler); },
    idler(sid) { r.ev({ event: 'SessionStart', session: sid, project: sid }); r.step(4000); r.ev({ event: 'Stop', session: sid, project: sid }); },
    news() { return ops.log.filter((l) => l.kind === 'news'); },
  };
  return r;
}

const untilChat = (r) => { for (let i = 0; i < 400 && !r.lc.started; i++) r.step(100); };   // both agents have walked to the Lounge and the 3 s read-time has passed

test('two agents on a break start a chat: opener, reply, closer; quips fit the bubble, full lines go to the ticker', () => {
  const r = rig();
  r.idler('a'); r.idler('b');
  r.step(500);
  assert.equal(r.lc.started, 0, 'still walking to the Lounge, and "mission complete" is read first');
  untilChat(r);
  r.step(13_000);
  assert.equal(r.lc.started, 1);
  const lines = r.news().reverse();
  assert.equal(lines.length, 3);
  assert.match(lines[0].text, /Anthropic ships a new model/);
  assert.ok(lines.every((l) => l.text.length <= 140));
  assert.notEqual(lines[0].ent, lines[1].ent, 'two speakers');
  assert.equal(lines[0].ent, lines[2].ent, 'the opener also closes');
  for (const id of new Set(lines.map((l) => l.ent))) {
    const b = r.ops.ents.get(id).bubble;
    assert.ok(b.news && b.text.length <= 25, `bubble quip fits: ${b.text}`);
    assert.ok(bubbleText(b).length <= 28);
    assert.equal(b.at, r.ops.log.find((l) => l.ent === id && l.kind === 'news').at, 'bubble time matches the ticker line (Tactical chat shows the fuller text)');
  }
});

test('one agent alone never chats; a third arriving makes it possible', () => {
  const r = rig();
  r.idler('a');
  r.step(30_000);
  assert.equal(r.lc.started, 0);
  r.idler('b');
  untilChat(r);
  assert.equal(r.lc.started, 1);
});

test('at most one chat per 60-90 s, never the same story within 6 h', () => {
  const r = rig();
  r.idler('a'); r.idler('b');
  untilChat(r); r.step(10_000);
  assert.equal(r.lc.started, 1);
  r.step(40_000);
  assert.equal(r.lc.started, 1, 'still inside the gap (60 s plus up to 30 s of jitter)');
  r.step(60_000);
  assert.equal(r.lc.started, 2, 'after the gap');
  assert.ok(r.news().some((l) => /Davao/.test(l.text)), 'a different story');
  r.step(600_000);
  assert.equal(r.lc.started, 2, 'both stories discussed: nothing new to say');
  assert.equal(r.lc.discussed.size, 2);
  assert.equal(DISCUSSED_MS, 6 * 3600_000);
});

test('an agent that gets work mid-chat ends it at once: bubbles cleared, no more lines', () => {
  const r = rig();
  r.idler('a'); r.idler('b');
  untilChat(r);
  assert.equal(r.news().length, 1, 'opener said');
  r.ev({ event: 'UserPromptSubmit', session: 'b', project: 'b' });
  assert.equal(r.lc.convo, null);
  for (const sid of ['a', 'b']) assert.ok(!r.h(sid).bubble?.news, 'our bubbles are gone');
  r.step(30_000);
  assert.equal(r.news().length, 1);
});

test('a state change without an event (the agent walks off) also aborts', () => {
  const r = rig();
  r.idler('a'); r.idler('b');
  untilChat(r);
  r.ops.send(r.h('a'), 'desk', 'working');
  r.step(200);
  assert.equal(r.lc.convo, null);
  r.step(30_000);
  assert.equal(r.news().length, 1);
});

test('never for agents seated at a Tactical meeting (busy)', () => {
  const r = rig({ busy: (e) => e.session === 'a' || e.session === 'b' });
  r.idler('a'); r.idler('b');
  r.step(40_000);
  assert.equal(r.lc.started, 0);
});

test('News off: no chat; the choice is remembered; a new page load keeps it', () => {
  const r = rig();
  r.feed.setEnabled(false);
  assert.equal(r.feed.storage.getItem('argent.news'), '0');
  r.idler('a'); r.idler('b');
  r.step(40_000);
  assert.equal(r.lc.started, 0);
  assert.deepEqual(r.feed.stories(), []);
  assert.equal(new NewsFeed({ storage: r.feed.storage }).enabled, false, 'reload: still off');
  assert.equal(new NewsFeed({ storage: mem() }).enabled, true, 'default on');
});

test('turning News off mid-chat stops it', () => {
  const r = rig();
  r.idler('a'); r.idler('b');
  untilChat(r);
  r.feed.setEnabled(false);
  r.step(500);
  assert.equal(r.lc.convo, null);
  r.step(20_000);
  assert.equal(r.news().length, 1);
});

test('a serious story gets a sober script: no jokes, a quiet close', () => {
  const r = rig({ stories: [story('x', 'Floods close roads across the region', 'serious', 90, 'world')] });
  r.idler('a'); r.idler('b');
  r.step(20_000);
  const lines = r.news().reverse();
  assert.equal(lines.length, 3);
  assert.doesNotMatch(lines.map((l) => l.text).join(' '), /coffee|merge party|Fun chat|ship it/i);
  assert.equal(r.ops.ents.get(lines[2].ent).bubble.icon, '🕊️');
});

test('the Range leaves a chatting agent in the Lounge until the chat is over', () => {
  const r = rig({ range: true });                // idle-after 12 s; the chat starts about 10 s after the Stop
  for (const sid of ['a', 'b']) r.ev({ event: 'SessionStart', session: sid, project: sid });
  r.step(4000);
  for (const sid of ['a', 'b']) r.ev({ event: 'Stop', session: sid, project: sid });
  untilChat(r);
  r.step(4000);                                  // 14 s after the Stop: the Range would have taken them at 12 s
  assert.ok(r.lc.convo, 'still chatting');
  assert.equal(r.h('a').state, 'break');
  assert.equal(r.h('b').state, 'break');
  r.step(15_000);
  assert.equal(r.lc.convo, null);
  assert.equal(r.news().length, 3, 'the whole chat happened');
  assert.ok(['training', 'watching'].includes(r.h('a').state) || ['training', 'watching'].includes(r.h('b').state), 'now the Range takes them');
});

test('scripts: every mood and role pair stays within the bubble and ticker limits, with variants', () => {
  const long = 'A very long headline '.repeat(12);
  const seen = new Set();
  for (const mood of MOODS) for (const a of ROLES) for (const b of ROLES) {
    for (const k of [0, 1, 2, 3]) {
      const lines = scriptFor({ title: long, source: 'Some Publisher', category: 'local', mood }, a, b, (list) => list[k % list.length]);
      assert.equal(lines.length, 3);
      for (const l of lines) { assert.ok(l.quip.length <= 25, l.quip); assert.ok(l.full.length <= 140, l.full); assert.ok(l.quip && l.full); seen.add(l.full); }
    }
  }
  assert.ok(seen.size >= 50, `variety: ${seen.size}`);
  assert.ok(ROLES.includes(roleOf('e1')));
  assert.equal(roleOf('e1'), roleOf('e1'));
});

test('cleanItems: only http(s) stories with text survive; fields are clipped plain text', () => {
  const got = cleanItems([
    { id: 'a', title: 'Fine', url: 'https://ex.test/a', source: 'S', category: 'tech', mood: 'tech', publishedAt: '2026-11-18T00:00:00Z', score: 5 },
    { id: 'b', title: 'Bad scheme', url: 'javascript:alert(1)' },
    { id: 'c', title: '   ', url: 'https://ex.test/c' },
    { id: 'd', title: 'x'.repeat(500), url: 'http://ex.test/d', category: 'nonsense', mood: 'weird' },
    null, 'str', { title: 5 },
  ]);
  assert.deepEqual(got.map((s) => s.id), ['a', 'd']);
  assert.equal(got[1].title.length, 140);
  assert.equal(got[1].category, 'world'); assert.equal(got[1].mood, 'general');
  assert.deepEqual(cleanItems('nope'), []);
  assert.equal(safeHref('data:text/html,x'), ''); assert.equal(safeHref('/rel'), ''); assert.equal(safeHref('http://ex.test/x'), 'http://ex.test/x');
});

test('NewsFeed.poll: ok, offline keeps old stories, Wire-side disabled, never throws', async () => {
  const resp = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });
  let next = resp({ enabled: true, updatedAt: 'x', items: [{ id: 'a', title: 'One', url: 'https://ex.test/1', category: 'tech', mood: 'tech' }] });
  const feed = new NewsFeed({ storage: mem(), fetchFn: async () => next });
  assert.equal(feed.emptyText(), 'No stories yet');
  await feed.poll();
  assert.equal(feed.status, 'ok'); assert.equal(feed.items.length, 1); assert.equal(feed.emptyText(), '');
  next = resp({}, false);
  await feed.poll();
  assert.equal(feed.items.length, 1, 'kept'); assert.equal(feed.status, 'ok');
  const f2 = new NewsFeed({ storage: mem(), fetchFn: async () => { throw new Error('down'); } });
  await f2.poll();
  assert.equal(f2.status, 'offline'); assert.match(f2.emptyText(), /Cannot reach the Wire/);
  const f3 = new NewsFeed({ storage: mem(), fetchFn: async () => resp({ enabled: false, items: [] }) });
  await f3.poll();
  assert.equal(f3.status, 'disabled'); assert.match(f3.emptyText(), /ARGENT_NEWS=0/);
  f3.enabled = false; assert.equal(f3.emptyText(), 'News is off');
});

test('demo/replay: canned stories, no request goes out', async () => {
  let calls = 0;
  const feed = new NewsFeed({ storage: mem(), fetchFn: async () => { calls++; throw new Error('x'); } });
  feed.setCanned(true);
  await feed.poll();
  assert.equal(calls, 0);
  assert.ok(feed.stories().length >= 4);
  assert.ok(feed.stories().every((s) => /^https:\/\/example\.com\//.test(s.url)));
  assert.ok(cannedStories(1000).some((s) => s.mood === 'serious'));
  const r = rig({ stories: feed.stories() });
  r.idler('a'); r.idler('b'); r.step(20_000);
  assert.equal(r.lc.started, 1);
  assert.equal(calls, 0);
});

test('ageText', () => {
  assert.equal(ageText(10_000), 'just now'); assert.equal(ageText(5 * 60_000), '5 min ago'); assert.equal(ageText(3 * 3600_000), '3 h ago'); assert.equal(ageText(72 * 3600_000), '3 d ago');
});

test('page wiring: News button, settings checkbox, no innerHTML for story text', () => {
  assert.match(html, /id="news"[^>]*aria-expanded="false"/);
  assert.match(html, /id="news-on"/);
  const ui = readFileSync(new URL('../ops-room/news-ui.js', import.meta.url), 'utf8');
  assert.doesNotMatch(ui, /innerHTML|insertAdjacentHTML|outerHTML/);
  assert.match(ui, /noopener noreferrer/);
  const css = readFileSync(new URL('../ops-room/style.css', import.meta.url), 'utf8');
  assert.match(css, /pointer: coarse\)[^}]*a\.news-link[^}]*min-height: 44px/s);
});

// ───────────── fix round 1 (Counterintel) ─────────────

test('NewsFeed.poll times out a hung Wire and is usable again afterwards', async () => {
  let calls = 0, signalSeen = null;
  const hang = (url, init) => { calls++; signalSeen = init.signal; return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason))); };
  const feed = new NewsFeed({ storage: mem(), fetchFn: hang, timeoutMs: 40 });
  assert.equal(FETCH_TIMEOUT_MS, 15_000, 'the default is 15 s');
  const keepAlive = setInterval(() => {}, 50);          // AbortSignal.timeout's own timer is unref'd: keep the test process running
  const t0 = Date.now();
  await feed.poll();
  assert.ok(Date.now() - t0 < 2000, 'returned after the timeout');
  assert.ok(signalSeen instanceof AbortSignal);
  assert.equal(feed.busy, false, 'busy was reset');
  assert.equal(feed.status, 'offline');
  await feed.poll();
  assert.equal(calls, 2, 'a later poll is allowed');
  feed.items = [story('k', 'Kept')]; feed.status = 'ok';
  await feed.poll();
  assert.equal(feed.items.length, 1, 'a timeout keeps the stories it had');
  assert.equal(feed.status, 'ok');
  clearInterval(keepAlive);
});

test('the News toggle says it stops the chat and the panel only, and that the Wire keeps fetching unless ARGENT_NEWS=0', () => {
  const ui = readFileSync(new URL('../ops-room/news-ui.js', import.meta.url), 'utf8');
  for (const text of [ui, html]) {
    assert.match(text, /chat/i);
    assert.match(text, /Wire keeps fetching/);
    assert.match(text, /ARGENT_NEWS=0/);
  }
  assert.match(html, /id="news-on"/);
  assert.match(html, /id="news"[^>]*title="[^"]*Wire keeps fetching/);
  assert.match(ui, /news-hint/);
});
