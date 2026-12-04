// Mission Board panel: the pure logic (request bodies, confirmations, errors, client) and the real mission-board-ui.js running
// against a small DOM stub and a fake client (no dependencies).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBoardRoutes } from '../wire/board-routes.mjs';
import { newMission } from '../bin/mission-lib.mjs';
import * as S from '../ops-room/mission-board-state.js';
import { STATUSES, PRIORITIES } from '../bin/board-lib.mjs';
import { MISSION_STATUSES, TASK_STATUSES, TEXT_MAX } from '../bin/mission-lib.mjs';

// ---- minimal DOM stub: just what mission-board-ui.js and dialog.js touch ------------------------------------------------
const doc = { activeElement: null, hidden: false, listeners: {} };
class N {
  constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.parent = null; this.attrs = {}; this.dataset = {}; this.listeners = {}; this._text = ''; this.className = ''; this.hidden = false; this.value = ''; this.checked = false; this.scrollTop = 0; this.scrollLeft = 0; }
  set textContent(v) { this.#drop(); this._text = String(v); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set innerHTML(_v) { throw new Error('innerHTML is not allowed'); }
  insertAdjacentHTML() { throw new Error('insertAdjacentHTML is not allowed'); }
  #drop() { for (const c of this.children) c.parent = null; this.children = []; this._text = ''; }
  append(...kids) { for (const k of kids) { const n = typeof k === 'string' ? textNode(k) : k; n.parent = this; this.children.push(n); } }
  replaceChildren(...kids) { this.#drop(); this.append(...kids); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
  addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }
  fire(t, ev = {}) { const e = { preventDefault() {}, stopPropagation() { this.stopped = true; }, ...ev }; for (const f of this.listeners[t] ?? []) f(e); return e; }
  click() { this.fire('click'); }
  contains(n) { for (; n; n = n.parent) if (n === this) return true; return false; }
  get isConnected() { let n = this; while (n.parent) n = n.parent; return n === page; }
  focus() { doc.activeElement = this; }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
}
const textNode = (s) => { const n = new N('#text'); n._text = s; return n; };
const page = new N('html');
const bodyNode = new N('body'); page.append(bodyNode);
const win = { listeners: {}, addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }, confirm: () => true };
Object.assign(doc, { createElement: (t) => new N(t), createTextNode: textNode, body: bodyNode, querySelector: () => null, addEventListener(t, f) { (this.listeners[t] ??= []).push(f); } });
globalThis.document = doc; globalThis.window = win;
const { mountMissionBoard, STORE_KEY } = await import('../ops-room/mission-board-ui.js');

// ---- fixtures ---------------------------------------------------------------------------------------------------------------
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
const ok = (data) => ({ ok: true, status: 200, data: structuredClone(data) });
const item = (id, title, status, extra = {}) => ({ id, title, status, priority: null, checked: status === 'DONE', depends_on: [], mission: null, parent: null, notes: null, ...extra });
const BOARD = () => ({
  rev: 'b1', title: 'Board', warnings: ['line 9: unknown key "x" under ARG-002; kept'],
  phases: [
    { number: 1, name: 'One', items: [item('ARG-001', 'First', 'DONE'), item('ARG-002', 'Second', 'IN_PROGRESS', { depends_on: ['ARG-001'], mission: 'M-001', notes: 'some notes', priority: 'high' })] },
    { number: 2, name: 'Two', items: [item('ARG-003', 'Third', 'BLOCKED', { parent: 'ARG-002' })] },
  ],
});
const MISSION = () => ({
  rev: 'm1', id: 'M-001', project: 'alpha', title: 'The mission', status: 'ACTIVE', owner: 'Case Officer', currentTask: 'T-1', currentPhase: 'Phase 1',
  boardItems: ['ARG-002'], updated: '2026-11-26', progress: { done: 1, total: 2 },
  tasks: [{ id: 'T-1', title: 'Routes', status: 'DONE', owner: 'Forger', depends_on: [] }, { id: 'T-2', title: 'Screen', status: 'READY', owner: 'Chameleon', depends_on: ['T-1'] }],
  sections: { Blockers: ['- waiting on the boss'], 'Next action': ['- brief Chameleon'], 'Last checkpoint': ['- 2026-11-26 — saved'], 'Checkpoint log': ['- 2026-11-25 — made', '- 2026-11-26 — saved'], 'Required agents': ['- Forger, Chameleon'], Evidence: ['- tests green'] },
  warnings: [],
});
const MISSION_ROW = () => { const m = MISSION(); return { id: m.id, title: m.title, status: m.status, owner: m.owner, currentTask: 'T-1', boardItems: m.boardItems, updated: m.updated, progress: m.progress, blockers: ['waiting on the boss'], nextAction: ['brief Chameleon'] }; };
const OVERVIEW = () => ({
  id: 'alpha', project: { status: 'active', updated: null, purpose: 'A purpose', currentPhase: null, currentMission: null }, counts: { DONE: 1 },
  currentPhase: { number: 1, name: 'One' }, blockers: [{ source: 'board', id: 'ARG-003', title: 'Third', text: 'needs an OK' }],
  activity: [{ at: '2026-11-26', mission: 'M-001', text: 'saved' }],
});

