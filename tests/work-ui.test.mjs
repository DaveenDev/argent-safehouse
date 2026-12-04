// Source and markup checks for the Work drawer (no DOM in Node): the dialog contract, untrusted text, the hook-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { svg, ICON_NAMES } from '../ops-room/icons.js';

const read = (p) => readFileSync(new URL(`../ops-room/${p}`, import.meta.url), 'utf8');
const ui = read('work-ui.js');
const html = read('index.html');
const main = read('main.js');
const css = read('style.css');
const MODULES = ['work-state.js', 'work-client.js', 'work-ui.js'];

test('dialog contract: role=dialog, aria-modal, labelled, Esc closes, focus returns, Tab is trapped', () => {
  assert.match(ui, /setAttribute\('role', 'dialog'\)/);
  assert.match(ui, /setAttribute\('aria-modal', 'true'\)/);
  assert.match(ui, /aria-labelledby', 'work-h'/);
  assert.match(ui, /ev\.key !== 'Escape'/);
  assert.match(ui, /ev\.stopPropagation\(\); setOpen\(false\)/);
  assert.match(ui, /import \{ trapTab \} from '\.\/dialog\.js'/);
  assert.match(ui, /trapTab\(root, \(\) => open\)/);
  assert.match(ui, /\(opener\?\.isConnected \? opener : btn\)\.focus\?\.\(\)/);   // focus returns to the opener, else the header button
  assert.match(ui, /closeBtn\.focus\(\)/);                                          // focus moves in on open
  assert.match(ui, /role', 'status'/);                                              // a live region for results
  assert.match(ui, /aria-live', 'polite'/);
});

test('untrusted text: no innerHTML, outerHTML, insertAdjacentHTML, document.write or eval in the three modules', () => {
  for (const m of MODULES) {
    const src = read(m);
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/, m);
  }
});

test('writes are limited to Verify and Adopt, each behind a confirmation and a busy state; nothing runs a command', () => {
  const client = read('work-client.js');
  assert.deepEqual([...client.matchAll(/call\('POST', `([^`]+)`/g)].map((x) => x[1].replace(/\$\{e\([a-z]+\)\}/g, '_')), ['/work/_/tasks/_/verify', '/work/_/adopt']);
  assert.match(ui, /window\.confirm\(/);
  assert.match(ui, /aria-busy/);
  assert.doesNotMatch(ui, /\/status|\/checkpoint|\bws\b|WebSocket|execFile|child_process/);
  assert.match(ui, /never runs them|never run from the page|This page never runs/);
});

test('polling floor and visibility are wired in', () => {
  assert.match(ui, /createPoller\(/);
  assert.match(ui, /visible: \(\) => !document\.hidden/);
  assert.match(ui, /poller\.stop\(\)/);
  assert.doesNotMatch(ui, /setInterval\(/);          // all timing goes through the poller
});

test('hook-in: briefcase icon, Projects page button, mountWork after News', () => {
  assert.ok(ICON_NAMES.includes('briefcase'));
  assert.match(svg('briefcase'), /stroke="currentColor"/);
  assert.match(html, /<button id="work"[^>]*aria-expanded="false"[^>]*>[^<]*<span class="ico" data-icon="briefcase" aria-hidden="true"><\/span>[^<]*Branches and handoffs<\/button>/);
  assert.ok(html.indexOf('id="view-projects"') < html.indexOf('id="work"') && html.indexOf('id="work"') < html.indexOf('id="view-missions"'), 'it sits on the Projects page');
  assert.match(html, /<button id="work"[^>]*title="[^"]+"/);
  assert.match(main, /import \{ mountWork \} from '\.\/work-ui\.js'/);
  assert.ok(main.indexOf('mountWork($,') > main.indexOf('mountNews($, newsFeed)'));       // so its Esc handler runs before the room's
});

test('styles: tokens only, coarse targets, reduced motion, visible focus on the heading', () => {
  const block = css.slice(css.indexOf('/* work registry drawer'), css.indexOf('/* Handler to-do cards'));
  assert.ok(block.length > 500);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/);
  assert.match(block, /@media \(pointer: coarse\)[^}]*\{[^}]*min-height: 44px/s);
  assert.match(block, /prefers-reduced-motion: reduce/);
  assert.match(block, /\.work-detail-h:focus-visible/);
  assert.match(block, /@media \(min-width: 720px\)/);
  assert.doesNotMatch(block, /font-size: (?:[0-9]|10|11)px/);       // nothing readable below 12px
});
