// Behaviour tests for the Work drawer: the real work-ui.js running against a small DOM stub and a fake client (no dependencies).
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ---- minimal DOM stub: just what work-ui.js and dialog.js touch ---------------------------------------------------------
const doc = { activeElement: null, hidden: false, listeners: {} };
class N {
  constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.parent = null; this.attrs = {}; this.dataset = {}; this.listeners = {}; this._text = ''; this.className = ''; this.hidden = false; this.tabIndex = 0; this.id = ''; this.value = ''; }
  set textContent(v) { this.children = []; this._text = String(v); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  append(...kids) { for (const k of kids) { const n = typeof k === 'string' ? text(k) : k; n.parent = this; this.children.push(n); } }
  replaceChildren(...kids) { this.children = []; this._text = ''; this.append(...kids); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
  addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }
  click() { for (const f of this.listeners.click ?? []) f({}); }
  contains(n) { for (; n; n = n.parent) if (n === this) return true; return false; }
  get isConnected() { let n = this; while (n.parent) n = n.parent; return n === bodyNode.parent; }
  focus() { doc.activeElement = this; }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel) {
    if (sel === '[data-key]') return this.all().filter((n) => n.dataset.key !== undefined);
    if (sel.startsWith('#')) return this.all().filter((n) => n.id === sel.slice(1));
    return [];
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}
const text = (s) => { const n = new N('#text'); n._text = s; return n; };
const bodyNode = new N('body'); bodyNode.parent = new N('html');
const win = { listeners: {}, confirmAnswer: true, addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }, confirm() { return this.confirmAnswer; } };
Object.assign(doc, {
  createElement: (t) => new N(t), createTextNode: text, body: bodyNode, querySelector: () => null,
  addEventListener(t, f) { (this.listeners[t] ??= []).push(f); },
});
globalThis.document = doc; globalThis.window = win;
const { mountWork } = await import('../ops-room/work-ui.js');

// ---- helpers ---------------------------------------------------------------------------------------------------------------
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
const defer = () => { let res; const p = new Promise((r) => { res = r; }); return { p, res }; };
const ok = (data) => ({ ok: true, status: 200, data });
const byKey = (root, key) => root.querySelectorAll('[data-key]').find((n) => n.dataset.key === key);
const TASKS = [{ id: 'A-1', title: 'Alpha job', status: 'ACTIVE', updatedAt: '2026-11-19T00:00:00Z' }, { id: 'B-2', title: 'Bravo job', status: 'ACTIVE', updatedAt: '2026-11-18T00:00:00Z' }];
const detailOf = (id, title) => ok({ task: { id, title, status: 'ACTIVE' }, branches: [{ taskId: id, branch: `feat/${id}` }], latestHandoff: null, handoffs: [] });

function setup(over = {}) {
  win.listeners = {}; win.confirmAnswer = true; doc.activeElement = null;
  const calls = { projects: 0, verify: [], adopt: [] };
  const pend = {};
  const client = {
    projects: async () => { calls.projects++; return ok({ projects: [{ id: 'p', name: 'P' }] }); },
    project: async () => ok({ project: { id: 'p' }, tasks: TASKS, branches: [], unregistered: [], audit: { findings: [] }, ...(over.view ?? {}) }),
    task: (pid, id) => { const d = defer(); (pend[id] ??= []).push(d); return d.p; },
    verify: async (pid, id) => { calls.verify.push(id); return over.verify ? over.verify() : ok({ outcome: 'unmerged', changed: false }); },
    adopt: async (pid, b) => { calls.adopt.push(b); return ok({ task: { id: 'N-1' } }); },
  };
  const btn = new N('button'); btn.id = 'work';
  const opener = btn;
  const api = mountWork((id) => (id === 'work' ? btn : null), { client, poll: { setTimer: () => 1, clearTimer() {} } });
  const root = bodyNode.children.filter((n) => n.id === 'work-panel').pop();
  const live = bodyNode.children[bodyNode.children.length - 1];
  const listCol = root.children[2].children[0], detailCol = root.children[2].children[1];
  return { api, root, live, listCol, detailCol, client, calls, pend, opener, btn };
}

