// Agent personas (ARG-082, M-036): the persona map, the drawn portraits, the short Agents card and its detail pop-up.
// The card and pop-up run the real agents-page-ui.js against a small DOM stub (no dependencies).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PERSONAS, personaOf, personaName, personaLine, nameWithRole, labelName, roleOf, portraitShapes } from '../ops-room/personas.js';
import { agentRows } from '../ops-room/mission-pages-state.js';
import { filterSuggestions } from '../ops-room/tactical-compose.js';

// ---- the persona map ----------------------------------------------------------------------------------------------------

const EXPECTED = {
  handler: ['King', 'Sovereign', 'Handler'], forger: ['Loid', 'Cipher', 'Forger'], chameleon: ['Nightshade', 'Mirage', 'Chameleon'],
  'case-officer': ['James B', 'Regent', 'Case Officer'], sweeper: ['Ethan', 'Ghost', 'Sweeper'], counterintel: ['Kaori', 'Origami', 'Counterintel'],
  cartographer: ['Victor K', 'Atlas', 'Cartographer'], projectionist: ['Vance J', 'Prism', 'Projectionist'], tracker: ['Adrian Locke', 'Sentinel', 'Tracker'],
};

test('every role has its persona, keyed by the unchanged role id', () => {
  assert.deepEqual(Object.keys(PERSONAS).sort(), Object.keys(EXPECTED).sort());
  for (const [key, [name, codename, role]] of Object.entries(EXPECTED)) {
    assert.deepEqual(personaOf(key), { key, name, codename, role, female: key === 'chameleon' || key === 'counterintel' }, key);
    assert.equal(personaName(key), name);
    assert.equal(personaLine(key), `${codename} · ${role}`);
    assert.equal(nameWithRole(key), `${name} (${role})`);
  }
  assert.equal(personaLine('counterintel'), 'Origami · Counterintel');
  assert.ok(Object.isFrozen(PERSONAS) && Object.isFrozen(PERSONAS.forger));
});

test('an agent with no persona keeps its current label', () => {
  assert.equal(personaOf('linguist'), null);
  assert.equal(personaOf('__proto__'), null);
  assert.equal(personaOf(undefined), null);
  assert.equal(personaName('linguist', 'Linguist'), 'Linguist');
  assert.equal(personaName('architect'), 'Architect');
  assert.equal(personaLine('linguist'), 'Linguist');
  assert.equal(nameWithRole('linguist', 'Linguist'), 'Linguist');
  assert.equal(roleOf('case-officer'), 'Case Officer');
  assert.equal(labelName('Forger'), 'Loid');
  assert.equal(labelName('Case Officer'), 'James B');
  assert.equal(labelName('You'), 'You');
  assert.equal(labelName('Linguist'), 'Linguist');
});

test('the @mention list finds an agent by its persona name and still inserts the role key', () => {
  const agents = [{ key: 'handler', name: 'Handler', title: 'Handler' }, { key: 'counterintel', name: 'Counterintel', title: 'Counterintel' }];
  assert.deepEqual(filterSuggestions(agents, 'kao').map((a) => a.key), ['counterintel']);
});

// ---- the portraits --------------------------------------------------------------------------------------------------------