const walk = (n) => n.all();
function setup(over = {}, deps = {}) {
  const prefix = deps.prefix ?? 'mb';
  win.listeners = {}; doc.listeners = {}; doc.activeElement = null; doc.hidden = false;
  const calls = { reads: 0, board: [], checkpoint: [], confirm: [] };
  const state = { board: BOARD(), mission: MISSION(), overview: OVERVIEW(), missions: { missions: [MISSION_ROW()], unreadable: ['M-009'] }, projects: [{ id: 'alpha', hasBoard: true }, { id: 'beta', hasBoard: true }], answer: true, boardAnswer: null, checkpointAnswer: null, down: false };
  const lost = { ok: false, status: 0, kind: 'unreachable', error: '', message: S.UNREACHABLE_TEXT };
  const reply = async (data) => (state.down ? lost : ok(data));
  const client = {
    projects: () => { calls.reads++; return reply({ projects: state.projects }); },
    overview: () => reply(state.overview), board: () => reply(state.board), missions: () => reply(state.missions), mission: () => reply(state.mission),
    postBoard: async (p, body) => { calls.board.push([p, body]); return state.boardAnswer ? state.boardAnswer(body) : ok({ ...state.board, rev: 'b-new', message: 'changed' }); },
    postCheckpoint: async (p, m, body) => { calls.checkpoint.push([p, m, body]); return state.checkpointAnswer ? state.checkpointAnswer(body) : ok({ ...state.mission, rev: 'm-new' }); },
    ...over,
  };
  const timers = new Map(); let nextTimer = 1;
  const kept = new Map();
  const host = new N('div'); bodyNode.append(host);
  const routed = [], items = [];
  const api = mountMissionBoard(host, {
    ...deps,
    onRoute: (r) => routed.push(`${r.project}/${r.tab}`), onItem: (p, id) => items.push(`${p}/${id}`),
    client, confirm: (t) => { calls.confirm.push(t); return state.answer; }, clock: () => '12:00:00',
    store: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) },
    poll: { setTimer: (f, ms) => { const id = nextTimer++; timers.set(id, { f, ms }); return id; }, clearTimer: (id) => timers.delete(id) },
  });
  const root = host.children[0];
  const live = bodyNode.children.at(-1);
  const byId = (id) => walk(root).find((n) => n.id === id) ?? null;
  const byKey = (key) => walk(root).find((n) => n.dataset.key === key) ?? null;
  const field = (name) => byKey(`field:${name}`);
  const press = (key) => { const n = byKey(key); assert.ok(n, `no control ${key}`); n.focus(); n.click(); };
  const form = () => byId(`${prefix}-form`).children[0] ?? null;
  const submit = async () => { form().fire('submit'); await flush(); };
  const type = (name, value) => { const n = field(name); assert.ok(n, `no field ${name}`); n.value = value; };
  const tick = async () => { const [id, t] = [...timers][0]; timers.delete(id); t.f(); await flush(); };
  const openBoard = async (project = 'alpha', tab = 'board') => { api.show({ project, tab }); api.setOpen(true); await flush(); };
  return { api, root, live, routed, items, client, calls, state, timers, kept, byId, byKey, field, press, form, submit, type, tick, openBoard };
}
const pickItem = async (s, id) => { s.press(`phase:all`); s.press(`item:${id}`); await flush(); };
const openMission = async (s) => { s.press('tab:missions'); s.press('m:M-001'); await flush(); };

// ---- pure logic -------------------------------------------------------------------------------------------------------------
test('the words the panel offers are the libraries\' own', () => {
  assert.deepEqual([...S.STATUSES], STATUSES);
  assert.deepEqual([...S.PRIORITIES], PRIORITIES);
  assert.deepEqual([...S.MISSION_STATUSES], MISSION_STATUSES);
  assert.deepEqual([...S.TASK_STATUSES], TASK_STATUSES);
  assert.equal(S.TEXT_MAX, TEXT_MAX);
});

test('every board verb builds exactly the body the Wire takes', () => {
  const ctx = { rev: 'r', id: 'ARG-002' };
  const cases = [
    ['add-phase', { name: ' Upkeep ' }, { rev: 'r', verb: 'add-phase', name: 'Upkeep' }],
    ['add', { phase: '2', title: 'New', priority: '', status: '', depends: 'ARG-001', note: '' }, { rev: 'r', verb: 'add', phase: 2, title: 'New', depends: 'ARG-001' }],
    ['edit', { title: 'Renamed' }, { rev: 'r', verb: 'edit', id: 'ARG-002', title: 'Renamed' }],
    ['move', { phase: '0', index: '' }, { rev: 'r', verb: 'move', id: 'ARG-002', phase: 0 }],
    ['move', { phase: '', index: '3' }, { rev: 'r', verb: 'move', id: 'ARG-002', index: 3 }],
    ['status', { status: 'BLOCKED', evidence: '' }, { rev: 'r', verb: 'status', id: 'ARG-002', status: 'BLOCKED' }],
    ['status', { status: 'DONE', evidence: 'green' }, { rev: 'r', verb: 'done', id: 'ARG-002', evidence: 'green' }],
    ['done', { evidence: '' }, { rev: 'r', verb: 'done', id: 'ARG-002' }],
    ['reopen', { reason: 'broke' }, { rev: 'r', verb: 'reopen', id: 'ARG-002', reason: 'broke' }],
    ['priority', { priority: 'urgent' }, { rev: 'r', verb: 'priority', id: 'ARG-002', priority: 'urgent' }],
    ['note', { text: 'hello' }, { rev: 'r', verb: 'note', id: 'ARG-002', text: 'hello' }],
    ['follow-up', { title: 'More', priority: 'low' }, { rev: 'r', verb: 'follow-up', id: 'ARG-002', title: 'More', priority: 'low' }],
  ];
  for (const [kind, values, body] of cases) assert.deepEqual(S.boardRequest(kind, values, ctx).body, body, kind);
  assert.deepEqual([...new Set(cases.map((c) => c[0]))].sort(), [...S.BOARD_VERBS].sort(), 'no verb is left untested');
  assert.match(S.boardRequest('note', { text: '  ' }, ctx).error, /required/);
  assert.match(S.boardRequest('move', { phase: '', index: '' }, ctx).error, /new phase or a position/);
  assert.match(S.boardRequest('move', { index: '0' }, ctx).error, /whole number/);
  assert.match(S.boardRequest('note', { text: 'x'.repeat(TEXT_MAX + 1) }, ctx).error, /longer/);
});

