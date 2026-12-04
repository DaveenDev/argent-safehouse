import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { svg, iconHtml, ICON_NAMES } from '../ops-room/icons.js';

const html = readFileSync(new URL('../ops-room/index.html', import.meta.url), 'utf8');
const main = readFileSync(new URL('../ops-room/main.js', import.meta.url), 'utf8');

test('every icon is a currentColor, aria-hidden svg; unknown names give nothing', () => {
  assert.ok(ICON_NAMES.length >= 9);
  for (const n of ICON_NAMES) {
    const s = svg(n);
    assert.match(s, /^<svg viewBox="0 0 24 24"[^>]*stroke="currentColor"[^>]*aria-hidden="true"/, n);
    assert.doesNotMatch(s, /#[0-9a-f]{3,6}|rgb/i, n);              // no hardcoded colour
    assert.doesNotMatch(s, /<script|on\w+=/i, n);
  }
  assert.equal(svg('nope'), '');
  assert.equal(svg('__proto__'), '');
  assert.match(iconHtml('bell'), /^<span class="ico" aria-hidden="true"><svg/);
});

test('index.html: every data-icon exists, and the old emoji icons are gone from controls', () => {
  const used = [...html.matchAll(/data-icon="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(used.length >= 8);
  for (const n of used) assert.ok(ICON_NAMES.includes(n), n);
  for (const glyph of ['🔕', '🔔', '❗', '⚙', '◪', '⟲', '⟳', '⌂']) assert.ok(!html.includes(glyph), glyph);
  assert.ok(!main.includes('🔔') && !main.includes('🔕') && !main.includes('◪') && !main.includes('◩'));
});

test('icon buttons keep an accessible name; the sound button keeps aria-pressed', () => {
  assert.match(html, /<button id="sound"[^>]*aria-label="Sound cue when an agent needs Clearance"[^>]*aria-pressed="false"/);
  assert.match(html, /<a data-nav="settings" href="#settings"[^>]*aria-label="Settings"/);   // the gear is the Settings entry of the primary navigation
  for (const dir of ['left', 'right']) assert.match(html, new RegExp(`data-cam="${dir}"[^>]*aria-label="Turn ${dir}"`));
});