test('each persona has its own drawn portrait: shapes only, no images, no outside references', () => {
  const seen = new Set();
  const TAGS = new Set(['rect', 'circle', 'ellipse', 'path']);
  for (const key of [...Object.keys(PERSONAS), 'linguist']) {
    const shapes = portraitShapes(key);
    assert.ok(shapes.length >= (key === 'linguist' ? 5 : 12), key);
    for (const [tag, attrs] of shapes) {
      assert.ok(TAGS.has(tag), `${key}: ${tag}`);
      for (const [k, v] of Object.entries(attrs)) {
        assert.doesNotMatch(k, /href|^on|style/i, `${key}: ${k}`);
        assert.doesNotMatch(String(v), /url\(|javascript:|<|http/i, `${key}: ${k}`);
      }
    }
    seen.add(JSON.stringify(shapes));
  }
  assert.equal(seen.size, Object.keys(PERSONAS).length + 1, 'no two portraits are the same');
  const longHair = (k) => portraitShapes(k).some(([tag, a]) => tag === 'path' && /M21 28C20 17/.test(a.d ?? ''));
  assert.ok(longHair('chameleon') && !longHair('forger'));
});

test('the portrait is decorative SVG built with createElementNS', () => {
  const made = [];
  const node = (tag) => ({ tag, attrs: {}, kids: [], setAttribute(k, v) { this.attrs[k] = v; }, append(n) { this.kids.push(n); } });
  const doc = { createElementNS: (ns, tag) => { made.push(ns); return node(tag); } };
  return import('../ops-room/personas.js').then(({ portrait }) => {
    const svg = portrait('tracker', { size: 40, doc });
    assert.equal(svg.tag, 'svg');
    assert.deepEqual([svg.attrs['aria-hidden'], svg.attrs.focusable, svg.attrs.width, svg.attrs.viewBox], ['true', 'false', '40', '0 0 64 64']);
    assert.equal(svg.kids.length, portraitShapes('tracker').length);
    assert.ok(made.every((ns) => ns === 'http://www.w3.org/2000/svg'));
  });
});

// ---- the missions an agent is in ------------------------------------------------------------------------------------------

const mission = (id, status, extra = {}) => ({ id, title: `Title ${id}`, status, ...extra });
const FEED = {
  state: 'ok', projects: [{ id: 'alpha' }],
  missions: { alpha: [mission('M-001', 'ACTIVE', { owner: 'Case Officer' }), mission('M-002', 'COMPLETED', { owner: 'Forger' }), mission('M-003', 'PLANNED', { owner: 'Counterintel' })] },
  details: [{
    project: 'alpha', id: 'M-001', title: 'Title M-001', status: 'ACTIVE',
    tasks: [{ id: 'T-1', title: 'Done one', status: 'DONE', owner: 'Forger' }, { id: 'T-2', title: 'Build the card', status: 'IN_PROGRESS', owner: 'Forger' }, { id: 'T-3', title: 'Review it', status: 'READY', owner: 'Counterintel' }],
    sections: { 'Checkpoint log': ['- one', '- two', '- three', '- four'], 'Last checkpoint': ['- four'] },
  }],
};

test('agent rows: persona name, "Codename · Role" and the missions it is in with task and newest checkpoints', () => {
  const rows = agentRows({ feed: FEED, team: ['handler', 'forger', 'linguist'] });
  const by = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.equal(by.forger.name, 'Forger', 'the role word stays for code that needs it');
  assert.deepEqual([by.forger.shownName, by.forger.line], ['Loid', 'Cipher · Forger']);
  assert.deepEqual([by.linguist.shownName, by.linguist.line], ['Linguist', '']);
  const [m] = by.forger.inMissions;
  assert.equal(by.forger.inMissions.length, 1, 'the completed M-002 does not count');
  assert.deepEqual([m.id, m.owner, m.read, m.task.id, m.task.title, m.task.mine], ['M-001', false, true, 'T-2', 'Build the card', true]);
  assert.deepEqual(m.log, ['four', 'three', 'two'], 'the three newest log lines, newest first');
  const ci = by.counterintel.inMissions;
  assert.deepEqual(ci.map((x) => [x.id, x.owner, x.read]), [['M-003', true, false], ['M-001', false, true]]);
  assert.deepEqual([ci[1].task.id, ci[1].task.word], ['T-3', 'READY'], 'its next task when none is under way');
  const co = by['case-officer'].inMissions[0];
  assert.deepEqual([co.task.id, co.task.mine, co.task.owner], ['T-2', false, 'Forger'], "the mission's task under way when it owns none");
});

// ---- the card and the detail pop-up (DOM stub) ----------------------------------------------------------------------------

const doc = { activeElement: null, listeners: {} };
class N {
  constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.parent = null; this.attrs = {}; this.dataset = {}; this.listeners = {}; this._text = ''; this.className = ''; this.hidden = false; this.open = false; this.id = ''; }
  set textContent(v) { this.children = []; this._text = String(v); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set innerHTML(_v) { throw new Error('innerHTML is not allowed'); }
  append(...kids) { for (const k of kids) { const n = typeof k === 'string' ? Object.assign(new N('#text'), { _text: k }) : k; n.parent = this; this.children.push(n); } }
  replaceChildren(...kids) { this.children = []; this._text = ''; this.append(...kids); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }
  fire(t, ev = {}) { const e = { target: this, preventDefault() {}, stopPropagation() {}, ...ev }; for (const f of this.listeners[t] ?? []) f(e); return e; }
  click() { this.fire('click'); }
  contains(n) { for (; n; n = n.parent) if (n === this) return true; return false; }
  focus() { doc.activeElement = this; }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel) { return sel === '[data-key]' ? this.all().filter((n) => n.dataset.key != null) : []; }
  get classList() { return { add: (c) => { this.className += ` ${c}`; } }; }
}
const body = new N('body');
Object.assign(doc, {
  body, createElement: (t) => new N(t), createElementNS: (_ns, t) => new N(t),
  addEventListener(t, f) { (this.listeners[t] ??= []).push(f); },
});
globalThis.document = doc;
const { mountAgentsPage } = await import('../ops-room/agents-page-ui.js');

const find = (root, pred) => root.all().find(pred);
const byKey = (root, key) => find(root, (n) => n.dataset.key === key);

