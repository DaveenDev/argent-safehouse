// The Demo toggle and badge (ops-room/demo.js, wired in main.js) on fake elements and a fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDemo, isDemoSession, liveEvents, DEMO_PREFIX } from '../ops-room/demo.js';

const RECORDING = ['// a comment', '{"at":1000,"session":"a","event":"SessionStart"}', '{"at":1500,"session":"a","event":"Stop"}', ''].join('\n');

function rig({ text = RECORDING, hold = false } = {}) {
  const button = { textContent: '▶ Demo' }, badge = { hidden: true };
  const events = [], timers = [], loads = [];
  let release;
  const gate = new Promise((ok) => { release = ok; });
  const demo = createDemo({
    button, badge,
    loadText: async () => { loads.push(1); if (hold) await gate; return text; },
    onEvent: (ev) => events.push(ev),
    sessionIds: () => [...new Set(events.map((e) => e.session))],
    setTimer: (fn, ms) => { timers.push({ fn, ms, live: true }); return timers.length - 1; },
    clearTimer: (i) => { if (timers[i]) timers[i].live = false; },
    now: () => 123456,
  });
  const fire = () => { for (const t of timers.filter((x) => x.live)) { t.live = false; t.fn(); } };
  return { demo, button, badge, events, timers, loads, release, fire };
}

test('the badge is a status region in the page and the demo prefix is one constant', () => {
  const html = readFileSync(new URL('../ops-room/index.html', import.meta.url), 'utf8');
  assert.match(html, /<span id="demo-badge"[^>]*role="status"/);
  assert.equal(DEMO_PREFIX, 'demo:');
});

test('a run shows the badge, schedules every event with demo-prefixed sessions, and ends by itself', async () => {
  const r = rig();
  await r.demo.toggle();
  assert.equal(r.badge.hidden, false);
  assert.equal(r.button.textContent, '■ Stop demo');
  assert.equal(r.demo.running(), true);
  assert.deepEqual(r.timers.map((t) => t.ms), [0, 500, 1500 - 1000 + 6000]);
  r.fire();
  assert.deepEqual(r.events.map((e) => e.session), ['demo:' + (123456).toString(36).slice(-4) + ':a', 'demo:' + (123456).toString(36).slice(-4) + ':a']);
  assert.equal(r.badge.hidden, true, 'the run ended: badge hidden');
  assert.equal(r.button.textContent, '▶ Demo');
  assert.equal(r.demo.running(), false);
});

test('a second click while the recording is loading starts no second run', async () => {
  const r = rig({ hold: true });
  const first = r.demo.toggle();
  assert.equal(r.demo.loading(), true);
  await r.demo.toggle();                 // second click while loading
  await r.demo.toggle();                 // and a third
  assert.equal(r.loads.length, 1, 'the recording was asked for once');
  r.release();
  await first;
  assert.equal(r.demo.loading(), false);
  assert.equal(r.timers.length, 3, 'one run: two events and the end timer');
  assert.equal(r.badge.hidden, false);
});

test('a click during a run stops it: timers cleared, demo sessions ended, badge hidden', async () => {
  const r = rig();
  await r.demo.toggle();
  r.timers[0].live = false; r.timers[0].fn();          // the first event has played
  await r.demo.toggle();
  assert.ok(r.timers.every((t) => !t.live), 'nothing is left scheduled');
  assert.equal(r.events.at(-1).event, 'SessionEnd');
  assert.ok(isDemoSession(r.events.at(-1).session));
  assert.equal(r.badge.hidden, true);
  assert.equal(r.button.textContent, '▶ Demo');
});

test('a recording that fails to load leaves the button usable and the badge hidden', async () => {
  const r = rig();
  const bad = createDemo({ button: r.button, badge: r.badge, loadText: async () => { throw new Error('offline'); }, onEvent() {}, sessionIds: () => [] });
  await bad.toggle();
  assert.equal(bad.loading(), false);
  assert.equal(r.badge.hidden, true);
});

test('only the demo may use the demo prefix: Wire events and snapshots that wear it are dropped', () => {
  assert.equal(isDemoSession('demo:ab12:a'), true);
  assert.equal(isDemoSession('abc-demo:'), false);
  assert.equal(isDemoSession(undefined), false);
  const kept = liveEvents([{ session: 'real-1' }, { session: 'demo:zz:x' }, null, { event: 'x' }]);
  assert.deepEqual(kept.map((e) => e?.session), ['real-1', undefined, undefined]);
  assert.deepEqual(liveEvents(undefined), []);
  const main = readFileSync(new URL('../ops-room/main.js', import.meta.url), 'utf8');
  assert.match(main, /liveEvents\(events\)/);
  assert.match(main, /!isDemoSession\(ev\?\.session\)\) onEvent\(ev\)/);
});