test('a checkpoint sends only what was filled in, and nothing at all is refused', () => {
  const full = { status: 'BLOCKED', owner: 'Forger', next: 'go', note: 'n', blocker: 'b', clearBlockers: true, evidence: 'e', 'task:T-1': 'DONE', 'task:T-2': '' };
  assert.deepEqual(S.checkpointRequest(full, { rev: 'm' }).body, { rev: 'm', status: 'BLOCKED', owner: 'Forger', next: 'go', note: 'n', blocker: 'b', evidence: 'e', clearBlockers: true, tasks: ['T-1=DONE'] });
  assert.deepEqual(S.checkpointRequest({ note: 'only', clearBlockers: false, status: '' }, { rev: 'm' }).body, { rev: 'm', note: 'only' });
  assert.match(S.checkpointRequest({ clearBlockers: false, owner: ' ' }, { rev: 'm' }).error, /Nothing to record/);
});

test('which changes ask first, and the question says what will be written', () => {
  const c = (body, itemStatus = 'READY') => S.boardConfirm(body, { item: { status: itemStatus }, project: 'alpha' });
  assert.match(c({ verb: 'done', id: 'A-1', evidence: 'green' }), /DONE[\s\S]*board\.md of alpha[\s\S]*green/);
  assert.match(c({ verb: 'done', id: 'A-1' }), /No evidence/);
  assert.match(c({ verb: 'reopen', id: 'A-1' }), /READY/);
  assert.match(c({ verb: 'status', id: 'A-1', status: 'CANCELLED' }), /CANCELLED/);
  assert.match(c({ verb: 'status', id: 'A-1', status: 'IN_PROGRESS' }, 'DONE'), /Reopen/);
  assert.match(c({ verb: 'add', phase: 1, title: 'T', status: 'DONE' }), /already DONE/);
  assert.match(c({ verb: 'edit', id: 'A-1', title: 'New' }), /title of A-1[\s\S]*board\.md of alpha[\s\S]*"New"/);
  assert.match(c({ verb: 'priority', id: 'A-1', priority: 'high' }), /priority of A-1[\s\S]*priority: high/);
  assert.match(c({ verb: 'move', id: 'A-1', phase: 2, index: 3 }), /Move A-1[\s\S]*Phase 2, to position 3/);
  assert.match(c({ verb: 'move', id: 'A-1', index: 1 }), /to position 1\./);
  for (const body of [{ verb: 'status', id: 'A-1', status: 'BLOCKED' }, { verb: 'note', id: 'A-1', text: 'x' }, { verb: 'add', phase: 1, title: 'x' }]) assert.equal(c(body), null, body.verb);
  const m = (body) => S.checkpointConfirm(body, { mission: 'M-001', project: 'alpha' });
  assert.match(m({ status: 'COMPLETED' }), /COMPLETED[\s\S]*no more checkpoints/);
  assert.match(m({ status: 'ABANDONED', note: 'why' }), /ABANDONED[\s\S]*why/);
  assert.match(m({ clearBlockers: true, blocker: 'new one' }), /blockers are removed[\s\S]*new one/);
  assert.match(m({ tasks: ['T-1=DONE', 'T-2=BLOCKED'] }), /DONE: T-1[\s\S]*T-2=BLOCKED/);
  assert.equal(m({ status: 'ACTIVE', note: 'x', tasks: ['T-1=READY'] }), null);
});

test('client: boss token on every call, right routes, never throws, server messages kept', async () => {
  const seen = [];
  let next = () => ({ ok: true, status: 200, json: async () => ({}) });
  const client = S.createBoardClient({ fetchImpl: async (path, init) => { seen.push([path, init]); return next(); }, token: () => 'tok' });
  await client.projects(); await client.overview('a b'); await client.board('a'); await client.missions('a'); await client.mission('a', 'M-001');
  await client.postBoard('a', { rev: 'r' }); await client.postCheckpoint('a', 'M-001', { rev: 'r' });
  assert.deepEqual(seen.map((x) => `${x[1].method ?? 'GET'} ${x[0]}`), ['GET /projects', 'GET /projects/a%20b', 'GET /projects/a/board', 'GET /projects/a/missions', 'GET /missions/M-001?project=a', 'POST /projects/a/board', 'POST /missions/M-001/checkpoint?project=a']);
  assert.ok(seen.every((x) => x[1].headers['X-Argent-Boss'] === 'tok'));
  assert.equal(seen.at(-1)[1].headers['Content-Type'], 'application/json');
  assert.equal(seen.at(-1)[1].body, '{"rev":"r"}');
  next = () => ({ ok: false, status: 409, json: async () => ({ error: 'stale', message: 'changed' }) });
  assert.equal((await client.board('a')).kind, 'stale');
  next = () => ({ ok: false, status: 409, json: async () => ({ error: 'busy', message: 'another change is being written' }) });
  assert.equal((await client.board('a')).message, 'another change is being written');
  next = () => ({ ok: false, status: 401, json: async () => ({}) });
  assert.match((await client.board('a')).message, /Reload the page/);
  next = () => { throw new Error('offline'); };
  assert.equal((await client.board('a')).kind, 'unreachable');
});

test('grouping: status columns per phase and across all phases; no item is hidden', () => {
  const b = BOARD();
  const flat = (phase) => S.columnsFor(b, phase).flatMap((c) => c.items.map((i) => `${c.status}:${i.id}`));
  assert.deepEqual(flat('all'), ['IN_PROGRESS:ARG-002', 'BLOCKED:ARG-003', 'DONE:ARG-001']);
  assert.deepEqual(flat(2), ['BLOCKED:ARG-003']);
  b.phases[1].items[0].status = 'ODD';
  assert.deepEqual(flat(2), ['OTHER:ARG-003']);
  assert.equal(S.pickPhase(b, null, { number: 2 }), 2);
  assert.equal(S.pickPhase(b, 7, { number: 1 }), 1);
  assert.equal(S.pickPhase(b, null, null), 'all');
  assert.deepEqual(S.warningsFor(b, 'ARG-002').length, 1);
  assert.deepEqual(S.warningsFor(b, 'ARG-00').length, 0);
});

