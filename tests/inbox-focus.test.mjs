// An Inbox / Action required button must never put the keyboard in a Handler terminal: it may be at a permission dialog, and
// a key there would answer it. console-panel.js runs here for real, on a small fake DOM with a fake xterm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const frames = [];
let doc;
const termFocus = [];      // every term.focus() call
const terms = [];

class FakeEl {
  constructor(name = '') {
    this.name = name; this.hidden = false; this.textContent = ''; this.className = ''; this.value = ''; this.title = '';
    this.dataset = {}; this.attrs = {}; this.children = []; this.handlers = {}; this.found = new Map();
    this.style = { setProperty() {} };
    this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  }
  get ownerDocument() { return doc; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  append(...n) { this.children.push(...n); }
  appendChild(n) { this.children.push(n); return n; }
  prepend(...n) { this.children.unshift(...n); }
  after() {}
  before() {}
  insertBefore(n) { this.children.push(n); return n; }
  replaceChildren(...n) { this.children = n; }
  remove() {}
  querySelector(sel) { if (!this.found.has(sel)) this.found.set(sel, new FakeEl(sel)); return this.found.get(sel); }
  querySelectorAll() { return []; }
  addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
  removeEventListener() {}
  fire(type, ev = {}) { for (const fn of this.handlers[type] ?? []) fn({ target: this, preventDefault() {}, stopPropagation() {}, ...ev }); }
  contains() { return false; }
  closest() { return null; }
  getClientRects() { return []; }
  focus() { doc.activeElement = this; }
  setPointerCapture() {}
}

const byId = new Map();
const $ = (id) => { if (!byId.has(id)) byId.set(id, new FakeEl(id)); return byId.get(id); };
const body = new FakeEl('body');
doc = {
  activeElement: body, body, head: new FakeEl('head'), documentElement: new FakeEl('html'), hidden: false,
  defaultView: { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {}, innerWidth: 1400 },
  getElementById: $, createElement: (t) => new FakeEl(t), createTextNode: (t) => ({ textContent: t }),
  addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
};
globalThis.document = doc;
globalThis.window = globalThis;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.addEventListener = () => {};
globalThis.innerHeight = 900;
globalThis.ResizeObserver = class { observe() {} };
globalThis.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length; };
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#000000' });
globalThis.CSS = { escape: (s) => s };
globalThis.EventSource = class { addEventListener() {} close() {} };
globalThis.FitAddon = { FitAddon: class { fit() {} } };
globalThis.Terminal = class {
  constructor() { this.textarea = new FakeEl('xterm-textarea'); this.cols = 80; this.rows = 24; terms.push(this); }
  loadAddon() {} open() {} reset() {} write() {} dispose() {} onData() {}
  attachCustomKeyEventHandler(fn) { this.keys = fn; }
  focus() { termFocus.push(this); doc.activeElement = this.textarea; }
};

const realInterval = globalThis.setInterval;
globalThis.setInterval = (...a) => { const t = realInterval(...a); t.unref(); return t; };   // the panel's polling must not keep node running
const { initConsolePanel } =await import('../ops-room/console-panel.js');

const A = 'handler-aaaa', B = 'handler-bbbb';
const tabs = [
  { id: A, kind: 'handler', project: 'C:/work/alpha', status: 'running' },
  { id: B, kind: 'handler', project: 'C:/work/beta', status: 'running' },
];
let releaseStart = null;
const removed = [];
const api = {
  tabs: async () => ({ enabled: true, tabs: tabs.map((t) => ({ ...t })), projects: [{ tab: A, project: 'C:/work/alpha', session: 'sA', waiting: false }, { tab: B, project: 'C:/work/beta', session: 'sB', waiting: true }] }),
  ticket: async () => 'tk', resize: async () => {}, input: async () => {}, action: async () => ({}),
  projectStart: () => new Promise((ok) => { releaseStart = ok; }), projectStop: async () => {},
  projectRemove: async (id) => { removed.push(id); },
};
let sideTab = 'roster';     // ARG-083: Briefing is a pop-up now; Roster stands in for "some other side tab"
const sideButtons = { chat: $('side-tab-chat'), roster: $('side-tab-roster'), activity: $('side-tab-activity') };
const sideSubs = [];
const side = {
  current: () => sideTab,
  select(t, { focus = false } = {}) { const changed = t !== sideTab; sideTab = t; if (focus) sideButtons[t].focus(); if (changed) for (const cb of sideSubs) cb(t); },
  onChange: (cb) => { sideSubs.push(cb); return () => {}; },
};

const panel = initConsolePanel({ api, root: new FakeEl('console'), side });
const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise((ok) => setImmediate(ok)); for (const f of frames.splice(0)) f(0); } };
await panel.refresh();
await settle();
const inTerminal = () => doc.activeElement.name === 'xterm-textarea';

test('the harness sees a deliberate jump put the keyboard in the terminal', async () => {
  const before = termFocus.length;
  await panel.focusHandler(A);
  await settle();
  assert.ok(termFocus.length > before && inTerminal());
});

