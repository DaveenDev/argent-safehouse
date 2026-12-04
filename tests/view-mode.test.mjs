// The three office views (2D, 3D, HD-3D): the persistence mapping and the switch plan as pure functions, and the wiring in
// main.js and index.html as text checks (main.js needs a browser to run).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  VIEWS, VIEW_LABELS, STORAGE_KEY, DEFAULT_VIEW, parseView, resolveView, detailOf, viewOfDetail, planSwitch, viewAfterFailure, tacticalDetail,
} from '../ops-room/view-mode.js';
import { stageSummary } from '../ops-room/a11y.js';

const src = (f) => readFileSync(new URL(`../ops-room/${f}`, import.meta.url), 'utf8');

test('three views with their labels; the storage key is unchanged and HD-3D is the default', () => {
  assert.deepEqual([...VIEWS], ['2d', '3d', 'hd3d']);
  assert.deepEqual({ ...VIEW_LABELS }, { '2d': '2D', '3d': '3D', hd3d: 'HD-3D' });
  assert.equal(STORAGE_KEY, 'argent.view');
  assert.equal(DEFAULT_VIEW, 'hd3d');
});

test('persistence mapping: ?view= wins, then the stored value, then HD-3D; an old stored 3d keeps meaning the sprite 3D', () => {
  assert.equal(resolveView(null, null), 'hd3d', 'nothing saved: the default is HD-3D');
  assert.equal(resolveView(null, '2d'), '2d');
  assert.equal(resolveView(null, '3d'), '3d', 'a value stored before HD-3D existed is still the sprite 3D');
  assert.equal(resolveView(null, 'hd3d'), 'hd3d');
  assert.equal(resolveView('hd3d', '2d'), 'hd3d', 'the query wins over what was stored');
  assert.equal(resolveView('2d', 'hd3d'), '2d');
  assert.equal(resolveView('3d', 'hd3d'), '3d');
  assert.equal(resolveView('hd', null), 'hd3d', 'hd is an accepted alias');
  assert.equal(resolveView('HD-3D', null), 'hd3d');
  assert.equal(resolveView('tactical', '2d'), '2d', '?view=tactical opens the Tactical room and does not change the view');
  assert.equal(resolveView('tactical', null), 'hd3d');
  assert.equal(resolveView(undefined, 'garbage'), 'hd3d', 'an unknown stored value falls back to the default');
  assert.equal(resolveView('', ' 2D '), '2d');
  assert.equal(parseView('nope'), null);
});

test('each view needs the right renderer: 2D none, 3D standard, HD-3D hd', () => {
  assert.equal(detailOf('2d'), null);
  assert.equal(detailOf('3d'), 'standard');
  assert.equal(detailOf('hd3d'), 'hd');
  assert.equal(viewOfDetail(null), '2d'); assert.equal(viewOfDetail('standard'), '3d'); assert.equal(viewOfDetail('hd'), 'hd3d');
});

test('planSwitch: only one 3D renderer is alive; a switch between 3D and HD-3D disposes before it creates', () => {
  assert.deepEqual(planSwitch('2d', null), { mode: '2d', detail: null, dispose: false, create: false });
  assert.deepEqual(planSwitch('3d', null), { mode: '3d', detail: 'standard', dispose: false, create: true });
  assert.deepEqual(planSwitch('hd3d', null), { mode: 'hd3d', detail: 'hd', dispose: false, create: true });
  assert.deepEqual(planSwitch('3d', 'standard'), { mode: '3d', detail: 'standard', dispose: false, create: false }, 'same view again: keep the live renderer');
  assert.deepEqual(planSwitch('hd3d', 'hd'), { mode: 'hd3d', detail: 'hd', dispose: false, create: false });
  assert.deepEqual(planSwitch('hd3d', 'standard'), { mode: 'hd3d', detail: 'hd', dispose: true, create: true }, '3D -> HD-3D');
  assert.deepEqual(planSwitch('3d', 'hd'), { mode: '3d', detail: 'standard', dispose: true, create: true }, 'HD-3D -> 3D');
  assert.deepEqual(planSwitch('2d', 'hd'), { mode: '2d', detail: null, dispose: true, create: false }, 'to 2D frees the 3D renderer');
  assert.deepEqual(planSwitch('2d', 'standard'), { mode: '2d', detail: null, dispose: true, create: false });
  assert.equal(planSwitch('???', null).mode, 'hd3d', 'an unknown target is the default view');
  for (const t of VIEWS) for (const live of [null, 'standard', 'hd']) {   // never both: whatever is live is freed unless it is the one wanted
    const p = planSwitch(t, live);
    assert.ok(!(p.create && live != null && !p.dispose), `${live} -> ${t}: a new renderer is never created beside a live one`);
  }
  assert.equal(viewAfterFailure(), '2d', 'a WebGL or module failure in either 3D view falls back to 2D');
});

