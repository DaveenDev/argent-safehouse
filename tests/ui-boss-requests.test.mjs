import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { World } from '../ops-room/world.js';
import { Ops } from '../ops-room/state.js';
import { Renderer, displayName } from '../ops-room/render.js';
import { clampWireHeight, wireMaxHeight, WIRE_MIN, WIRE_DEFAULT } from '../ops-room/wire-state.js';
import { growHeight } from '../ops-room/console-bar.js';
import { ICON_NAMES } from '../ops-room/icons.js';

const read = (f) => readFileSync(new URL(`../ops-room/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const map = JSON.parse(read('map.json'));
const html = read('index.html');
const css = read('style.css');

// ───────────── sprite labels ─────────────

test('displayName: the persona name only; the role, then the project, join on hover or selection', () => {
  const ops = new Ops(new World(map));
  ops.apply({ at: 1, session: 'one-1111111', project: 'api', event: 'SessionStart' });
  ops.apply({ at: 2, session: 'one-1111111', project: 'api', event: 'PreToolUse', tool: 'Agent', subagent: 'forger', desc: 'x' });
  const ents = [...ops.ents.values()];
  const handler = ents.find((e) => e.kind === 'handler'), op = ents.find((e) => e.kind === 'op');
  assert.ok(handler && op);
  assert.equal(displayName(handler, ops), 'King');
  assert.equal(displayName(handler, ops, { hover: false }), 'King');
  assert.equal(displayName(handler, ops, { hover: true }), 'King (Handler) · api');
  assert.equal(displayName(op, ops), 'Loid');
  assert.equal(displayName(op, ops, { hover: true }), 'Loid (Forger) · api');
});

test('displayName: hover without a known project shows name and role; an agent with no persona keeps its codename', () => {
  const ops = new Ops(new World(map));
  assert.equal(displayName({ kind: 'handler', session: 'nope' }, ops, { hover: true }), 'King (Handler)');
  assert.equal(displayName({ kind: 'op', name: 'Forger', session: 'nope' }, ops, { hover: true }), 'Loid (Forger)');
  assert.equal(displayName({ kind: 'op', name: 'Forger' }, undefined, { hover: true }), 'Loid (Forger)');
  assert.equal(displayName({ kind: 'op', name: 'Linguist', type: 'linguist' }, ops), 'Linguist');
  assert.equal(displayName({ kind: 'op', name: 'Linguist', type: 'linguist' }, ops, { hover: true }), 'Linguist');
});

// ───────────── the conference table ─────────────

test('World.tableRect and onTable follow the map (round conf_table 5,4 4x4)', () => {
  const w = new World(map);
  assert.deepEqual(w.tableRect(), { x: 5, y: 4, w: 4, h: 4 });
  assert.equal(w.onTable(7, 6), true);
  assert.equal(w.onTable(5.2, 6), true);
  assert.equal(w.onTable(8.8, 6), true);
  assert.equal(w.onTable(5.05, 4.05), false);   // a corner of the square is off the round table
  assert.equal(w.onTable(4.9, 6), false);
  assert.equal(w.onTable(9.1, 6), false);
  assert.equal(w.onTable(7, 8.1), false);
  assert.equal(new World({ ...map, furniture: [] }).tableRect(), null);
  assert.equal(new World({ ...map, furniture: [] }).onTable(5, 5), false);
});

test('2D hitTable maps CSS px to tiles through the view (scale, offset, dpr)', () => {
  const world = new World(map);
  const self = { world, view: { ox: 32, oy: 16, scale: 2 }, dpr: 1 };
  const tile = (tx, ty) => Renderer.prototype.hitTable.call(self, 32 + tx * 16 * 2, 16 + ty * 16 * 2);
  assert.equal(tile(7, 5), true);
  assert.equal(tile(2, 5), false);
  assert.equal(tile(7, 8.5), false);
  const hi = { world, view: { ox: 0, oy: 0, scale: 4 }, dpr: 2 };      // 2x display: CSS px are half the canvas px
  assert.equal(Renderer.prototype.hitTable.call(hi, (7 * 16 * 4) / 2, (5 * 16 * 4) / 2), true);
  assert.equal(Renderer.prototype.hitTable.call({ world, view: null, dpr: 1 }, 10, 10), false);
});

test('main.js: a table click enters Tactical only after agents, drags, tacBusy and tac.active are ruled out', () => {
  const main = read('main.js');
  assert.match(main, /const tableClickable = \(\) => !tac\.active && !tacBusy && officeVisible\(\)/);   // only while the Office panel is on screen
  assert.match(main, /if \(dragged\) \{ dragged = false; return; \}[\s\S]*if \(renderer\.hover\) \{[\s\S]*?return;\s*\}[\s\S]*tableClickable\(\) && !renderer\.hitTest\(ops, p\.x, p\.y\) && renderer\.hitTable\(p\.x, p\.y\)/);
  assert.match(main, /Click to enter the Tactical Ops Room \(or press T\)/);
  assert.match(read('render3d.js'), /hitTable\(cssX, cssY\)/);
});

test('Tactical room: no header button (the table enters); a door button in the room top-right leaves it', () => {
  const main = read('main.js'), html = read('index.html'), css = read('style.css');
  assert.match(html, /<button id="tac"[^>]*\shidden>/, 'the header button starts hidden');
  assert.ok(!/\$\('tac'\)\.hidden\s*=|\bb\.hidden\s*=/.test(main), 'nothing ever shows the header button');
  assert.match(html, /<button id="tac-exit" type="button" class="tac-exit"[^>]*aria-label="Leave the Tactical Ops Room"[^>]*hidden><span class="ico" data-icon="door"/);
  assert.ok(ICON_NAMES.includes('door'));
  assert.match(main, /exitBtn\.hidden = !t;/, 'the door shows only inside the room');
  assert.match(main, /\$\('tac-exit'\)\.addEventListener\('click', \(\) => \{ if \(tacBusy \|\| !tac\.active\) return; exitTactical\(\); \}\);/);
  // leaving by the door, Esc or the table-less paths all drop focus to the body (the controls hide): exitTactical hands it to #main
  assert.match(main, /function exitTactical\(\) \{[\s\S]*?dirty = true;[\s\S]*?document\.activeElement === document\.body\) \$\('main'\)\.focus\(\{ preventScroll: true \}\);\s*\}/);
  assert.match(css, /\.tac-exit \{\s*position: absolute; right: 10px; top: 10px;/);
});

test('T enters the Tactical room from the keyboard, with the table click\'s gates and never while typing or in a dialog', () => {
  const main = read('main.js');
  const at = main.indexOf('const isTKey');
  assert.ok(at > 0, 'a T key handler exists');
  assert.match(main, /const isTKey = \(ev\) => ev\.key\.toLowerCase\(\) === 't' \|\| \(ev\.code === 'KeyT' && !\/\^\[a-z\]\$\/i\.test\(ev\.key\)\);/, 'T, or the T key of a non-Latin layout (not another Latin letter)');
  const block = main.slice(at, main.indexOf('// Esc closes the topmost thing first', at));
  for (const guard of ['ev.repeat', 'ev.isComposing', 'ev.defaultPrevented', 'ev.ctrlKey', 'ev.metaKey', 'ev.altKey', 'ev.shiftKey']) assert.ok(block.includes(guard), guard);
  assert.match(block, /closest\?\.\('input, textarea, select, button, a, \[contenteditable\]'\)/, 'typing and focused controls are left alone');
  assert.match(block, /!tableClickable\(\) \|\| detail\.isOpen\(\) \|\| dialogOpen\(\)\) return;/, 'dialogs and popovers block it');
  // a dialog inside a hidden parent (the New session card) is not open: it used to block T all the time
  assert.match(main, /const dialogOpen = \(\) => \[\.\.\.document\.querySelectorAll\('\[aria-modal="true"\]:not\(\[hidden\]\), \.team-pop:not\(\[hidden\]\)'\)\]\.some\(\(n\) => !n\.closest\('\[hidden\]'\)\);/);
  assert.match(block, /tacBroken = false;[^\n]*\n\s*enterTactical\(\);/);
  // the camera keys must not collide with it
  assert.ok(!/\bt: '/.test(main.slice(main.indexOf("q: 'left'") - 10, main.indexOf("q: 'left'") + 120)), 'T is not a camera key');
});

// ───────────── the Wire panel ─────────────

test('report panel height: default, clamp to [min, max], junk falls back, small windows never go below the minimum', () => {
  assert.equal(clampWireHeight(undefined, 500), WIRE_DEFAULT);
  assert.equal(clampWireHeight('abc', 500), WIRE_DEFAULT);
  assert.equal(clampWireHeight('200', 500), 200);
  assert.equal(clampWireHeight(10, 500), WIRE_MIN);
  assert.equal(clampWireHeight(900, 300), 300);
  assert.equal(clampWireHeight(150.6, 500), 151);
  assert.equal(clampWireHeight(500, 20), WIRE_MIN);
  assert.equal(clampWireHeight(700), 700);
});

test('wire max height keeps the stage a sensible minimum, with or without the Terminal panel', () => {
  assert.equal(wireMaxHeight(900, { header: 56 }), 900 - 56 - 160);
  assert.equal(wireMaxHeight(900, { header: 56, terminal: 280 }), 900 - 56 - 280 - 160);
  assert.equal(wireMaxHeight(300, { header: 56, terminal: 280 }), WIRE_MIN);
  assert.equal(wireMaxHeight(NaN), Infinity);
});

test('index.html: the Wire is the Activity tab (hidden until chosen) with a described info button', () => {
  // ARG-075: the report panel and its grip under the office are gone; raw events stay out of sight until the boss picks the tab
  assert.ok(!html.includes('id="dock-grip"') && !html.includes('id="tech-toggle"'), 'no report panel grip, no disclosure');
  assert.match(html, /<button id="side-tab-activity"[^>]*role="tab"[^>]*data-tab="activity"[^>]*aria-selected="false"[^>]*aria-controls="pane-activity"/);
  assert.match(html, /<section id="pane-activity"[^>]*role="tabpanel"[^>]*aria-labelledby="side-tab-activity" hidden>/, 'raw events are hidden by default');
  assert.ok(html.indexOf('id="ticker"') > html.indexOf('id="pane-activity"'));
  assert.ok(!html.includes('id="wire-toggle"'), 'the old show-or-hide Wire button is gone');
  assert.match(html, /<button id="wire-info"[^>]*aria-label="About the Wire"[^>]*aria-describedby="wire-info-tip"/);
  assert.match(html, /id="wire-info-tip"[^>]*role="tooltip"/);
  assert.match(html, /data-icon="info"/);
  assert.ok(ICON_NAMES.includes('info'));
  assert.match(html, /<ol id="ticker"[^>]*aria-live="off"/);                      // main.js still owns the live-region switch
});

test('wire-panel.js: Esc closes the info popover; choosing the Activity tab mutes the live region first', () => {
  const src = read('wire-panel.js');
  assert.ok(src.includes('Escape'));
  assert.match(src, /side\?\.onChange\(\(tab\) => \{ if \(tab === 'activity'\) onOpen\?\.\(\); \}\)/);
  assert.match(read('main.js'), /mountWirePanel\(document, \{ side, onOpen: \(\) => \{ muteTicker\(\);/);
});

// ───────────── the prompt box ─────────────

test('growHeight: follows the text, never under the dragged height, never over the cap', () => {
  assert.equal(growHeight({ natural: 60, floor: 0, cap: 240 }), 60);
  assert.equal(growHeight({ natural: 60, floor: 150, cap: 240 }), 150);
  assert.equal(growHeight({ natural: 400, floor: 150, cap: 240 }), 240);
  assert.equal(growHeight({ natural: 400, floor: 300, cap: 240 }), 240);
  assert.equal(growHeight({ natural: 60.4 }), 60);
});

test('Comms Hub: stacked session tabs, Add project menu with New session, Resume and Closed tabs (index.html)', () => {
  assert.match(html, /id="project-switcher"[^>]*role="tablist"[^>]*aria-label="Sessions"/);   // ARG-083: the spines of the session stack
  assert.match(html, /id="session-stack"[\s\S]*id="project-switcher"[\s\S]*id="session-main"[^>]*role="tabpanel"/);
  assert.match(html, /id="add-project"[^>]*aria-haspopup="menu"[^>]*aria-controls="add-project-menu"[^>]*aria-label="Add project"/);
  const menu = /id="add-project-menu"[\s\S]*?<\/div>/.exec(html)?.[0] ?? '';
  assert.match(menu, /role="menu"/);
  assert.match(menu, />New session</);
  assert.match(menu, />Resume</);
  assert.match(menu, /data-act="closed"[^>]*>Closed tabs</);
  assert.match(html, /id="project-empty"/);                      // the empty state names both ways to add a project
});

test('console-panel.js: Wire strings are DATA (no innerHTML), plain-language messages, saved selection, selected-only streaming', () => {
  const src = read('console-panel.js');
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|outerHTML/);
  assert.doesNotMatch(src, /Choose a folder in the window that opened/);   // the native folder dialog is gone (see new-session.test.mjs)
  assert.match(src, /4 projects are running: stop one first/);
  assert.match(src, /Stop \$\{name\}\? It is working\./);
  assert.match(src, /this session may be live in another window/);
  assert.match(src, /argent\.console\.project/);
  assert.match(src, /selectedHandler: handlerTab\(\)/);          // only the selected Handler streams
  assert.match(src, /setAttribute\('role', 'tab'\)/);
  assert.doesNotMatch(src, /handlerSession/);                      // the old single-Handler shape is gone
});

test('console-panel.js: Remove project always asks first and says what it does', () => {
  const src = read('console-panel.js');
  const branch = /if \(act === 'remove'\) \{[\s\S]*?\n    \}/.exec(src)?.[0] ?? '';
  assert.ok(branch, 'remove branch found');
  assert.match(branch, /if \(!globalThis\.confirm\(removeText\(t, name\)\)\) return;/);   // unconditional, not only while working
  assert.ok(branch.indexOf('confirm') < branch.indexOf('projectRemove'), 'asks before removing');
  assert.match(src, /Remove \$\{name\} from the Ops Room\?/);
  assert.match(src, /Its Handler will be stopped/);
  assert.match(src, /Files in the project folder are not touched\./);
});

test('style.css: the switcher uses tokens only', () => {
  const block = css.split('\n').filter((l) => /^\.(proj-|project-switcher|add-panel|add-menu)/.test(l)).join('\n');
  assert.ok(block.length > 200);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgba?\((?!var)/);
});

test('prompt box: one line, grows and resizes vertically, capped; Enter and Shift+Enter keep their meaning', () => {
  const src = read('console-bar.js');
  assert.match(src, /id: 'console-bar-input', rows: 1/);   // ARG-075: starts at one line on small screens
  assert.match(src, /ev\.key === 'Enter' && !ev\.shiftKey\) \{ ev\.preventDefault\(\); form\.requestSubmit\(\)/);
  assert.match(css, /\.console-bar textarea \{[^}]*resize: vertical; min-height: calc\(1\.4em \+ 14px\); max-height: min\(240px, 25vh\)/);
});

// ───────────── ARG-075: room on small screens ─────────────

test('header is one row: brand, then the navigation, then the status cluster; no subtitle', () => {
  const header = html.slice(html.indexOf('<header class="bar">'), html.indexOf('</header>'));
  const at = (s) => header.indexOf(s);
  assert.ok(at('class="brand"') < at('id="primary-nav"') && at('id="primary-nav"') < at('class="status"'), 'DOM order is the visual order (focus order follows it)');
  assert.ok(!header.includes('<p>Ops Room</p>'));
  assert.match(css, /\.bar \{[^}]*min-height: 48px; padding: 0 16px;/);
  assert.match(css, /\.nav \{[^}]*flex: 1 1 0; min-width: 0; overflow-x: auto;/, 'the nav scrolls before the header wraps');
});

test('Comms Hub: one project row holds the Handler menu; Open issues hides at zero and counts on the tab', () => {
  const row = html.slice(html.indexOf('id="proj-row"'), html.indexOf('id="add-project-menu"'));
  for (const id of ['chat-head', 'chat-menu-btn', 'chat-start', 'chat-note', 'project-count', 'add-project']) assert.ok(row.includes(`id="${id}"`), id);
  assert.match(html, /<section id="it-section" class="issues" aria-label="Issues" hidden>/);
  assert.match(html, /id="side-tab-chat"[^>]*>.*<span id="chat-tab-issues" class="tab-count" hidden><\/span><\/button>/);
  const tray = read('issues-tray.js');
  assert.match(tray, /X\.section\.hidden = !active\.length;/);
  assert.match(tray, /X\.tabCount\.hidden = !active\.length;/);
  const status = html.slice(html.indexOf('id="it-status"'), html.indexOf('class="it-sentrow"'));
  assert.ok(status.includes('id="it-sent-toggle"'), '"Show what was sent" is part of the one status line');
  assert.match(read('login-notice-ui.js'), /\(head\.closest\?\.\('\.proj-row'\) \?\? head\)\.after\(strip\)/);
});