test('stale detail answer: click A then B, A answers last, the pane still shows B and Verify acts on B', async () => {
  const s = setup();
  s.api.setOpen(true); await flush();
  byKey(s.root, 'task:A-1').click();
  byKey(s.root, 'task:B-2').click();
  s.pend['B-2'][0].res(detailOf('B-2', 'Bravo job')); await flush();
  s.pend['A-1'][0].res(detailOf('A-1', 'Alpha job')); await flush();      // the older answer arrives last
  assert.match(s.root.querySelector('#work-detail-h').textContent, /B-2/);
  assert.doesNotMatch(s.detailCol.textContent, /Alpha job/);
  byKey(s.root, 'verify:B-2').click(); await flush();
  assert.deepEqual(s.calls.verify, ['B-2']);
});

test('Verify refused (409) and token expired (401): plain message, busy state cleared, focus kept', async () => {
  for (const [kind, message] of [['refused', 'MERGED is set by verify'], ['forbidden', 'The Wire restarted or this page lost its token. Reload the page.']]) {
    const s = setup({ verify: () => ({ ok: false, status: kind === 'refused' ? 409 : 401, kind, message }) });
    s.api.setOpen(true); await flush();
    byKey(s.root, 'task:A-1').click();
    s.pend['A-1'][0].res(detailOf('A-1', 'Alpha job')); await flush();
    const b = byKey(s.root, 'verify:A-1'); b.focus(); b.click(); await flush();
    assert.equal(s.live.textContent, message);
    const again = byKey(s.root, 'verify:A-1');
    if (again) {                                                          // 409: the pane is still there
      assert.equal(again.textContent, 'Verify with Git'); assert.equal(again.getAttribute('aria-busy'), null);
      assert.equal(doc.activeElement.dataset.key, 'verify:A-1');
      assert.match(s.detailCol.textContent, new RegExp(message));
    }
    s.pend['A-1'].slice(1).forEach((d) => d.res(detailOf('A-1', 'Alpha job'))); await flush();
  }
});

test('busy state shows while Verify runs, then clears', async () => {
  const gate = defer();
  const s = setup(); s.client.verify = async () => { await gate.p; return ok({ outcome: 'merged', changed: true, task: { status: 'MERGED' } }); };
  s.api.setOpen(true); await flush();
  byKey(s.root, 'task:A-1').click(); s.pend['A-1'][0].res(detailOf('A-1', 'Alpha job')); await flush();
  byKey(s.root, 'verify:A-1').click(); await flush();
  const busy = byKey(s.root, 'verify:A-1');
  assert.equal(busy.textContent, 'Verifying…'); assert.equal(busy.getAttribute('aria-busy'), 'true'); assert.equal(busy.getAttribute('aria-disabled'), 'true');
  gate.res(); await flush();
  assert.equal(byKey(s.root, 'verify:A-1')?.getAttribute('aria-busy') ?? null, null);
});

test('closing the drawer during Verify skips the reload', async () => {
  const gate = defer();
  const s = setup(); s.client.verify = async () => { await gate.p; return ok({ outcome: 'unmerged', changed: false }); };
  s.api.setOpen(true); await flush();
  byKey(s.root, 'task:A-1').click(); s.pend['A-1'][0].res(detailOf('A-1', 'Alpha job')); await flush();
  byKey(s.root, 'verify:A-1').click(); await flush();
  const before = s.calls.projects;
  s.api.setOpen(false); gate.res(); await flush();
  assert.equal(s.calls.projects, before);
});