test('HD-3D is the default; a stored 2d or 3d and ?view= still win; a failed HD-3D load still falls back to 2D', () => {
  assert.equal(DEFAULT_VIEW, 'hd3d');
  assert.equal(resolveView(null, null), 'hd3d');
  assert.equal(resolveView(null, '2d'), '2d', 'a stored 2D is kept');
  assert.equal(resolveView(null, '3d'), '3d', 'a stored 3D is kept');
  assert.equal(resolveView('2d', null), '2d'); assert.equal(resolveView('3d', null), '3d');
  assert.equal(resolveView('3d', '2d'), '3d', '?view= beats what was stored');
  assert.equal(viewAfterFailure(), '2d');
  const main = src('main.js');
  assert.match(main, /mode = viewAfterFailure\(\);/, 'setView still falls back to 2D when the 3D load fails');
  assert.match(main, /if \(!three\) mode = '2d';/);
});

test('the Tactical room follows the office view: HD-3D seats figures, 2D and 3D keep the sprites', () => {
  assert.equal(tacticalDetail('hd3d'), 'hd');
  assert.equal(tacticalDetail('hd'), 'hd', 'the alias counts');
  assert.equal(tacticalDetail('3d'), 'standard');
  assert.equal(tacticalDetail('2d'), 'standard', 'never null: the room is 3D in every view');
  assert.equal(tacticalDetail(undefined), 'standard');
  assert.equal(tacticalDetail('???'), 'standard');
  assert.equal(tacticalDetail(DEFAULT_VIEW), 'hd');
});

test('the canvas description names the HD-3D view', () => {
  assert.equal(stageSummary([], 'hd3d'), 'Ops Room floor, HD-3D view. No agents on duty.');
  assert.equal(stageSummary([], '3d'), 'Ops Room floor, 3D view. No agents on duty.');
});

test('2D loads no 3D code: main.js imports view-mode.js statically, render3d.js only on demand, once per switch', () => {
  const main = src('main.js');
  assert.match(main, /from '\.\/view-mode\.js'/);
  assert.ok(!/^import[^;]*render3d/m.test(main), 'render3d.js is not a static import of main.js');
  assert.equal(main.match(/await import\('\.\/render3d\.js'\)/g).length, 1, 'one dynamic import, inside setView');
  const vm = src('view-mode.js');
  assert.ok(!/^\s*import\s/m.test(vm), 'view-mode.js is dependency-free');
});

test('setView wiring: the plan decides, the old 3D renderer is disposed before the next is created, failure falls back to 2D', () => {
  const main = src('main.js');
  const body = main.slice(main.indexOf('async function setView'), main.indexOf('Tactical Operations Room ──'));
  assert.match(body, /planSwitch\(mode, r3dDetail\)/);
  const dispose = body.indexOf('r3d.dispose()'), create = body.indexOf('await createRenderer3D(');
  assert.ok(dispose > 0 && create > dispose, 'dispose precedes create');
  assert.match(body, /createRenderer3D\(world, fresh, \$\('overlay3d'\), \{ detail: plan\.detail \}\)/, 'the detail is passed through');
  assert.match(body, /viewAfterFailure\(\)/);
  assert.match(body, /if \(switching\) return/, 'clicks during a switch wait');
  assert.match(body, /finally \{[^}]*switching = false/, 'the switch always ends');
  assert.match(main, /resolveView\(params\.get\('view'\), stored\)/);
  assert.match(main, /localStorage\.setItem\(STORAGE_KEY, mode\)/);
  assert.match(main, /dblclick/, 'double-click focus');
  assert.match(main, /focusOn/);
});

test('the Office panel header has a three-way group of real buttons with aria-pressed (keyboard accessible)', () => {
  const html = src('index.html');
  const panelHead = html.slice(html.indexOf('<header class="office-head">'), html.indexOf('<div class="stage"'));
  assert.ok(panelHead.indexOf('Office / Operations') < panelHead.indexOf('id="view"'), 'title first, the view switch after it (right side)');
  assert.ok(!html.slice(html.indexOf('<header class="bar">'), html.indexOf('<main')).includes('data-view='), 'no view button in the app header');
  const group = panelHead.slice(panelHead.indexOf('id="view"'));
  assert.match(group, /role="group"/);
  assert.match(group, /aria-label="Office view"/);
  const buttons = [...group.matchAll(/<button[^>]*data-view="([^"]+)"[^>]*aria-pressed="false"[^>]*>([^<]*)<\/button>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(buttons, [['2d', '2D'], ['3d', '3D'], ['hd3d', 'HD-3D']]);
  assert.ok(!/id="view"[^>]*<button[^>]*aria-pressed="false"><span class="ico"/.test(html), 'the old single toggle button is gone');
});

test('a view nobody chose is never stored: not on load, and not as a fallback after a failed HD-3D load', () => {
  const main = src('main.js');
  assert.match(main, /async function setView\(mode, remember = true\)/);
  assert.equal([...main.matchAll(/if \(remember\) \{ try \{ localStorage\.setItem\(STORAGE_KEY/g)].length, 2, 'both stores (the choice and the failure fallback) are guarded');
  assert.match(main, /const chosen = !!\(params\.get\('view'\) \|\| stored\)/);
  assert.match(main, /setView\(v, chosen\)/);
});