test('the card is short: portrait, name, "Codename · Role", status and "In N missions" only', () => {
  const nodes = { 'ag-list': new N('ul'), 'ag-state': new N('p') };
  const page = mountAgentsPage((id) => nodes[id]);
  page.render({ wireLive: true, feed: FEED, team: ['handler', 'forger', 'linguist'] });
  const cards = nodes['ag-list'].children;
  const forger = cards.find((c) => c.attrs['aria-label']?.startsWith('Loid'));
  assert.ok(forger, 'the Forger card shows its persona');
  assert.equal(forger.attrs['aria-label'], 'Loid, Cipher · Forger, Not on the Wire');
  assert.equal(forger.children[0].tagName, 'SVG');
  assert.equal(find(forger, (n) => n.className === 'ag-name').textContent, 'Loid');
  assert.equal(find(forger, (n) => n.className === 'ag-line').textContent, 'Cipher · Forger');
  const sum = byKey(forger, 'ag:forger:sum');
  assert.equal(sum.textContent, 'In 1 mission');
  assert.equal(sum.tagName, 'BUTTON');
  assert.equal(sum.attrs['aria-haspopup'], 'dialog');
  for (const gone of ['ag-part', 'ag-log', 'ag-report']) assert.ok(!find(forger, (n) => n.className.includes(gone)), `${gone} is not on the card`);
  const linguist = cards.find((c) => c.attrs['aria-label']?.startsWith('Linguist'));
  assert.equal(byKey(linguist, 'ag:linguist:sum').textContent, 'In no missions');
  assert.ok(!find(linguist, (n) => n.className === 'ag-line'), 'no persona: no codename line');
});

test('the mission summary opens the detail pop-up; Esc closes it and focus goes back', () => {
  const nodes = { 'ag-list': new N('ul'), 'ag-state': new N('p') };
  const page = mountAgentsPage((id) => nodes[id]);
  const input = { wireLive: true, feed: FEED, team: ['handler', 'forger'] };
  page.render(input);
  byKey(nodes['ag-list'], 'ag:forger:sum').click();
  assert.equal(page.openAgent(), 'forger');
  const overlay = body.children.at(-1);
  assert.equal(overlay.hidden, false);
  const box = overlay.children[0];
  assert.deepEqual([box.attrs.role, box.attrs['aria-modal'], box.attrs['aria-labelledby']], ['dialog', 'true', 'ag-detail-h']);
  assert.equal(doc.activeElement?.dataset.key, 'ag:close', 'focus moves into the pop-up');
  const text = box.textContent;
  for (const s of ['Loid', 'Cipher · Forger', 'Missions (1)', 'M-001', 'Title M-001', 'Current task: ', 'T-2 · Build the card', 'four', 'three', 'two', 'Live on the Wire', 'Technical activity']) assert.ok(text.includes(s), s);
  assert.ok(!find(box, (n) => n.tagName === 'LI' && n.textContent === 'one'), 'only the three newest log lines');

  page.render({ ...input, feed: { ...FEED, readAt: 2 } });   // a redraw keeps it open with fresh content
  assert.equal(page.openAgent(), 'forger');
  assert.equal(overlay.hidden, false);

  const esc = doc.listeners.keydown.map((f) => { const ev = { key: 'Escape', preventDefault() {}, stopPropagation() {} }; f(ev); return ev; });
  assert.ok(esc.length);
  assert.equal(page.openAgent(), null);
  assert.equal(overlay.hidden, true);
  assert.equal(doc.activeElement?.dataset.key, 'ag:forger:sum', 'focus returns to the summary that opened it');
});

test('a mission whose file was not read says so instead of guessing its task', () => {
  const nodes = { 'ag-list': new N('ul'), 'ag-state': new N('p') };
  const page = mountAgentsPage((id) => nodes[id]);
  page.render({ wireLive: true, feed: FEED, team: ['counterintel'] });
  byKey(nodes['ag-list'], 'ag:counterintel:sum').click();
  const box = body.children.at(-1).children[0];
  assert.ok(box.textContent.includes('Kaori'));
  assert.ok(box.textContent.includes('The mission file has not been read yet'));
  assert.ok(box.textContent.includes('Current task: T-3 · Review it (READY)'), 'its own next task in the mission that was read');
  byKey(box, 'ag:close').click();
  assert.equal(page.openAgent(), null);
});

test('the Agents page code stays text-only and the new styles use tokens', () => {
  const ui = readFileSync(new URL('../ops-room/agents-page-ui.js', import.meta.url), 'utf8');
  assert.doesNotMatch(ui, /innerHTML|outerHTML|insertAdjacentHTML|fetch\(/);
  const css = readFileSync(new URL('../ops-room/style.css', import.meta.url), 'utf8');
  const block = css.slice(css.indexOf('/* Agents page'), css.indexOf('/* Inbox page'));
  assert.ok(block.includes('.ag-dialog') && block.includes('.ag-portrait'));
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgb\(|font-size: (?:[0-9]|10|11)px/);
});