// ---- the panel --------------------------------------------------------------------------------------------------------------
test('shown in the page: a named region (not a dialog), current phase, columns, warnings; hidden again it stops polling', async () => {
  const s = setup();
  await s.openBoard();
  assert.equal(s.root.hidden, false);
  assert.equal(s.root.getAttribute('role'), 'region'); assert.equal(s.root.getAttribute('aria-modal'), null);
  assert.deepEqual(['overview', 'board', 'missions', 'activity'].map((t) => s.byKey(`tab:${t}`).textContent.replace(/ \(.*$/, '')), ['Overview', 'Mission Board', 'Missions', 'Activity']);
  assert.equal(s.byKey('phase:1').getAttribute('aria-pressed'), 'true', 'the current phase is shown first');
  assert.ok(s.byKey('item:ARG-002')); assert.equal(s.byKey('item:ARG-003'), null);
  assert.match(s.byId('mb-main').textContent, /Board warnings \(1\)/);
  s.press('phase:all');
  assert.ok(s.byKey('item:ARG-003'));
  assert.deepEqual(JSON.parse(s.kept.get(STORE_KEY)), { project: 'alpha', phase: 'all' }, 'only the selection is remembered');
  s.api.setOpen(false);
  assert.equal(s.root.hidden, true);
  assert.equal(s.timers.size, 0, 'no poll while hidden');
});

test('overview: purpose, progress by board counts, current phase, active mission, blocked and next, with skipped files said', async () => {
  const s = setup();
  s.state.overview = { ...OVERVIEW(), counts: { DONE: 1, IN_PROGRESS: 1, BLOCKED: 1, CANCELLED: 2 }, unreadable: ['M-009'], warnings: ['board.md cannot be read: it is over 512 KB'] };
  s.state.missions = { missions: [MISSION_ROW()], unreadable: ['M-009'], warnings: ['2 older mission files were not read'] };
  await s.openBoard('alpha', 'overview');
  const main = s.byId('mb-main');
  for (const want of [/PurposeA purpose/, /1 of 3 board items done \(33%\), 2 cancelled not counted/, /Current phasePhase 1: One/, /Active mission/, /M-001 The mission/, /Blocked \(1\)/, /needs an OK/, /Nextbrief|brief Chameleon/, /Unreadable mission files, left out: M-009/, /over 512 KB/]) assert.match(main.textContent, want);
  assert.equal(s.byId('mb-side').hidden, true);
  s.press('ov:m:M-001'); await flush();
  assert.deepEqual(s.routed, ['alpha/missions'], 'the page is told, so the hash follows');
  assert.match(main.textContent, /2 older mission files were not read/, 'the mission list shows the Wire\'s warnings');
  s.press('tab:activity');
  assert.match(main.textContent, /over 512 KB/);
});

test('blockers: "(none)" and "(cleared ...)" lines are not counted or listed in the overview, the tab, activity or cards', async () => {
  const s = setup();
  const m = (text) => ({ source: 'mission', id: 'M-001', title: 'The mission', text });
  s.state.overview = { ...OVERVIEW(), blockers: [m('(none)'), m('- (none)'), m('(cleared 2026-11-27) fixed')] };
  s.state.missions = { missions: [{ ...MISSION_ROW(), blockers: ['- (none)', '- (cleared 2026-11-27) fixed'] }], unreadable: [] };
  await s.openBoard('alpha', 'overview');
  const main = s.byId('mb-main');
  assert.match(main.textContent, /Blocked \(0\)Nothing is recorded as blocked\./);
  assert.equal(s.byKey('tab:activity').textContent, 'Activity');
  s.press('tab:activity');
  assert.match(main.textContent, /Blockers \(0\)Nothing is blocked\./);
  s.press('tab:missions');
  await flush();
  assert.match(main.textContent, /M-001/);
  assert.doesNotMatch(main.textContent, /\d blockers?/);
});

test('List layout: every item by phase in board order, completed and cancelled kept, a parent link beside its row', async () => {
  const s = setup();
  s.state.board.phases[1].items.push(item('ARG-004', 'Dropped', 'CANCELLED'));
  await s.openBoard(); s.press('phase:all');
  assert.match(s.byId('mb-main').textContent, /follows ARG-002/, 'the board cards name the parent too');
  assert.match(s.byId('mb-main').textContent, /CANCELLED/);
  s.press('layout:list');
  assert.equal(s.byKey('layout:list').getAttribute('aria-pressed'), 'true');
  assert.equal(s.byKey('layout:board').getAttribute('aria-pressed'), 'false');
  const ids = walk(s.byId('mb-main')).filter((n) => n.dataset.key?.startsWith('item:')).map((n) => n.dataset.key);
  assert.deepEqual(ids, ['item:ARG-001', 'item:ARG-002', 'item:ARG-003', 'item:ARG-004']);
  assert.match(s.byId('mb-main').textContent, /Phase 2: Two \(0\/2 done\)/);
  assert.equal(s.byKey('up:ARG-003').textContent, 'Parent ARG-002');
  s.press('up:ARG-003'); await flush();
  assert.match(s.byId('mb-info').textContent, /ARG-002 Second/);
});

test('an item asked for by the page is selected in its phase; a project that is not there is said, never swapped', async () => {
  const s = setup(); await s.openBoard();
  s.api.show({ project: 'alpha', tab: 'board', item: 'ARG-003' }); await flush();
  assert.equal(s.byKey('item:ARG-003').getAttribute('aria-current'), 'true');
  assert.equal(doc.activeElement.dataset.key, 'detail-h');
  s.api.show({ project: 'gone', tab: 'overview' }); await flush();
  assert.match(s.byId('mb-main').textContent, /No project folder named gone/);
  assert.equal(s.byKey('item:ARG-003'), null);
});

test('mission-only mode: just that mission, with the checkpoint form; a board item link goes to the page', async () => {
  const s = setup({}, { only: 'mission', prefix: 'mbm' });
  s.api.show({ project: 'alpha', mission: 'M-001' }); s.api.setOpen(true); await flush();
  assert.equal(s.byId('mbm-tab-board').parent.hidden, true);
  assert.equal(s.byId('mbm-main').hidden, true);
  assert.match(s.byId('mbm-info').textContent, /M-001 The mission/);
  s.press('bi:ARG-002');
  assert.deepEqual(s.items, ['alpha/ARG-002']);
  s.press('verb:checkpoint'); s.type('note', 'from missions'); await s.submit();
  assert.deepEqual(s.calls.checkpoint, [['alpha', 'M-001', { rev: 'm1', note: 'from missions' }]]);
});

test('item detail shows every field, and the mission link opens the mission with progress, agents, blockers and checkpoints', async () => {
  const s = setup(); await s.openBoard(); await pickItem(s, 'ARG-002');
  const info = s.byId('mb-info');
  for (const want of [/ARG-002 Second/, /IN PROGRESS/, /high/, /Depends on/, /ARG-001/, /some notes/, /unknown key/, /M-001/, /1\/2 done/]) assert.match(info.textContent, want);
  assert.equal(doc.activeElement.dataset.key, 'detail-h');
  s.press('mission:M-001'); await flush();
  for (const want of [/The mission/, /Blockers \(1\)/, /waiting on the boss/, /brief Chameleon/, /Last checkpoint/, /Mission ownerCase Officer/, /Chameleon: T-2/, /Required agentsForger, Chameleon/, /tests green/, /Checkpoint log, newest first \(2\)2026-11-26/]) assert.match(info.textContent, want);
  assert.match(s.byId('mb-main').textContent, /Unreadable mission files, left out: M-009/);
  s.press('tab:activity');
  for (const want of [/Blockers \(1\)/, /needs an OK/, /Recent activity/, /saved/, /A purpose/]) assert.match(s.byId('mb-main').textContent, want);
});

test('each board control sends its body with the rev the form was opened on', async () => {
  const cases = [
    ['mb-add-phase', { name: 'Three' }, { verb: 'add-phase', name: 'Three' }],
    ['mb-add-item', { phase: '2', title: 'New' }, { verb: 'add', phase: 2, title: 'New' }],
    ['verb:edit', { title: 'Renamed' }, { verb: 'edit', id: 'ARG-002', title: 'Renamed' }],
    ['verb:move', { phase: '2', index: '1' }, { verb: 'move', id: 'ARG-002', phase: 2, index: 1 }],
    ['verb:status', { status: 'BLOCKED' }, { verb: 'status', id: 'ARG-002', status: 'BLOCKED' }],
    ['verb:done', { evidence: 'tests' }, { verb: 'done', id: 'ARG-002', evidence: 'tests' }],
    ['verb:priority', { priority: 'low' }, { verb: 'priority', id: 'ARG-002', priority: 'low' }],
    ['verb:note', { text: 'a note' }, { verb: 'note', id: 'ARG-002', text: 'a note' }],
    ['verb:follow-up', { title: 'After' }, { verb: 'follow-up', id: 'ARG-002', title: 'After' }],
    ['verb:reopen', { reason: 'again' }, { verb: 'reopen', id: 'ARG-001', reason: 'again' }],
  ];
  for (const [control, values, expected] of cases) {
    const s = setup(); await s.openBoard();
    await pickItem(s, expected.id ?? 'ARG-002');
    if (control.startsWith('mb-')) { s.byId(control).click(); } else s.press(control);
    assert.ok(s.form(), control);
    for (const [k, v] of Object.entries(values)) s.type(k, v);
    await s.submit();
    assert.deepEqual(s.calls.board, [['alpha', { rev: 'b1', ...expected }]], control);
    assert.equal(s.form(), null, `${control}: the form closes`);
    assert.match(s.live.textContent, /Written to board\.md/);
  }
});

test('the checkpoint form sends every field with the mission rev', async () => {
  const s = setup(); await s.openBoard(); await openMission(s);
  s.press('verb:checkpoint');
  for (const [k, v] of [['status', 'VERIFYING'], ['owner', 'Sweeper'], ['next', 'run tests'], ['note', 'handoff'], ['blocker', 'slow'], ['evidence', 'log'], ['task:T-2', 'IN_PROGRESS']]) s.type(k, v);
  s.field('clearBlockers').checked = true;
  await s.submit();
  assert.deepEqual(s.calls.checkpoint, [['alpha', 'M-001', { rev: 'm1', status: 'VERIFYING', owner: 'Sweeper', next: 'run tests', note: 'handoff', blocker: 'slow', evidence: 'log', clearBlockers: true, tasks: ['T-2=IN_PROGRESS'] }]]);
  assert.equal(s.calls.confirm.length, 1, 'clearing blockers asked first');
  assert.match(s.live.textContent, /Checkpoint recorded on M-001/);
});

test('every field has a label', async () => {
  const s = setup(); await s.openBoard(); await openMission(s); s.press('verb:checkpoint');
  const nodes = walk(s.root), labels = new Set(nodes.filter((n) => n.tagName === 'LABEL' && n.htmlFor).map((n) => n.htmlFor));
  const inputs = walk(s.form()).filter((n) => n.tagName === 'INPUT' || n.tagName === 'SELECT');
  assert.equal(inputs.length, 9);
  for (const n of inputs) assert.ok(labels.has(n.id), n.name);
});

test('saying no to a confirmation writes nothing and keeps the text', async () => {
  const s = setup(); await s.openBoard(); await pickItem(s, 'ARG-002');
  s.state.answer = false;
  s.press('verb:done'); s.type('evidence', 'proof'); await s.submit();
  s.press('cancel');
  s.press('verb:status'); s.type('status', 'CANCELLED'); await s.submit();
  assert.equal(s.calls.confirm.length, 2);
  assert.deepEqual(s.calls.board, []);
  assert.equal(s.field('status').value, 'CANCELLED');
  assert.match(s.form().textContent, /Nothing was written/);
});

test('mission COMPLETED, ABANDONED and clearing blockers are not sent without a yes', async () => {
  for (const [name, value] of [['status', 'COMPLETED'], ['status', 'ABANDONED'], ['clearBlockers', true]]) {
    const s = setup(); await s.openBoard(); await openMission(s); s.press('verb:checkpoint');
    if (value === true) s.field(name).checked = true; else s.type(name, value);
    s.state.answer = false; await s.submit();
    assert.equal(s.calls.confirm.length, 1, String(value)); assert.deepEqual(s.calls.checkpoint, []);
    s.state.answer = true; await s.submit();
    assert.equal(s.calls.checkpoint.length, 1);
  }
});

test('stale: reload, typed text kept, said plainly, and the resubmit carries the new rev', async () => {
  const s = setup(); await s.openBoard(); await pickItem(s, 'ARG-002');
  s.press('verb:note'); s.type('text', 'my careful note');
  s.state.boardAnswer = () => { s.state.board = { ...BOARD(), rev: 'b2' }; return { ok: false, status: 409, kind: 'stale', error: 'stale', message: S.STALE_TEXT }; };
  const reads = s.calls.reads;
  await s.submit();
  assert.ok(s.calls.reads > reads, 'read again');
  assert.equal(s.field('text').value, 'my careful note');
  assert.match(s.form().textContent, /changed since you opened this form, so nothing was written/);
  assert.match(s.live.textContent, /nothing was written/);
  assert.equal(s.calls.board.length, 1, 'never resubmitted by itself');
  s.state.boardAnswer = null; await s.submit();
  assert.deepEqual(s.calls.board.map((c) => c[1].rev), ['b1', 'b2']);
  assert.equal(s.form(), null);
});

test('stale edit: an untouched field takes the new content, so an old value is not written back by accident', async () => {
  const s = setup(); await s.openBoard(); await openMission(s); s.press('verb:checkpoint'); s.type('note', 'mine');
  s.state.checkpointAnswer = () => { const m = MISSION(); m.rev = 'm2'; m.tasks.pop(); s.state.mission = m; return { ok: false, status: 409, kind: 'stale', error: 'stale', message: S.STALE_TEXT }; };
  s.type('task:T-2', 'BLOCKED');
  await s.submit();
  assert.equal(s.field('note').value, 'mine');
  assert.equal(s.field('task:T-2').value, 'BLOCKED', 'a choice for a task that is gone stays visible');
  assert.match(s.form().textContent, /no longer in the file/);
  s.state.checkpointAnswer = null; await s.submit();
  assert.equal(s.calls.checkpoint[1][2].rev, 'm2');
});

test('a hand edit shows up on the next poll without wiping the open form, its focus, the rev or the scroll', async () => {
  const s = setup(); await s.openBoard(); await pickItem(s, 'ARG-002');
  assert.deepEqual([...s.timers.values()].map((t) => t.ms), [5000]);
  s.press('verb:note'); s.type('text', 'half typed');
  const input = s.field('text'); input.focus();
  const card = s.byKey('item:ARG-002');
  await s.tick();
  assert.equal(s.byKey('item:ARG-002'), card, 'nothing changed: nothing redrawn');
  s.byId('mb-main').scrollTop = 120;
  const edited = BOARD(); edited.rev = 'b9'; edited.phases[0].items[1].title = 'Second, edited by hand'; s.state.board = edited;
  await s.tick();
  assert.match(s.byId('mb-main').textContent, /edited by hand/);
  assert.match(s.byId('mb-info').textContent, /edited by hand/);
  assert.equal(s.field('text'), input, 'the same input node');
  assert.equal(input.value, 'half typed'); assert.equal(doc.activeElement, input);
  assert.equal(s.byId('mb-main').scrollTop, 120);
  await s.submit();
  assert.equal(s.calls.board[0][1].rev, 'b1', 'the rev the boss was looking at when the form opened');
});

test('focus on a card survives a redraw; the poll stops when the page is hidden or the drawer closes', async () => {
  const s = setup(); await s.openBoard(); s.press('phase:all');
  s.byKey('item:ARG-003').focus();
  const edited = BOARD(); edited.phases[1].items[0].status = 'READY'; s.state.board = edited;
  await s.tick();
  assert.equal(doc.activeElement.dataset.key, 'item:ARG-003');
  assert.ok(doc.activeElement.isConnected);
  doc.hidden = true; for (const f of doc.listeners.visibilitychange) f();
  assert.equal(s.timers.size, 0);
  const reads = s.calls.reads;
  doc.hidden = false; for (const f of doc.listeners.visibilitychange) f(); await flush();
  assert.equal(s.calls.reads, reads + 1); assert.equal(s.timers.size, 1);
  s.api.setOpen(false);
  assert.equal(s.timers.size, 0);
});

test('a second submit while one is in flight sends nothing', async () => {
  const s = setup(); await s.openBoard(); await pickItem(s, 'ARG-002');
  let release; s.state.boardAnswer = () => new Promise((r) => { release = () => r(ok({ ...BOARD(), message: 'ok' })); });
  s.press('verb:note'); s.type('text', 'once');
  s.form().fire('submit'); s.form().fire('submit'); await flush();
  assert.equal(s.calls.board.length, 1);
  assert.equal(s.byId('mb-submit').getAttribute('aria-disabled'), 'true');
  s.press('cancel'); assert.ok(s.form(), 'cannot be cancelled mid-write');
  release(); await flush();
  assert.equal(s.form(), null);
});

test('server errors are shown and the text is kept; an unanswered write is not claimed either way', async () => {
  const s = setup(); await s.openBoard(); await pickItem(s, 'ARG-002');
  s.press('verb:note'); s.type('text', 'keep me');
  s.state.boardAnswer = () => ({ ok: false, status: 409, kind: 'refused', error: 'busy', message: 'another change is being written; try again.' });
  await s.submit();
  assert.match(s.form().textContent, /another change is being written/); assert.equal(s.field('text').value, 'keep me');
  s.state.boardAnswer = () => ({ ok: false, status: 0, kind: 'unreachable', error: '', message: S.UNREACHABLE_TEXT });
  await s.submit();
  assert.match(s.form().textContent, /not known whether the change was written/);
});

test('moving away from typed text asks first', async () => {
  const s = setup(); await s.openBoard(); await pickItem(s, 'ARG-002');
  s.press('verb:note'); s.type('text', 'draft');
  s.state.answer = false;
  s.press('tab:missions'); s.press('item:ARG-003');
  assert.equal(s.field('text').value, 'draft');
  assert.equal(s.api.show({ project: 'beta' }), false, 'the page is told the boss stays');
  assert.deepEqual(s.api.current(), { project: 'alpha', tab: 'board' });
  s.api.setOpen(false); s.api.setOpen(true); await flush();
  assert.equal(s.field('text').value, 'draft', 'leaving the page keeps the form');
  s.state.answer = true; s.press('tab:missions');
  assert.equal(s.form(), null);
});

test('loading, empty, unreadable and unreachable states are said', async () => {
  const s = setup(); s.state.down = true; await s.openBoard();
  assert.equal(s.byId('mb-banner').hidden, false);
  assert.match(s.byId('mb-banner').textContent, /cannot be reached/);
  s.state.down = false; await s.tick();
  assert.equal(s.byId('mb-banner').hidden, true);
  const none = setup(); none.state.projects = []; await none.openBoard();
  assert.match(none.byId('mb-main').textContent, /No project folder named alpha/);
  const noBoard = setup({ board: async () => ({ ok: false, status: 404, kind: 'notfound', message: 'this project has no board.md' }) });
  await noBoard.openBoard();
  assert.match(noBoard.byId('mb-main').textContent, /this project has no board\.md/);
  let release; const slow = setup({ projects: () => new Promise((r) => { release = r; }) });
  slow.api.show({ project: 'alpha', tab: 'board' }); slow.api.setOpen(true);
  assert.match(slow.byId('mb-main').textContent, /Loading projects/);
  release(ok({ projects: [] })); await flush();
});

test('hostile board and mission text is only ever text', async () => {
  const bad = '<img src=x onerror=alert(1)> javascript:alert(1) "];[data-key="';
  const s = setup();
  s.state.board.phases[0].name = bad; s.state.board.warnings = [bad];
  Object.assign(s.state.board.phases[0].items[1], { title: bad, notes: bad, priority: bad, mission: bad, parent: bad, depends_on: [bad] });
  Object.assign(s.state.mission, { title: bad, owner: bad, status: bad, boardItems: [bad], sections: { Blockers: [`- ${bad}`], 'Next action': [bad], 'Checkpoint log': [bad], 'Required agents': [bad] } });
  s.state.mission.tasks[0].title = bad;
  Object.assign(s.state.overview, { blockers: [{ source: 'mission', id: bad, title: bad, text: bad }], activity: [{ at: bad, mission: bad, text: bad }] });
  await s.openBoard(); await pickItem(s, 'ARG-002');
  assert.ok(s.byId('mb-main').textContent.includes(bad) && s.byId('mb-info').textContent.includes(bad));
  assert.equal(s.byKey(`mission:${bad}`), null, 'a mission that is not M-NNN is not a link');
  const check = () => {
    for (const n of walk(s.root)) {
      assert.notEqual(n.tagName, 'IMG'); assert.notEqual(n.tagName, 'A'); assert.notEqual(n.tagName, 'SCRIPT');
      assert.ok(!String(n.className).includes('onerror'), 'no data in a class');
      for (const k of ['data-tone', 'src', 'href', 'style']) assert.ok(!String(n.dataset[k.replace('data-', '')] ?? n.attrs[k] ?? '').includes(bad), k);
    }
  };
  check();
  await openMission(s); check();
  s.press('tab:activity'); check();
  assert.deepEqual(s.calls.board, []); assert.deepEqual(s.calls.checkpoint, [], 'no text starts an action');
});

test('end to end against the real routes: every control writes the files, a hand edit shows up, a stale write changes nothing', async (t) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'argent board ui ')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const demo = join(dir, 'projects', 'demo');
  mkdirSync(join(demo, 'missions'), { recursive: true });
  const boardFile = join(demo, 'board.md'), missionFile = join(demo, 'missions', 'M-001.md');
  writeFileSync(boardFile, ['# Demo: Mission Board', '**Prefix:** DEM', '**Last ID:** DEM-001', '', '## Phase 1 - Start', '- [ ] DEM-001 - First thing', '  status: READY', ''].join('\r\n').replace(/ - /g, ` ${String.fromCharCode(0x2014)} `));
  writeFileSync(missionFile, newMission({ id: 'M-001', title: 'Demo mission', project: 'demo', boardItems: ['DEM-001'], owner: 'forger', tasks: ['One'], next: 'start', agents: ['Forger'] }));
  const routes = createBoardRoutes({
    root: join(dir, 'projects'), appDir: dir, checks: { originOk: () => true, sameOrigin: () => true, bossOk: () => true },
    readJson: async (req) => ({ json: JSON.parse(req.body) }), send: (res, status, body) => res(status, body),
  });
  const fetchImpl = (path, init) => new Promise((resolve) => {
    const req = { method: init.method ?? 'GET', url: path, headers: { 'content-type': init.headers['Content-Type'] }, body: init.body };
    routes.handle(req, (status, body) => resolve({ ok: status < 300, status, json: async () => body }), path.split('?')[0]);
  });
  const s = setup(S.createBoardClient({ fetchImpl, token: () => 'x' }));
  const until = async (what, cond) => { for (let i = 0; i < 400; i++) { if (cond()) return; await new Promise((r) => setTimeout(r, 5)); } assert.fail(`timed out: ${what}`); };
  const write = async (what) => { s.form().fire('submit'); await until(what, () => !s.form()); await new Promise((r) => setTimeout(r, 30)); };
  const read = () => readFileSync(boardFile, 'utf8');
  s.api.show({ project: 'demo', tab: 'board' }); s.api.setOpen(true);
  await until('board', () => s.byKey('item:DEM-001'));
  s.byId('mb-add-phase').click(); s.type('name', 'Upkeep'); await write('add-phase');
  s.byId('mb-add-item').click(); s.type('phase', '2'); s.type('title', 'Added here'); await write('add');
  assert.match(read(), /DEM-002 .* Added here/);
  s.press('phase:all'); s.press('item:DEM-001');
  const verb = async (name, values, expected) => {
    s.press(`verb:${name}`);
    for (const [k, v] of Object.entries(values)) s.type(k, v);
    await write(name);
    assert.match(read(), expected, name);
  };
  await verb('edit', { title: 'Renamed' }, /DEM-001 .* Renamed/);
  await verb('priority', { priority: 'urgent' }, /priority: urgent/);
  await verb('note', { text: 'noted' }, /notes: noted/);
  await verb('status', { status: 'BLOCKED' }, /status: BLOCKED/);
  await verb('move', { phase: '2' }, /## Phase 2[\s\S]*DEM-001/);
  await verb('follow-up', { title: 'Later' }, /parent: DEM-001/);
  s.press('item:DEM-001');
  await verb('done', { evidence: 'seen green' }, /seen green/);
  await verb('reopen', { reason: 'not yet' }, /reopened: not yet/);
  assert.match(read(), /\r\n/);

  writeFileSync(boardFile, read().replace('Renamed', 'Hand edited'));
  await s.tick(); await until('hand edit', () => /Hand edited/.test(s.byId('mb-info').textContent));

  s.press('verb:note'); s.type('text', 'second note');
  writeFileSync(boardFile, read().replace('Hand edited', 'Edited under you'));
  const before = read();
  s.form().fire('submit');
  await until('stale', () => /nothing was written/.test(s.form().textContent));
  assert.equal(read(), before);
  assert.equal(s.field('text').value, 'second note');
  await write('resubmit');
  assert.match(read(), /second note/);

  s.press('tab:missions'); await until('missions', () => s.byKey('m:M-001'));
  s.press('m:M-001'); await until('mission', () => s.byKey('verb:checkpoint'));
  assert.match(s.byId('mb-info').textContent, /Required agentsForger/);
  s.press('verb:checkpoint');
  for (const [k, v] of [['status', 'ACTIVE'], ['owner', 'chameleon'], ['next', 'carry on'], ['note', 'from the page'], ['blocker', 'a wait'], ['evidence', 'proof'], ['task:T-1', 'DONE']]) s.type(k, v);
  await write('checkpoint');
  for (const want of [/\*\*Status:\*\* ACTIVE/, /\*\*Owner:\*\* chameleon/, /carry on/, /from the page/, /a wait/, /proof/, /status: DONE/]) assert.match(readFileSync(missionFile, 'utf8'), want);
  s.press('verb:checkpoint'); s.field('clearBlockers').checked = true; await write('clear');
  assert.match(s.byId('mb-info').textContent, /Blockers \(0\)/);
  s.press('verb:checkpoint'); s.type('status', 'COMPLETED'); await write('complete');
  assert.match(s.byId('mb-info').textContent, /takes no more checkpoints/);
  s.api.setOpen(false);
});