test('an unsafe-name finding shows plain advice with no Copy button; a normal one keeps the copy-able command', async () => {
  const findings = [
    { rule: 'A8', severity: 'info', branch: 'a;b', message: 'odd name', suggest: 'Rename the branch first', unsafeName: true },
    { rule: 'A1', severity: 'warn', branch: 'feat/x', message: 'no task', suggest: 'node bin/work.mjs branch adopt feat/x' },
  ];
  const s = setup({ view: { audit: { findings } } });
  s.api.setOpen(true); await flush();
  const copies = s.listCol.all().filter((n) => n.tagName === 'BUTTON' && n.textContent === 'Copy');
  assert.equal(copies.length, 1);
  assert.match(copies[0].getAttribute('aria-label'), /a1/i);
  const hint = s.listCol.all().find((n) => n.className === 'work-hint' && n.textContent === 'Rename the branch first');
  assert.ok(hint);
  assert.equal(s.listCol.all().filter((n) => n.tagName === 'CODE' && n.textContent === 'Rename the branch first').length, 0);
});

test('Esc closes the open drawer, stops the event, and returns focus to the opener', async () => {
  const s = setup();
  s.btn.focus(); s.api.setOpen(true); await flush();
  assert.equal(s.root.hidden, false); assert.equal(s.root.getAttribute('aria-modal'), 'true');
  let stopped = false, prevented = false;
  for (const f of win.listeners.keydown) f({ key: 'Escape', isComposing: false, preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
  assert.equal(s.api.isOpen(), false); assert.equal(s.root.hidden, true);
  assert.ok(stopped && prevented);
  assert.equal(doc.activeElement, s.opener);
  stopped = false;
  for (const f of win.listeners.keydown) f({ key: 'Escape', preventDefault() {}, stopPropagation() { stopped = true; } });
  assert.equal(stopped, false);                                          // closed: Esc is left for the room
});

// ---- Register button for running projects that are not in the registry --------------------------------------------------------
function setupReg(live, { regResult, registered = [{ id: 'p', name: 'P', repoPath: 'C:\\dev\\P' }], gate, noteTimer } = {}) {
  const s = setup();
  s.calls.register = [];
  let reg = registered;
  s.client.projects = async () => { s.calls.projects++; return ok({ projects: reg }); };
  s.client.register = async (name, path) => {
    s.calls.register.push([name, path]);
    if (gate) await gate;
    const r =regResult ?? ok({ project: { id: 'new' } });
    if (r.ok) reg = [...reg, { id: 'new', name, repoPath: path }];
    return r;
  };
  const btn = new N('button'); btn.id = 'work';
  const api = mountWork((id) => (id === 'work' ? btn : null), { client: s.client, live: () => live, noteTimer, poll: { setTimer: () => 1, clearTimer() {} } });
  const root = bodyNode.children.filter((n) => n.id === 'work-panel').pop();
  return { ...s, api, root, liveEl: bodyNode.children[bodyNode.children.length - 1] };
}
const regKeys = (root) => root.querySelectorAll('[data-key]').filter((n) => n.dataset.key.startsWith('register:'));

test('Register: section lists only unregistered live projects; no button for a folder already registered (case and separators ignored)', async () => {
  const s = setupReg([{ id: 'h1', folder: 'c:/DEV/p/' }, { id: 'h2', folder: 'C:\\dev\\Other' }]);
  s.api.setOpen(true); await flush();
  assert.match(s.root.textContent, /Running projects not registered \(1\)/);
  assert.ok(byKey(s.root, 'register:C:\\dev\\Other'));
  assert.equal(regKeys(s.root).length, 1);
});

test('Register: confirmation first (declined = no call); accepted = one call, registry reloaded, result announced', async () => {
  const s = setupReg([{ id: 'h2', folder: 'C:\\dev\\Other' }]);
  s.api.setOpen(true); await flush();
  const before = s.calls.projects;
  win.confirmAnswer = false;
  byKey(s.root, 'register:C:\\dev\\Other').click(); await flush();
  assert.deepEqual(s.calls.register, []);
  win.confirmAnswer = true;
  const orig = win.confirm; let asked = '';
  win.confirm = (t) => { asked = t; return true; };
  byKey(s.root, 'register:C:\\dev\\Other').click(); await flush();
  win.confirm = orig;
  assert.match(asked, /Other/); assert.match(asked, /to the work registry/); assert.doesNotMatch(asked, /~\/\.argent/);   // the store can move (ARGENT_WORK_HOME): no fixed path
  assert.deepEqual(s.calls.register, [['Other', 'C:\\dev\\Other']]);
  assert.ok(s.calls.projects > before, 'registry reloaded');
  assert.equal(s.liveEl.textContent, 'Registered Other.');
  assert.equal(regKeys(s.root).length, 0, 'now registered: the button is gone');
});

test('Register in the empty state; a refused register shows its plain message', async () => {
  const msg = 'That folder cannot be registered: it must be an existing local folder that holds a Git repository.';
  const s = setupReg([{ id: 'h2', folder: 'C:\\dev\\Other' }], { registered: [], regResult: { ok: false, status: 400, kind: 'invalid', message: msg } });
  s.api.setOpen(true); await flush();
  assert.match(s.root.textContent, /No projects registered yet/);
  assert.match(s.root.textContent, /Roster \(its tab on Command, and the Agents page\)/);
  byKey(s.root, 'register:C:\\dev\\Other').click(); await flush();
  assert.match(s.root.textContent, /cannot be registered/);
  assert.equal(s.liveEl.textContent, msg);
  assert.equal(regKeys(s.root).length, 1, 'still offered after a failure');
});

test('Register: a second click or re-render while busy sends no second POST', async () => {
  const gate = defer();
  const s = setupReg([{ id: 'h2', folder: 'C:\\dev\\Other' }], { gate: gate.p });
  s.api.setOpen(true); await flush();
  byKey(s.root, 'register:C:\\dev\\Other').click(); await flush();
  assert.equal(byKey(s.root, 'register:C:\\dev\\Other').getAttribute('aria-busy'), 'true');
  byKey(s.root, 'register:C:\\dev\\Other').click(); await flush();     // a click on the re-rendered busy button
  byKey(s.root, 'register:C:\\dev\\Other').click(); await flush();
  assert.equal(s.calls.register.length, 1);
  gate.res(); await flush();
  assert.equal(s.calls.register.length, 1);
});

test('Register: a folder name with markup is shown as text, never parsed', async () => {
  const evil = 'C:\\dev\\<img src=x onerror=alert(1)>';
  const s = setupReg([{ id: 'h2', folder: evil }]);
  s.api.setOpen(true); await flush();
  assert.ok(s.root.textContent.includes('<img src=x onerror=alert(1)>'));
  assert.equal(s.root.all().filter((n) => n.tagName === 'IMG').length, 0);
});

test('Register: the note expires after a fixed time and the heading goes with it', async () => {
  let fire = null;
  const s = setupReg([{ id: 'h2', folder: 'C:\\dev\\Other' }], { noteTimer: (fn) => { fire = fn; return 1; } });
  s.api.setOpen(true); await flush();
  byKey(s.root, 'register:C:\\dev\\Other').click(); await flush();
  assert.match(s.root.textContent, /Registered Other\./); assert.match(s.root.textContent, /Project registration/);
  assert.equal(typeof fire, 'function'); fire();
  assert.doesNotMatch(s.root.textContent, /Registered Other\./); assert.doesNotMatch(s.root.textContent, /Project registration/);
});

test('Empty state: "Register a running project above" only when the live section is shown', async () => {
  const withLive = setupReg([{ id: 'h2', folder: 'C:\\dev\\Other' }], { registered: [] });
  withLive.api.setOpen(true); await flush();
  assert.match(withLive.root.textContent, /Register a running project above/);
  const none = setupReg([], { registered: [] });
  none.api.setOpen(true); await flush();
  assert.match(none.root.textContent, /No projects registered yet/);
  assert.doesNotMatch(none.root.textContent, /running project above/);
  assert.match(none.root.textContent, /Register a project with the CLI/);
});
