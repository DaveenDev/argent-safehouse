// Ops Room hardening (M-023): map.json failure notice, reconnect snapshot merge, 2D demand gate, and source checks for the
// polish gaps (window.argent gate, no CDN three.js, font fallback, one reducedMotion).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadMap, mapErrorText, showMapError } from '../ops-room/map-load.js';
import { createSnapshotMerge } from '../ops-room/snapshot-merge.js';
import { needs2dFrame, figureAnimating, IDLE_REDRAW_MS } from '../ops-room/office-demand.js';

const src = (f) => readFileSync(new URL(`../ops-room/${f}`, import.meta.url), 'utf8');

// a minimal document: elements keep textContent, children and listeners (no HTML parsing, so an injected tag stays text)
function fakeDoc() {
  const mk = (tag) => ({ tag, children: [], attrs: {}, listeners: {}, textContent: '', className: '',
    setAttribute(k, v) { this.attrs[k] = v; }, append(...c) { this.children.push(...c); }, addEventListener(t, f) { this.listeners[t] = f; } });
  const body = mk('body');
  return { body, createElement: mk };
}
const quiet = (fn) => { const w = console.warn; console.warn = () => {}; return Promise.resolve(fn()).finally(() => { console.warn = w; }); };

// ── gap 16: map.json ──
test('loadMap returns the parsed map when the fetch works', async () => {
  const map = await loadMap({ fetchFn: async () => ({ ok: true, json: async () => ({ w: 3 }) }), doc: fakeDoc() });
  assert.deepEqual(map, { w: 3 });
});

test('loadMap shows a visible alert and resolves null when the fetch fails, is not ok, or is not JSON', async () => {
  const cases = [
    async () => { throw new TypeError('Failed to fetch'); },
    async () => ({ ok: false, status: 503, json: async () => ({}) }),
    async () => ({ ok: true, json: async () => { throw new SyntaxError('bad json'); } }),
    async () => ({ ok: true, json: async () => null }),
    async () => ({ ok: true, json: async () => [] }),
  ];
  for (const fetchFn of cases) {
    const doc = fakeDoc();
    const map = await quiet(() => loadMap({ fetchFn, doc }));
    assert.equal(map, null);
    assert.equal(doc.body.children.length, 1);
    const box = doc.body.children[0];
    assert.equal(box.attrs.role, 'alert');
    assert.match(box.children[0].textContent, /could not load its office map/);
    assert.equal(box.children[1].textContent, 'Reload');
  }
});

test('the error notice sets text only, never HTML, and caps the reason', () => {
  const doc = fakeDoc();
  showMapError(doc, new Error('<img src=x onerror=alert(1)>' + 'z'.repeat(500)));
  const p = doc.body.children[0].children[0];
  assert.ok(p.textContent.includes('<img src=x onerror=alert(1)>'));   // kept as text: textContent is not parsed
  assert.ok(p.innerHTML === undefined);
  assert.ok(mapErrorText(new Error('z'.repeat(500))).length < 300);
});

test('main.js loads the map through loadMap and parks instead of throwing when it is missing', () => {
  const main = src('main.js');
  assert.match(main, /const map = await loadMap\(\);/);
  assert.match(main, /if \(!map\) await new Promise\(\(\) => \{\}\)/);
  assert.ok(!/fetch\('map\.json'\)/.test(main));
});

// ── gap 15: reconnect snapshot ──
const ev = (at, session = 's1') => ({ at, session, event: 'PreToolUse' });

test('the first snapshot resets and applies everything', () => {
  const m = createSnapshotMerge();
  const p = m.plan([ev(10), ev(20)]);
  assert.equal(p.reset, true);
  assert.equal(p.events.length, 2);
});

test('a snapshot after a reconnect keeps state and applies only newer events', () => {
  const m = createSnapshotMerge();
  m.plan([ev(10), ev(20)]);
  m.note(30);   // a live event the page applied
  const p = m.plan([ev(10), ev(20), ev(30), ev(40), ev(50)]);
  assert.equal(p.reset, false);
  assert.deepEqual(p.events.map((e) => e.at), [40, 50]);
  assert.deepEqual(m.plan([ev(40), ev(50)]).events, [], 'a second replay adds nothing');
});

test('a reconnect snapshot with no events (the Wire lost its history) resets, and the next one is a first snapshot again', () => {
  const m = createSnapshotMerge();
  m.plan([ev(10)]);
  assert.equal(m.plan([]).reset, true);
  assert.equal(m.plan([ev(5)]).reset, true);
});

test('a restarted Wire with a non-empty new snapshot (nothing overlaps) resets', () => {
  const m = createSnapshotMerge();
  m.plan([ev(10), ev(20)]);
  m.note(30);
  const p = m.plan([ev(500, 'new'), ev(510, 'new')]);
  assert.equal(p.reset, true);
  assert.deepEqual(p.events.map((e) => e.at), [500, 510]);
  assert.equal(m.plan([ev(500, 'new'), ev(510, 'new'), ev(520, 'new')]).reset, false, 'after the reset it merges again');
});

test('a gap longer than the Wire history (the snapshot starts after the last event seen) resets', () => {
  const m = createSnapshotMerge();
  m.plan([ev(10), ev(20)]);
  const tail = Array.from({ length: 5 }, (_, i) => ev(1000 + i));   // only the newest events survived the ring
  const p = m.plan(tail);
  assert.equal(p.reset, true);
  assert.equal(p.events.length, 5);
});