test('source: no HTML sinks, no content storage; wired into the page and the styles use tokens', () => {
  const read = (f) => readFileSync(new URL(`../ops-room/${f}`, import.meta.url), 'utf8');
  const ui = read('mission-board-ui.js'), state = read('mission-board-state.js');
  for (const src of [ui, state]) assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|querySelector\(`/);
  assert.equal([...ui.matchAll(/setItem\(/g)].length, 1);
  assert.match(ui, /setItem\(STORE_KEY, JSON\.stringify\(\{ project: projectId, phase: phaseWanted \}\)\)/);
  assert.doesNotMatch(state, /localStorage/);
  assert.match(read('index.html'), /<div id="pj-board" class="pj-board"><\/div>/);
  assert.match(read('main.js'), /mountMissionBoard\(\$\('pj-board'\), \{/);
  assert.doesNotMatch(ui, /aria-modal|trapTab|'dialog'/, 'it is part of the page, not a dialog');
  const css = read('style.css'), css2 = css.slice(css.indexOf('/* mission board drawer'));
  assert.ok(css2.length > 500);
  assert.doesNotMatch(css2, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/);
  assert.doesNotMatch(css2, /font-size: (?:[0-9]|10|11)px/);
  assert.match(css2, /pointer: coarse/); assert.match(css2, /prefers-reduced-motion: reduce/); assert.match(css2, /min-width: 900px/);
});
