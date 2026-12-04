import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shortId, handlerActivity, handlerLabels } from '../ops-room/a11y.js';
import { World } from '../ops-room/world.js';
import { Ops } from '../ops-room/state.js';

const read = (f) => readFileSync(new URL(`../ops-room/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const css = read('style.css');
const html = read('index.html');
const map = JSON.parse(read('map.json'));

// ───────────── item 9c: short ids ─────────────

test('shortId: first 8 of a uuid, demo ids tidied, junk safe', () => {
  assert.equal(shortId('3f2a9c1e-7b4d-4e0a-9d51-0c8e6b2a1f77'), '3f2a9c1e');
  assert.equal(shortId('demo:ab12:s1'), 'demo·s1');
  assert.equal(shortId('abc'), 'abc');
  assert.equal(shortId(null), '');
  assert.equal(shortId(12345678901), '12345678');
  assert.equal(shortId('x'.repeat(40), 4), 'xxxx');
});

// ───────────── item 12: Handler rows that share a project ─────────────

test('handlerActivity: latest Task description, else latest Wire line, shell noise removed, capped', () => {
  const log = [   // newest first
    { ent: 'h1', kind: 'shell', text: 'ran `cd "E:/WORKSPACE (WEB)/X" && npm test --silent`' },
    { ent: 'h2', kind: 'read', text: 'read other.js' },
    { ent: 'h1', kind: 'task', text: 'briefed Forger: Implement Task 4: console panel' },
    { ent: 'h1', kind: 'task', text: 'briefed Sweeper: older' },
    { ent: 'h1', kind: 'start', text: 'arrived (x)' },
  ];
  assert.equal(handlerActivity('h1', log), 'Implement Task 4: console panel');
  assert.equal(handlerActivity('h2', log), 'read other.js');
  assert.equal(handlerActivity('h1', [log[0], log[4]]), 'ran npm test --silent');
  assert.equal(handlerActivity('h1', [log[4]]), 'arrived (x)');            // better than nothing
  assert.equal(handlerActivity('h3', log), '');
  assert.equal(handlerActivity('h1', [{ ent: 'h1', kind: 'task', text: `briefed Forger: ${'long '.repeat(30)}` }], 40).length <= 40, true);
  assert.equal(handlerActivity('h1', [{ ent: 'h1', kind: 'task', text: 'briefed Forger' }]), 'briefed Forger');   // no description: the line itself
});

test('handlerLabels: only sessions that share a project get labels, and every label is distinct', () => {
  const mk = (id, project, handlerId) => ({ session: { id, project }, handler: { id: handlerId } });
  const teams = [mk('aaaaaaaa-1', 'ARGENT SAFEHOUSE', 'e1'), mk('bbbbbbbb-2', 'ARGENT SAFEHOUSE', 'e2'), mk('cccccccc-3', 'other', 'e3'), mk('dddddddd-4', 'ARGENT SAFEHOUSE', 'e4')];
  const log = [{ ent: 'e1', kind: 'task', text: 'briefed Forger: Console panel' }, { ent: 'e2', kind: 'read', text: 'read main.js' }];
  const m = handlerLabels(teams, log);
  assert.equal(m.size, 3);
  assert.ok(!m.has('cccccccc-3'));
  assert.deepEqual(m.get('aaaaaaaa-1'), { primary: 'Console panel', secondary: 'aaaaaaaa' });
  assert.deepEqual(m.get('bbbbbbbb-2'), { primary: 'read main.js', secondary: 'bbbbbbbb' });
  assert.deepEqual(m.get('dddddddd-4'), { primary: 'session dddddddd', secondary: 'dddddddd' });   // nothing known: the id carries it
  assert.equal(new Set([...m.values()].map((v) => `${v.primary}|${v.secondary}`)).size, 3);
  assert.equal(handlerLabels([mk('x', 'solo', 'e1')], log).size, 0);
  assert.equal(handlerLabels([], []).size, 0);
});

test('handlerLabels works on a real Ops roster (two sessions, one project)', () => {
  const ops = new Ops(new World(map));
  ops.apply({ at: 1, session: 'one-1111111', project: 'api', event: 'SessionStart' });
  ops.apply({ at: 2, session: 'two-2222222', project: 'api', event: 'SessionStart' });
  ops.apply({ at: 3, session: 'one-1111111', project: 'api', event: 'PreToolUse', tool: 'Agent', subagent: 'forger', desc: 'Fix the header' });
  const m = handlerLabels(ops.roster(), ops.log);
  assert.equal(m.get('one-1111111').primary, 'Fix the header');
  assert.notEqual(m.get('two-2222222').primary, m.get('one-1111111').primary);
  assert.equal(ops.roster().length, 2);   // which sessions appear is unchanged
});

// ───────────── item 9: text fit ─────────────

test('index.html: the composer placeholder is short and ends with an ellipsis', () => {
  const ph = /id="tac-input"[^>]*placeholder="([^"]+)"/.exec(html)[1];
  assert.ok(ph.endsWith('…'), ph);
  assert.ok(ph.length <= 40, ph);
});

test('style.css: the short Tactical label and the icon-only Reset view start at 1100px', () => {
  const block = /@media \(max-width: 1100px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  assert.match(block, /\.tac-btn \.full \{ display: none; \}/);
  assert.match(block, /\.tac-btn \.short \{ display: inline; \}/);
  assert.match(block, /\.tac-hud \.lbl/);
  assert.match(css, /\.bar \{[^}]*flex-wrap: wrap/);
});

// ───────────── item 10: type sizes ─────────────

test('style.css: nothing is below 12px except uppercase or tracked section labels', () => {
  const small = [...css.matchAll(/^([^{\n]*)\{([^}\n]*font-size:\s*(\d+)px[^}\n]*)\}?/gm)].filter((m) => Number(m[3]) < 12);
  const bySel = small.map((m) => m[1].trim());
  const allowed = ['.brand p', '.tac-detail h3', '.tac-log h2', '.tac-copy h2', '.panel h2, .wire h2', '.team-group h4'];
  for (const sel of bySel) assert.ok(allowed.includes(sel), `readable text at under 12px: ${sel}`);
  // the multi-line HUD rule (title is uppercase, tracked)
  assert.match(css, /\.tac-hud \{[^}]*font-size: 11px; letter-spacing: 0\.14em/);
  assert.doesNotMatch(css, /font-size: 10px/);
  assert.match(css, /\.team-tag \{ font-size: 12px/);
  assert.match(css, /\.chip \{[^}]*font-size: 12px/);
});

// ───────────── item 11: hygiene ─────────────

test('index.html: theme-color, skip link and a focusable main target', () => {
  assert.match(html, /<meta name="theme-color" content="#101317">/);
  assert.match(html, /<body>\s*<a class="skip" href="#main">Skip to Ops Room<\/a>/);
  assert.match(html, /<main class="layout" id="main" tabindex="-1" data-page="command">/);
  assert.match(css, /\.skip:focus \{ top: 8px; \}/);
});

test('style.css: touch-action on controls and overscroll containment on scroll panels', () => {
  assert.match(css, /button, select, input[^{]*\{ touch-action: manipulation; \}/);
  const m = /([^{}\n]+)\{ overscroll-behavior: contain; \}/.exec(css)?.[1] ?? '';
  for (const sel of ['.acc-panel', '.roster', '.kb-cols', '.tac-log ol', '.tac-detail', '.team-pop']) assert.ok(m.includes(sel), sel);
});

test('prefers-reduced-motion block still stops the CSS animations', () => {
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.badge\.alert, \.ticker li\.fresh \{ animation: none; \}/);
});