test('a snapshot that starts at the last event seen overlaps and still merges', () => {
  const m = createSnapshotMerge();
  m.plan([ev(10), ev(20)]);
  const p = m.plan([ev(20), ev(25)]);
  assert.equal(p.reset, false);
  assert.deepEqual(p.events.map((e) => e.at), [25]);
});

test('events without a usable time are not replayed after a reconnect', () => {
  const m = createSnapshotMerge();
  m.plan([ev(10)]);
  const p = m.plan([ev(10), { session: 's', event: 'x' }, { at: 'soon', session: 's', event: 'x' }, ev(11)]);
  assert.deepEqual(p.events.map((e) => e.at), [11]);
});

test('main.js merges the snapshot and notes live events', () => {
  const main = src('main.js');
  assert.match(main, /snapshotMerge\.plan\(liveEvents\(events\)\)/);
  assert.match(main, /if \(plan\.reset && !keepDemo\)/);
  assert.match(main, /snapshotMerge\.note\(isDemoSession\(ev\?\.session\) \? null : ev\?\.at\)/);
});

// ── gap 12: 2D demand gate ──
test('a quiet 2D office redraws only on the idle heartbeat; a moving one every frame', () => {
  assert.equal(needs2dFrame({ dirty: false, busy: false, sinceLastMs: 33 }), false);
  assert.equal(needs2dFrame({ dirty: false, busy: false, sinceLastMs: IDLE_REDRAW_MS }), true);
  assert.equal(needs2dFrame({ dirty: true, busy: false, sinceLastMs: 1 }), true);
  assert.equal(needs2dFrame({ dirty: false, busy: true, sinceLastMs: 1 }), true);
});

test('figureAnimating: walking, fading, moving states and bubbles animate; a seated idle figure does not', () => {
  assert.equal(figureAnimating({ state: 'idle' }), false);
  assert.equal(figureAnimating({ state: 'away' }), false);
  assert.equal(figureAnimating({ state: 'working', alpha: 1 }), false);
  assert.equal(figureAnimating({ state: 'idle', walking: true }), true);
  assert.equal(figureAnimating({ state: 'idle', leaving: true }), true);
  assert.equal(figureAnimating({ state: 'idle', alpha: 0.4 }), true);
  for (const state of ['typing', 'reading', 'play', 'clearance', 'shredding']) assert.equal(figureAnimating({ state }), true, state);
  assert.equal(figureAnimating({ state: 'idle' }, { text: 'hi' }), true);
});

test('the 2D renderer draws on demand and is invalidated by resize', () => {
  const r = src('render.js');
  assert.match(r, /invalidate\(\) \{ this\.dirty = true; \}/);
  assert.match(r, /needs2dFrame\(\{ dirty, busy, sinceLastMs: now - this\.lastDraw \}\)/);
  assert.match(r, /this\.dirty = true;\s*\/\/ a resized canvas is blank/);
});

// ── gap 13: one WebGL context ──
test('entering Tactical frees the office 3D renderer, leaving it restores the view without storing a choice', () => {
  const main = src('main.js');
  assert.match(main, /function releaseOffice3d\(\) \{[\s\S]*?r3d\.dispose\(\); r3d = null; r3dDetail = null;/);
  assert.match(main, /releaseOffice3d\(\);\s*syncOffice\(\);/);
  assert.match(main, /if \(restoreView && !switching\) \{ const v = restoreView; restoreView = null; setView\(v, false\); \}/);
  assert.match(main, /const held = tac\.active && r3d \? mode : null;/);
});

// ── gap 19: window.argent ──
test('window.argent exists only with ?debug or ?stats', () => {
  const main = src('main.js');
  const lines = main.split(/\r?\n/);
  const i = lines.findIndex((l) => l.includes('window.argent = {'));
  assert.ok(i > 0);
  assert.match(lines[i], /if \(q\.has\('debug'\) \|\| q\.has\('stats'\)\) window\.argent/);
  assert.equal(main.match(/window\.argent =/g).length, 1);
});

// ── gap 14: three.js sources ──
test('three.js loads only from the vendored copy', () => {
  const r = src('render3d.js');
  assert.ok(!/https?:\/\/cdn\./.test(r));
  assert.match(r, /const THREE_SOURCES = \[\s*'\.\/vendor\/three\.module\.min\.js',\s*\];/);
});

// ── gap 18: fonts ──
test('the mono font stack has no @font-face and ends in a system monospace fallback', () => {
  const css = src('style.css');
  assert.ok(!/@font-face/.test(css));
  const m = css.match(/--mono:\s*([^;]+);/);
  assert.ok(m);
  const faces = m[1].split(',').map((s) => s.trim());
  assert.equal(faces[0], '"JetBrains Mono"');
  assert.ok(faces.includes('ui-monospace') && faces.includes('Menlo') && faces.includes('Consolas'));
  assert.equal(faces.at(-1), 'monospace');
});

// ── gaps 17, 20 ──
test('no HD-2D naming is left and tactical.js uses motion.js for reduced motion', () => {
  for (const f of ['main.js', 'demand.js', 'pose.js', 'render3d.js', 'tactical.js']) assert.ok(!/HD-2D/.test(src(f)), f);
  const t = src('tactical.js');
  assert.match(t, /import \{ reducedMotion \} from '\.\/motion\.js';/);
  assert.ok(!/const reducedMotion =/.test(t));
});