test('showProject: the project is shown in the Chat tab and the keyboard lands on the Chat tab button, never a terminal', async () => {
  for (const tab of [B, B, A]) {      // another project, then the already selected one, then back
    side.select('roster');
    const button = new FakeEl('inbox-button'); button.focus();
    const before = termFocus.length;
    panel.showProject(tab);
    assert.equal(doc.activeElement, sideButtons.chat, 'focus moves at once, to a non-terminal element');
    await settle();
    assert.equal(panel.selected(), tab);
    assert.equal(side.current(), 'chat');
    assert.equal(termFocus.length, before, 'no terminal was focused, also not later');
    assert.equal(doc.activeElement, sideButtons.chat);
  }
});

test('a terminal focus still on its way is cancelled (a sync waiting for its frame)', async () => {
  const before = termFocus.length;
  const pending = panel.focusHandler(A);      // asked before the Inbox button; its focus runs a frame later
  panel.showProject(A);
  await pending;
  await settle();
  assert.equal(termFocus.length, before);
  assert.equal(doc.activeElement, sideButtons.chat);
});

test('a terminal focus still on its way is cancelled (a Handler start that answers late)', async () => {
  tabs[0].status = 'exited';
  await panel.refresh();
  await panel.focusHandler(A);
  await settle();
  $('chat-start').fire('click');              // the start waits for the Wire
  await settle();
  assert.ok(releaseStart, 'the start is pending');
  panel.cancelTerminalFocus();                // an Inbox button was used meanwhile
  sideButtons.chat.focus();
  const before = termFocus.length;
  tabs[0].status = 'running';
  releaseStart();
  await settle();
  assert.equal(termFocus.length, before);
  assert.equal(doc.activeElement, sideButtons.chat);
});

test('selecting for the Tactical room (no start, no focus) does not focus the terminal', async () => {
  const before = termFocus.length;
  await panel.select(B, { start: false, focus: false });
  await settle();
  assert.equal(termFocus.length, before);
});

test('a held Enter or Space that began outside the terminal never reaches it', async () => {
  await panel.focusHandler(B);
  await settle();
  const term = termFocus.at(-1);
  const key = (type, k, repeat = false) => { let prevented = false; const pass = term.keys({ type, key: k, repeat, preventDefault: () => { prevented = true; } }); return { pass, prevented }; };
  for (const k of ['Enter', ' ']) {
    assert.deepEqual(key('keydown', k, true), { pass: false, prevented: true }, `carried ${JSON.stringify(k)}`);
    assert.deepEqual(key('keypress', k, true), { pass: false, prevented: true });
    key('keyup', k);
    assert.equal(key('keydown', k).pass, true, 'a new press inside the terminal works');
    assert.equal(key('keydown', k, true).pass, true, 'and so does holding it');
    key('keyup', k);
    assert.deepEqual(key('keypress', k), { pass: false, prevented: true }, `the first keypress of a carried ${JSON.stringify(k)} has no keydown here`);
    key('keydown', k);
    assert.equal(key('keypress', k).pass, true, 'a keypress that follows its keydown in the terminal works');
    key('keyup', k);
  }
  key('keydown', 'Enter');
  term.textarea.fire('blur');                 // focus left mid-press: the next repeat is a carried one again
  assert.equal(key('keydown', 'Enter', true).pass, false);
  assert.equal(key('keydown', 'a', true).pass, true, 'other keys repeat as before');
});

test('Remove project: the menu asks first, says what goes and what stays, and removes only on a yes', async () => {
  const asked = [];
  let answer = false;
  globalThis.confirm = (q) => { asked.push(q); return answer; };
  const pick = async () => {
    $('chat-menu-btn').fire('click');                       // opens the Handler menu for the selected project
    const menu = $('pane-chat').children.find((c) => c.attrs.role === 'menu');
    const item = menu.children.find((b) => b.dataset.act === 'remove');
    menu.fire('click', { target: { closest: () => item } });
    await settle();
  };
  await panel.select(B, { start: false, focus: false });
  await settle();
  await pick();
  assert.equal(asked.length, 1, 'it asks');
  assert.match(asked[0], /^Remove beta from the Ops Room\?[\s\S]*Its Handler will be stopped[\s\S]*Files in the project folder are not touched\./);
  assert.deepEqual(removed, [], 'a No removes nothing');
  answer = true;
  await pick();
  assert.equal(asked.length, 2);
  assert.deepEqual(removed, [B], 'a Yes removes that project, once');
  delete globalThis.confirm;
});

test('main.js: no Inbox, Action required or Agents button focuses a terminal', () => {
  const main = readFileSync(new URL('../ops-room/main.js', import.meta.url), 'utf8');
  const open = main.match(/function openAction\(a\) \{[\s\S]*?\r?\n\}/)[0];
  assert.ok(!/focusHandler|showTab|\.term\b/.test(open));
  assert.match(open, /consolePanel\.cancelTerminalFocus\(\);/, 'every action first drops a terminal focus still on its way');
  assert.match(open, /consolePanel\.showProject\(hosted\)/);
});
