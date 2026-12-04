import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../ops-room/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const css = read('style.css');
const html = read('index.html');
const rootBlock = /:root \{([\s\S]*?)\n\}/.exec(css)[1];
const outsideRoot = css.replace(/:root \{[\s\S]*?\n\}/, '');

const tokens = Object.fromEntries([...rootBlock.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const mix = (fg, a, bgHex) => {   // fg "r, g, b" over a hex background at alpha a
  const f = fg.split(',').map(Number), b = [1, 3, 5].map((i) => parseInt(bgHex.slice(i, i + 2), 16));
  return `#${f.map((v, i) => Math.round(v * a + b[i] * (1 - a)).toString(16).padStart(2, '0')).join('')}`;
};

// ───────────── item 7: tokens ─────────────

test('style.css: no raw colours outside :root (only tokens)', () => {
  const raw = [...outsideRoot.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d[^)]*\)/g)].map((m) => m[0]);
  assert.deepEqual(raw, []);
});

test('holo tokens exist and the text ones keep 4.5:1 on the glass and Kanban fills', () => {
  for (const t of ['holo', 'holo-soft', 'holo-line', 'holo-text', 'holo-text-hi', 'holo-ok', 'holo-alert', 'holo-violet', 'kb-col', 'kb-card', 'kb-line']) assert.ok(tokens[t], t);
  const grounds = {
    stage: tokens.stage, kbCol: tokens['kb-col'], kbCard: tokens['kb-card'],
    glassOnStage: mix(tokens['holo-glass'], 0.58, tokens.stage), hudOnStage: mix(tokens['holo-glass'], 0.85, tokens.stage),
  };
  for (const t of ['holo', 'holo-soft', 'holo-text', 'holo-text-hi', 'holo-ok', 'holo-alert', 'holo-violet']) {
    for (const [g, bg] of Object.entries(grounds)) assert.ok(ratio(tokens[t], bg) >= 4.5, `${t} on ${g}: ${ratio(tokens[t], bg).toFixed(2)}`);
  }
});

// layout: the side panel runs the full height; since ARG-075 the Wire is its Activity tab and the counts sit on the map
test('layout: side panel spans the stage and Terminal rows; the Wire is the Activity tab; the counts are on the map', () => {
  const html = read('index.html');
  const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
  const side = main.slice(main.indexOf('id="side"'), main.indexOf('</aside>', main.indexOf('id="side"')));
  assert.ok(side.includes('id="pane-activity"') && side.indexOf('id="wire"') > side.indexOf('id="pane-activity"'), 'the Wire is inside the Activity tab');
  assert.ok(!main.includes('id="dock"'), 'no report panel under the office');
  const stage = main.slice(main.indexOf('class="stage"'), main.indexOf('id="stage-toggles"'));
  assert.ok(stage.includes('id="counts"') && stage.includes('id="dock-notice"'), 'counts and the report notice float on the map');
  assert.match(css, /\.layout \{[^}]*grid-template-rows: minmax\(0, 1fr\) auto;/);
  assert.match(css, /\.layout > \.panel \{ grid-column: 2; grid-row: 1 \/ span 2; \}/);
  assert.match(css, /\.console \{\s*grid-column: 1; grid-row: 2;/);
  assert.match(css, /body \{[^}]*grid-template-rows: auto minmax\(0, 1fr\);/);
  assert.match(css, /\.layout > \.panel \{ grid-column: auto; grid-row: auto; \}/);
  assert.match(css, /\.stage-report \{ position: absolute; left: 10px; right: 70px; bottom: 10px;/, 'bottom-left, clear of the Terminal toggle');
});
