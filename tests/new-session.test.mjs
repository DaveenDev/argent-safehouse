import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const html = read('../ops-room/index.html');
const panel = read('../ops-room/console-panel.js');
const dialog = read('../ops-room/new-session.js');
const api = read('../ops-room/console-api.js');

test('index.html: the New session pop-up is a modal dialog with its labels, Copy buttons and a typed-path form', () => {
  assert.match(html, /<div id="new-session-card" class="ns-card" role="dialog" aria-modal="true" aria-labelledby="new-session-h">/);
  assert.match(html, /id="new-session-h"/);
  assert.match(html, /Open a terminal in the folder and run:/);
  assert.match(html, /<code[^>]*>argent<\/code>/);
  assert.match(html, /data-copy="argent"/);
  assert.match(html, /id="ns-recent"[^>]*aria-label="Recent folders"/);
  assert.match(html, /or type the full path/);
  assert.match(html, /<label for="ns-typed-input">/);
  const overlay = html.match(/<div id="new-session"[^>]*>/)[0];
  assert.match(overlay, /\bhidden\b/, 'closed on load');
});

test('new-session.js: why-note, fallback command, Esc, Tab trap, focus return, folders only through textContent', () => {
  assert.match(dialog, /browsers keep web pages away from your files/);
  assert.match(dialog, /fallbackCommand\(appRoot\)/);
  assert.match(dialog, /ev\.key !== 'Escape'/);
  assert.match(dialog, /trapTab\(card, \(\) => open\)/);
  assert.match(dialog, /returnFocus\(\)\?\.focus/);
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(dialog), 'paths from the Wire never become markup');
});

test('new-session.js: focus moves to the project after an add; the Copy helper restarts its timer and selects the text on failure', () => {
  assert.match(dialog, /else onAdded\(\);/);
  assert.match(dialog, /close\(true\); onAdded\(\);/);
  assert.match(panel, /onAdded: async \(\) =>/);
  assert.match(dialog, /clearTimeout\(resets\.get\(b\)\)/);
  assert.match(dialog, /createRange\(\)[\s\S]*selectNodeContents\(code\)[\s\S]*addRange/);
});

test('console-panel.js: the Handler menu acts on the project it was opened for; Restart stops before it starts', () => {
  assert.match(panel, /menuTab = selected;/);
  assert.match(panel, /menuAction\(menuTab, b\.dataset\.act\)/);
  assert.match(panel, /async function menuAction\(tabId, act\) \{\s*const t = handlerTabs\(\)\.find\(\(x\) => x\.id === tabId\);/);
  assert.ok(!/const t = handlerTab\(\);\s*if \(!t\) return;\s*const name/.test(panel), 'no more reading the selection at click time');
  assert.match(panel, /pick !== selected\) \{[^}]*closeMenu\(false\)/);
  assert.match(panel, /if \(!\(await runAction\(\(\) => api\.projectStop\(t\.id\)\)\)\) return;/);
  assert.match(panel, /already running, so nothing was resumed/);
});

test('the native folder dialog is gone from the client', () => {
  for (const src of [panel, api, dialog, html]) {
    assert.ok(!/pick_folder|pickFolder|PICK_MSG|folder window/.test(src));
  }
  assert.match(panel, /mountNewSession\(doc, \{/);
  assert.match(panel, /function newSession\(\) \{ closeAddPanel\(false\); newSessionDialog\.open\(\); \}/);
  assert.match(api, /\/console\/recent-folders/);
});
