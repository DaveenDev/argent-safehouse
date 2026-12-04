// The Mission Board: a view of one project in dossier/projects (board.md and the mission files) read and written through the
// Wire's Mission Board routes, mounted inside a page. It is the project page's tabs (Overview, Mission Board, Missions,
// Activity); with deps.only = 'mission' it is the detail of one mission (the Missions page). The files stay authoritative:
// nothing here stores board or mission content (only the selected project and phase are remembered). Board and mission text
// is untrusted DATA: every node is built with createElement + textContent or .value, and nothing in that text starts an
// action.
// Polling: only while its page is shown and the browser tab visible, every 5 s. A poll redraws only the parts that changed,
// and an open form is never part of that: it is built when the boss opens it and keeps its text, focus and the rev it was
// opened on.
import { boardProgress, progressText, phaseText, runningMissions, projectNext, readNotes } from './project-pages-state.js';
import {
  STATUSES, PRIORITIES, MISSION_STATUSES, TASK_STATUSES, TEXT_MAX, POLL_MS, ALL_PHASES, MISSION_ID_RE, STALE_TEXT, UNKNOWN_WRITE_TEXT,
  words, tone, phasesOf, itemsOf, findItem, pickPhase, columnsFor, phaseProgress, warningsFor, sectionLines, agentsOf,
  taskField, boardRequest, checkpointRequest, boardConfirm, checkpointConfirm, createBoardClient,
} from './mission-board-state.js';
import { missionSteps, openEntries, openBlockers } from './report-state.js';
import { missionBriefing } from './mission-pages-state.js';

export const STORE_KEY = 'argent.mboard';     // { project, phase }: the boss's selection only
const STEP_MARK = { done: '✓', current: '●', blocked: '!', todo: '○' };
const TABS = [['overview', 'Overview'], ['board', 'Mission Board'], ['missions', 'Missions'], ['activity', 'Activity']];
const LAYOUTS = [['board', 'Board'], ['list', 'List']];
const CLOSED = ['COMPLETED', 'ABANDONED'];

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const button = (text, key, onClick, cls) => {
  const b = el('button', cls, text);
  b.type = 'button';
  if (key) b.dataset.key = key;
  if (onClick) b.addEventListener('click', onClick);
  return b;
};
const chip = (status, text = words(status)) => { const c = el('span', 'mb-chip', text); c.dataset.tone = tone(status); return c; };
const line = (text) => el('p', 'mb-empty', text);
// The ID with its slug beside it when the mission data carries one (a slug is lowercase words and dashes only).
const slugged = (m) => (/^[a-z0-9-]{1,40}$/.test(m.slug ?? '') ? `${m.id} (${m.slug})` : m.id);
const heading = (level, text) => el(`h${level}`, 'mb-h', text);
const block = (title, ...kids) => { const s = el('section', 'mb-section'); s.append(heading(4, title), ...kids); return s; };
const list = (items, cls = 'mb-lines') => { const ul = el('ul', cls); for (const t of items) ul.append(el('li', null, t)); return ul; };
const facts = (pairs) => {
  const dl = el('dl', 'mb-facts');
  for (const [k, v] of pairs) {
    const dd = el('dd');
    if (v && typeof v === 'object') dd.append(v); else dd.textContent = v == null || v === '' ? 'none' : String(v);
    dl.append(el('dt', null, k), dd);
  }
  return dl;
};
const walk = (n, out = []) => { for (const c of n.children ?? []) { out.push(c); walk(c, out); } return out; };

const memory = () => {
  try { return globalThis.localStorage ?? null; } catch { return null; }
};

/**
 * Mounts into `host`. `deps`: only ('mission'), prefix (id prefix, one per instance), onRoute({ project, tab }) when a
 * control inside moves to another tab, onItem(project, id) when the mission-only view links to a board item, onWrite()
 * after a write. Tests also pass { client, confirm, poll: { setTimer, clearTimer }, store, clock }.
 * Returns { isOpen, setOpen(on), show({ project, tab, item, mission }) -> false when the boss keeps an open form,
 * current() -> { project, tab } }.
 */
export function mountMissionBoard(host, deps = {}) {
  if (!host) return { isOpen: () => false, setOpen() {}, show: () => true, current: () => ({ project: null, tab: 'overview' }) };
  const only = deps.only === 'mission';
  const P = deps.prefix ?? 'mb';
  const client = deps.client ?? createBoardClient({ token: () => document.querySelector('meta[name="argent-boss"]')?.content ?? '' });
  const ask = deps.confirm ?? ((t) => window.confirm(t));
  const setTimer = deps.poll?.setTimer ?? ((f, ms) => setTimeout(f, ms));
  const clearTimer = deps.poll?.clearTimer ?? ((t) => clearTimeout(t));
  const store = deps.store === undefined ? memory() : deps.store;
  const clock = deps.clock ?? (() => new Date().toLocaleTimeString([], { hour12: false }));

  const saved = (() => { try { return JSON.parse(store?.getItem(STORE_KEY) ?? 'null') ?? {}; } catch { return {}; } })();
  let open = false, epoch = 0, running = null, timer = null, readAt = '';
  let projects = null, conn = null;                         // conn: why the last read of the list failed, or null
  let projectId = null;                                     // set by show(): the page decides which project
  let phaseWanted = null;
  let overview = null, overviewErr = null, board = null, boardErr = null, missions = null, missionsErr = null, mission = null, missionErr = null;
  let tab = only ? 'missions' : 'board', layout = 'board', itemSel = null, missionSel = null, logOpen = false, form = null, busy = false, said = '';
  const sigs = new Map();

  // ---- the frame (built once) ---------------------------------------------------------------------------------------
  const root = el('div', only ? 'mb-panel mb-only' : 'mb-panel');
  root.id = `${P}-panel`; root.hidden = true;
  root.setAttribute('role', 'region'); root.setAttribute('aria-label', only ? 'Mission detail' : 'Mission Board');

  const bar = el('div', 'mb-bar');
  const refreshBtn = button('Refresh', 'refresh'); refreshBtn.id = `${P}-refresh`;
  const stamp = el('small', 'mb-stamp');
  bar.append(refreshBtn, stamp);

  const banner = el('p', 'mb-banner'); banner.id = `${P}-banner`; banner.hidden = true;
  const result = el('p', 'mb-result'); result.id = `${P}-result`; result.hidden = true;
  const tabs = el('div', 'mb-tabs'); tabs.setAttribute('role', 'group'); tabs.setAttribute('aria-label', 'Project views');
  const tabButtons = TABS.map(([id, label]) => {
    const b = button(label, `tab:${id}`, () => showTab(id)); b.id = `${P}-tab-${id}`;
    tabs.append(b);
    return [id, b];
  });
  const phaseNav = el('nav', 'mb-phases'); phaseNav.id = `${P}-phases`; phaseNav.setAttribute('aria-label', 'Phases');
  const tools = el('div', 'mb-tools');
  const layouts = el('span', 'seg'); layouts.setAttribute('role', 'group'); layouts.setAttribute('aria-label', 'Board layout');
  const layoutButtons = LAYOUTS.map(([id, label]) => {
    const b = button(label, `layout:${id}`, () => { layout = id; render(); }); b.id = `${P}-layout-${id}`;
    layouts.append(b);
    return [id, b];
  });
  const addItemBtn = button('Add item', 'add', () => openForm('add', null, 'add')); addItemBtn.id = `${P}-add-item`;
  const addPhaseBtn = button('Add phase', 'add-phase', () => openForm('add-phase', null, 'add-phase')); addPhaseBtn.id = `${P}-add-phase`;
  tools.append(layouts, addItemBtn, addPhaseBtn);

  const body = el('div', 'mb-body');
  const main = el('div', 'mb-main'); main.id = `${P}-main`;
  const side = el('div', 'mb-side'); side.id = `${P}-side`;
  const formHost = el('div', 'mb-formhost'); formHost.id = `${P}-form`; formHost.hidden = true;
  const info = el('div', 'mb-info'); info.id = `${P}-info`;
  side.append(formHost, info);
  body.append(main, side);
  // One visually hidden live region outside the panel, so a result is announced even if the boss moved to another page.
  const live = el('div', 'sr-only'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
  root.append(bar, banner, tabs, result, phaseNav, tools, body);
  host.append(root);
  document.body.append(live);

  const say = (s) => { if (s !== said) { said = s; live.textContent = s; } };
  const showResult = (s) => { result.textContent = s; result.hidden = !s; if (s) { said = ''; say(s); } };
  const remember = () => { try { store?.setItem(STORE_KEY, JSON.stringify({ project: projectId, phase: phaseWanted })); } catch { /* private mode: fine */ } };
  const phaseSel = () => pickPhase(board, phaseWanted, overview?.currentPhase);
  const byKey = (key) => walk(root).find((n) => n.dataset?.key === key);

  // ---- reading ------------------------------------------------------------------------------------------------------
  const listed = () => !!projects?.some((p) => p.id === projectId);

  /** Forget what was read. keepSelection: the same project may come back at the next poll. */
  function dropProject(keepSelection = false) {
    overview = board = missions = mission = null;
    overviewErr = boardErr = missionsErr = missionErr = null;
    if (!keepSelection) itemSel = missionSel = null;
  }

  async function read(ep) {
    const pr = await client.projects();
    if (ep !== epoch) return;
    if (!pr.ok) { conn = pr; render(); say(pr.message); return; }
    conn = null;
    projects = Array.isArray(pr.data.projects) ? pr.data.projects : [];
    if (!listed()) {                                             // never silently another project
      if (form && !form.dirty()) closeForm(false);
      dropProject(true); readAt = clock(); render(); return;
    }
    const want = projectId, wantMission = missionSel;
    const noBoard = projects.find((p) => p.id === want).hasBoard === false;     // not asked for: it would only be a 404
    const [o, b, m, one] = await Promise.all([
      client.overview(want), noBoard ? { ok: false, kind: 'notfound', message: 'This project has no board.md.' } : client.board(want), client.missions(want),
      wantMission ? client.mission(want, wantMission) : null,
    ]);
    if (ep !== epoch) return;
    const lost = [o, b, m, one].find((r) => r && r.kind === 'unreachable');
    if (lost) { conn = lost; render(); say(lost.message); return; }
    overview = o.ok ? o.data : null; overviewErr = o.ok ? null : o;
    board = b.ok ? b.data : null; boardErr = b.ok ? null : b;
    missions = m.ok ? m.data : null; missionsErr = m.ok ? null : m;
    if (one && wantMission === missionSel) { mission = one.ok ? one.data : null; missionErr = one.ok ? null : one; }
    readAt = clock();
    render();
  }

  function load() {
    if (running) return running;
    const p = read(epoch).finally(() => { if (running === p) running = null; });
    running = p;
    return p;
  }
  /** Throw away any read in flight (it may be older than what we know) and read again. */
  const reload = () => { epoch++; running = null; return load(); };

  function schedule() {
    if (timer !== null) clearTimer(timer);
    timer = null;
    if (!open || document.hidden) return;
    timer = setTimer(() => { timer = null; if (open && !document.hidden) load().finally(schedule); }, POLL_MS);
  }

  // ---- redraw one region only when its data changed; keep focus (by data-key) and scroll ------------------------------
  function region(node, data, build) {
    const sig = JSON.stringify(data) ?? '';
    if (sigs.get(node) === sig) return;
    sigs.set(node, sig);
    const active = document.activeElement;
    const inside = !!active && active !== node && node.contains(active);
    const key = inside ? active.dataset?.key : null;
    const scrolls = new Map(walk(node).filter((n) => n.dataset?.scroll).map((n) => [n.dataset.scroll, [n.scrollTop, n.scrollLeft]]));
    const top = node.scrollTop;
    node.replaceChildren(...build());
    node.scrollTop = top;
    for (const n of walk(node)) {
      const at = n.dataset?.scroll ? scrolls.get(n.dataset.scroll) : null;
      if (at) [n.scrollTop, n.scrollLeft] = at;
    }
    if (inside) ((key && walk(node).find((n) => n.dataset?.key === key)) || refreshBtn).focus({ preventScroll: true });
  }

  // ---- navigation ---------------------------------------------------------------------------------------------------
  /** True when no typed text would be lost: no form, an untouched one, or the boss agrees to discard it. */
  function leaveForm() {
    if (!form) return true;
    if (busy) return false;
    if (form.dirty() && !ask('Discard what you typed in the open form? Nothing has been written.')) return false;
    closeForm(false);
    return true;
  }

  const moved = () => deps.onRoute?.({ project: projectId, tab });

  function showTab(id) {
    if (id === tab || !leaveForm()) return;
    tab = id; showResult('');
    render();
    moved();
  }

  function focusDetail() { walk(info).find((n) => n.dataset?.key === 'detail-h')?.focus(); }

  /** Show the item's phase when the phase filter would hide it. */
  function revealItem() {
    const it = itemSel ? findItem(board, itemSel) : null;
    if (it && phaseSel() !== ALL_PHASES && phaseSel() !== it.phase) { phaseWanted = it.phase; remember(); }
  }

  function selectItem(id) {
    if (form && form.target !== id && !leaveForm()) return;
    if (only) { deps.onItem?.(projectId, id); return; }
    const from = tab;
    tab = 'board';
    itemSel = id; revealItem(); showResult('');
    render(); focusDetail();
    if (from !== tab) moved();
  }

  function selectMission(id) {
    if (!MISSION_ID_RE.test(id)) return;
    if (form && form.target !== id && !leaveForm()) return;
    const from = tab;
    tab = 'missions'; showResult('');
    if (missionSel !== id) { missionSel = id; mission = null; missionErr = null; logOpen = false; render(); }
    else render();
    if (from !== tab) moved();
    reload().then(() => { if (missionSel === id) focusDetail(); });
  }

  function selectPhase(value) {
    phaseWanted = value; remember();
    render();
  }

  // ---- forms --------------------------------------------------------------------------------------------------------
  const opts = (values, none) => [...(none ? [['', none]] : []), ...values.map((v) => [v, words(v)])];
  const phaseOpts = (none) => [...(none ? [['', none]] : []), ...phasesOf(board).map((p) => [String(p.number), `Phase ${p.number}: ${p.name}`])];

  /** { title, submit, fields } for a form; built from what is on screen now. */
  function formSpec(kind, target) {
    const it = target ? findItem(board, target) : null;
    const text = (name, label, extra = {}) => ({ name, label, type: 'text', value: '', ...extra });
    const sel = (name, label, options, value = '') => ({ name, label, type: 'select', options, value });
    const on = target ? ` ${target}` : '';
    switch (kind) {
      case 'add-phase': return { title: 'Add a phase', submit: 'Add phase', fields: [text('name', 'Phase name')] };
      case 'add': {
        const here = phaseSel() === ALL_PHASES ? overview?.currentPhase?.number ?? phasesOf(board)[0]?.number : phaseSel();
        return { title: 'Add an item', submit: 'Add item', fields: [
          sel('phase', 'Phase', phaseOpts(), here === undefined ? '' : String(here)), text('title', 'Title'),
          sel('priority', 'Priority (optional)', opts(PRIORITIES, 'not set')), sel('status', 'Status (optional)', opts(STATUSES, 'default')),
          text('depends', 'Depends on (optional, IDs with commas)'), text('note', 'Note or evidence (optional)'),
        ] };
      }
      case 'edit': return { title: `Edit the title of${on}`, submit: 'Save title', fields: [text('title', 'Title', { value: it?.title ?? '' })] };
      case 'status': return { title: `Set the status of${on}`, submit: 'Set status', fields: [
        sel('status', 'New status', opts(STATUSES, 'choose a status')), text('evidence', 'Evidence (optional, only with DONE)'),
      ] };
      case 'done': return { title: `Mark${on} done`, submit: 'Mark done', fields: [text('evidence', 'Evidence (optional)', { hint: 'What shows it is done: tests, a browser check, a review.' })] };
      case 'reopen': return { title: `Reopen${on}`, submit: 'Reopen', fields: [text('reason', 'Reason (optional)')] };
      case 'priority': return { title: `Set the priority of${on}`, submit: 'Set priority', fields: [sel('priority', 'New priority', opts(PRIORITIES, 'choose a priority'))] };
      case 'move': return { title: `Move${on}`, submit: 'Move', fields: [
        sel('phase', 'New phase', phaseOpts('keep the phase')), text('index', 'Position in the phase (1 is first; empty is the end)', { inputmode: 'numeric' }),
      ] };
      case 'note': return { title: `Add a note to${on}`, submit: 'Add note', fields: [text('text', 'Note')] };
      case 'follow-up': return { title: `Add a follow-up to${on}`, submit: 'Add follow-up', fields: [text('title', 'Title'), sel('priority', 'Priority (optional)', opts(PRIORITIES, 'not set'))] };
      case 'checkpoint': {
        const m = mission;
        return { title: `Record a checkpoint on${on}`, submit: 'Record checkpoint', note: 'Only the fields you fill in are written.', fields: [
          sel('status', `Mission status (now ${words(m?.status ?? 'unknown')})`, opts(MISSION_STATUSES, 'no change')),
          text('owner', 'Owner', { hint: `Now: ${m?.owner ?? 'none'}` }), text('next', 'Next action (replaces the current one)'),
          text('note', 'Checkpoint note'), text('blocker', 'Add a blocker'),
          { name: 'clearBlockers', label: 'Clear the listed blockers', type: 'checkbox', value: false },
          ...(m?.tasks ?? []).map((t) => sel(taskField(t.id), `Task ${t.id} (now ${words(t.status)}): ${t.title}`, opts(TASK_STATUSES, 'no change'))),
          text('evidence', 'Evidence'),
        ] };
      }
      default: return null;
    }
  }

  const revFor = (kind) => (kind === 'checkpoint' ? mission?.rev : board?.rev);

  /** Builds the form's nodes. `kept` holds typed values to put back (after a stale answer). */
  function buildForm(state, kept = {}) {
    const spec = formSpec(state.kind, state.target);
    const node = el('form', 'mb-form'); node.noValidate = true;
    const h = el('h3', 'mb-h', spec.title); h.id = `${P}-form-h`; node.setAttribute('aria-labelledby', h.id);
    node.append(h);
    if (spec.note) node.append(el('p', 'mb-hint', spec.note));
    const inputs = new Map(), initial = new Map();
    const fields = [...spec.fields];
    // a typed value whose field is gone (a task removed by hand) stays visible, so nothing the boss chose vanishes silently
    for (const [name, value] of Object.entries(kept)) {
      if (value && !fields.some((f) => f.name === name)) fields.push({ name, label: `${name} (no longer in the file)`, type: 'select', options: [['', 'no change'], [value, words(value)]], value: '' });
    }
    fields.forEach((f, i) => {
      const id = `${P}-f-${f.name.replace(/[^A-Za-z0-9-]/g, '-')}-${i}`;
      const row = el('div', f.type === 'checkbox' ? 'mb-field check' : 'mb-field');
      const label = el('label', null, f.label); label.htmlFor = id;
      const input = el(f.type === 'select' ? 'select' : 'input');
      input.id = id; input.name = f.name; input.dataset.key = `field:${f.name}`;
      let value = Object.hasOwn(kept, f.name) ? kept[f.name] : f.value;
      if (f.type === 'select') {
        const options = [...f.options];
        if (value && !options.some(([v]) => v === value)) options.push([value, `${words(value)} (no longer listed)`]);
        for (const [v, t] of options) { const o = el('option', null, t); o.value = v; input.append(o); }
        input.value = value;
      } else if (f.type === 'checkbox') {
        input.type = 'checkbox'; input.checked = value === true;
      } else {
        input.type = 'text'; input.maxLength = TEXT_MAX; input.autocomplete = 'off'; input.value = value;
        if (f.inputmode) input.setAttribute('inputmode', f.inputmode);
      }
      if (f.type === 'checkbox') row.append(input, label); else row.append(label, input);
      if (f.hint) { const hint = el('small', 'mb-hint', f.hint); hint.id = `${id}-hint`; input.setAttribute('aria-describedby', hint.id); row.append(hint); }
      node.append(row);
      inputs.set(f.name, input);
      initial.set(f.name, f.value);
    });
    const msg = el('p', 'mb-formmsg'); msg.id = `${P}-form-msg`; msg.hidden = true;
    const actions = el('div', 'mb-actions');
    const submit = el('button', 'mb-submit', spec.submit); submit.type = 'submit'; submit.id = `${P}-submit`; submit.dataset.key = 'submit';
    const cancel = button('Cancel', 'cancel', () => { if (!busy) { closeForm(true); render(); } }); cancel.id = `${P}-cancel`;
    actions.append(submit, cancel);
    node.append(msg, actions);
    node.addEventListener('submit', (ev) => { ev.preventDefault(); send(); });
    const values = () => Object.fromEntries([...inputs].map(([name, n]) => [name, n.type === 'checkbox' ? n.checked : n.value]));
    Object.assign(state, {
      node, inputs, msg, submit, values, label: spec.submit,
      changed: () => Object.fromEntries(Object.entries(values()).filter(([name, v]) => v !== initial.get(name))),
      dirty: () => Object.entries(values()).some(([name, v]) => v !== initial.get(name)),
      focusFirst: () => [...inputs.values()][0]?.focus(),
    });
    formHost.replaceChildren(node);
    formHost.hidden = false;
  }

  function openForm(kind, target, openerKey) {
    if (busy || (form && !leaveForm())) return;
    const rev = revFor(kind);
    if (!rev) return;
    showResult('');
    form = { kind, target, project: projectId, rev, openerKey };    // rev: what the boss is looking at now
    buildForm(form);
    render();
    form.focusFirst();
  }

  function closeForm(returnFocus) {
    const was = form;
    form = null;
    formHost.replaceChildren(); formHost.hidden = true;
    if (returnFocus && was) (byKey(was.openerKey) ?? refreshBtn).focus();
  }

  const formError = (text) => { form.msg.textContent = text; form.msg.hidden = !text; if (text) { said = ''; say(text); } };

  function setBusy(on) {
    busy = on;
    if (!form) return;
    form.submit.textContent = on ? 'Writing…' : form.label;
    for (const [name, v] of [['aria-disabled', on], ['aria-busy', on]]) form.submit.setAttribute(name, String(v));
    for (const n of form.inputs.values()) n.readOnly = on;
  }

  async function send() {
    if (busy || !form) return;                                   // one write at a time: a second submit does nothing
    const f = form, values = f.values();
    const checkpoint = f.kind === 'checkpoint';
    if (f.project !== projectId) return;
    if (f.kind === 'status' && values.status !== 'DONE' && String(values.evidence).trim()) { formError('Evidence is only recorded with DONE. Choose DONE or clear the evidence.'); return; }
    const req = checkpoint ? checkpointRequest(values, { rev: f.rev }) : boardRequest(f.kind, values, { rev: f.rev, id: f.target });
    if (req.error) { formError(req.error); return; }
    const question = checkpoint ? checkpointConfirm(req.body, { mission: f.target, project: f.project })
      : boardConfirm(req.body, { item: findItem(board, f.target), project: f.project });
    if (question && !ask(question)) { formError('Not sent. Nothing was written.'); return; }
    formError('');
    const before = new Set(itemsOf(board).map((it) => it.id)), phasesBefore = new Set(phasesOf(board).map((p) => p.number));
    setBusy(true);
    const r = checkpoint ? await client.postCheckpoint(f.project, f.target, req.body) : await client.postBoard(f.project, req.body);
    epoch++; running = null;                                     // any read in flight may be older than this answer
    if (!r.ok) {
      await load();                                              // stay busy until the file has been read again
      setBusy(false);
      if (form !== f) { showResult(r.message); return; }
      if (r.kind === 'stale') {
        const rev = conn ? null : revFor(f.kind);
        if (rev && (!checkpoint || mission?.id === f.target)) {
          const at = document.activeElement?.dataset?.key;
          f.rev = rev;                                           // the boss now looks at the new content
          buildForm(f, f.changed());                             // typed text stays; untouched fields show the new content
          (byKey(at) ?? f.submit).focus();
        }
        formError(STALE_TEXT);
      } else formError(r.kind === 'unreachable' ? UNKNOWN_WRITE_TEXT : r.message);
      render();
      return;
    }
    setBusy(false);
    const same = form === f;
    if (f.project === projectId) {
      if (checkpoint) { if (missionSel === f.target) { mission = r.data; missionErr = null; } }
      else {
        board = r.data; boardErr = null;
        const added = itemsOf(board).find((it) => !before.has(it.id));
        const phase = phasesOf(board).find((p) => !phasesBefore.has(p.number));
        if (added && same) { itemSel = added.id; if (phaseSel() !== ALL_PHASES) phaseWanted = added.phase; remember(); }
        if (phase && same && f.kind === 'add-phase') { phaseWanted = phase.number; remember(); }
      }
    }
    const done = checkpoint ? `Checkpoint recorded on ${f.target}.` : `Written to board.md: ${r.data.message ?? f.kind}.`;
    if (same) closeForm(false);
    render();
    showResult(done);
    if (same && open) (byKey(f.openerKey) ?? walk(info).find((n) => n.dataset?.key === 'detail-h') ?? refreshBtn).focus();
    deps.onWrite?.();
    await load();
  }

  // ---- views --------------------------------------------------------------------------------------------------------
  const errorLine = (e) => el('p', 'mb-error', e.message);
  const goItem = (id, key) => button(id, key, () => selectItem(id), 'mb-link');
  const goMission = (id, key, text = `Open mission ${id}`) => button(text, key, () => selectMission(id), 'mb-link');
  const progressBar = (done, total, what) => {
    const wrap = el('span', 'mb-progress');
    const p = el('progress'); p.max = Math.max(total, 1); p.value = done; p.setAttribute('aria-label', `${what}: ${done} of ${total} done`);
    wrap.append(p, el('span', null, `${done}/${total} done`));
    return wrap;
  };

  function itemCard(it, showPhase) {
    const li = el('li');
    const b = button(null, `item:${it.id}`, () => selectItem(it.id), 'mb-card');
    if (it.id === itemSel) b.setAttribute('aria-current', 'true');
    const top = el('span', 'mb-card-top');
    top.append(el('b', 'mb-id', it.id));
    if (it.priority) top.append(el('span', 'mb-prio', `${it.priority} priority`));
    b.append(top, el('span', 'mb-card-title', it.title || '(no title)'));
    const meta = [showPhase ? `Phase ${it.phase}` : '', it.mission ?? '', it.parent ? `follows ${it.parent}` : '', it.depends_on?.length ? `needs ${it.depends_on.join(', ')}` : ''].filter(Boolean).join(' · ');
    if (meta) b.append(el('span', 'mb-meta', meta));
    li.append(b);
    return li;
  }

  function boardPane() {
    if (boardErr) return [errorLine(boardErr)];
    if (!board) return [line('Loading the board…')];
    const out = [];
    if (board.warnings?.length) {
      const w = el('section', 'mb-warnings'); w.setAttribute('aria-label', 'Board warnings');
      w.append(heading(3, `Board warnings (${board.warnings.length})`), list(board.warnings));
      out.push(w);
    }
    if (!phasesOf(board).length) { out.push(line('This board has no phases yet. Add a phase to start.')); return out; }
    const sel = phaseSel();
    if (layout === 'list') {
      for (const p of phasesOf(board).filter((x) => sel === ALL_PHASES || x.number === sel)) out.push(phaseList(p));
      return out;
    }
    const cols = el('div', 'mb-cols'); cols.dataset.scroll = 'cols';
    for (const col of columnsFor(board, sel)) {
      const sec = el('section', col.items.length ? 'mb-col' : 'mb-col vacant'); sec.setAttribute('aria-label', `${words(col.status)}, ${col.items.length}`);
      const h = el('h3', null, words(col.status)); h.append(el('span', 'count', String(col.items.length)));
      const ul = el('ul', 'mb-list'); ul.dataset.scroll = `col:${col.status}`;
      for (const it of col.items) ul.append(itemCard(it, sel === ALL_PHASES));
      if (!col.items.length) ul.append(el('li', 'mb-empty', 'Nothing here'));
      sec.append(h, ul);
      cols.append(sec);
    }
    out.push(cols);
    return out;
  }

  /** The List layout of one phase: board order, every status, a link to the parent item beside its row. */
  function phaseList(p) {
    const { done, total } = phaseProgress(p);
    const sec = el('section', 'mb-section');
    sec.append(heading(3, `Phase ${p.number}: ${p.name} (${done}/${total} done)`));
    const ul = el('ul', 'mb-rows');
    for (const it of p.items ?? []) {
      const li = itemCard(it, false);
      li.className = it.parent ? 'mb-row child' : 'mb-row';
      li.children[0].append(chip(it.status));
      if (it.parent && findItem(board, it.parent)) {
        const up = goItem(it.parent, `up:${it.id}`);
        up.textContent = `Parent ${it.parent}`;
        up.setAttribute('aria-label', `Open ${it.parent}, the parent of ${it.id}`);
        li.append(up);
      }
      ul.append(li);
    }
    sec.append(p.items?.length ? ul : line('No items in this phase.'));
    return sec;
  }

  /** What the Wire says it skipped or could not read, or nothing. */
  function notesBlock(notes) {
    if (!notes.length) return [];
    const s = el('section', 'mb-warnings'); s.setAttribute('aria-label', 'Skipped or unreadable files');
    s.append(heading(3, `Skipped or unreadable files (${notes.length})`), list(notes));
    return [s];
  }

  function overviewPane() {
    if (overviewErr) return [errorLine(overviewErr)];
    if (!overview) return [line('Loading the overview…')];
    const p = overview.project ?? {};
    const progress = boardProgress(overview.counts);
    const phase = phaseText(overview.currentPhase);

    const bars = el('div', 'mb-section');
    if (progress) {
      const bar = el('progress', 'rp-progress');
      bar.max = progress.total; bar.value = progress.done;
      bar.setAttribute('aria-label', `Board items: ${progressText(progress)}`);
      bars.append(bar);
    }
    bars.append(line(progressText(progress)));

    const active = el('ul', 'mb-lines');
    runningMissions(missions?.missions).forEach((m) => {
      const li = el('li');
      li.append(goMission(m.id, `ov:m:${m.id}`, m.id), el('span', 'mb-text', ` ${m.title}`), chip(m.status));
      active.append(li);
    });
    const held = openBlockers(overview.blockers);
    const blockers = blockerList(held, 'ovb');

    const next = projectNext(missions?.missions, itemsOf(board));
    const nextList = el('ul', 'mb-lines');
    next.lines.forEach((n, i) => {
      const li = el('li');
      li.append(next.source === 'board' ? goItem(n.id, `ov:next:${i}`) : goMission(n.id, `ov:next:${i}`, n.id), el('span', 'mb-text', ` ${n.text}`));
      nextList.append(li);
    });
    const counts = Object.entries(overview.counts ?? {}).map(([k, v]) => `${words(k)} ${v}`).join(', ');

    return [
      ...notesBlock(readNotes(overview)),
      block('Purpose', p.purpose ? el('p', 'mb-text', p.purpose) : line('project.md states no purpose.')),
      block('Progress', bars),
      block('Current phase', phase ? el('p', 'mb-text', phase) : line('The board has no open phase.')),
      block('Active mission', !missions ? (missionsErr ? errorLine(missionsErr) : line('Loading the missions…')) : active.children.length ? active : line('No mission is ACTIVE or VERIFYING.')),
      block(`Blocked (${held.length})`, held.length ? blockers : line('Nothing is recorded as blocked.')),
      block('Next', next.lines.length ? nextList : line('No next action is written down, and no board item is READY.'),
        ...(next.source === 'board' ? [line('No open mission states a next action; these board items are READY.')] : [])),
      block('Project file', facts([['Status', p.status], ['Updated', p.updated], ['Current phase (project.md)', p.currentPhase], ['Current mission (project.md)', p.currentMission], ['Board', counts]])),
    ];
  }

  function blockerList(items, prefix) {
    const ul = el('ul', 'mb-lines');
    (items ?? []).forEach((b, i) => {
      const li = el('li', 'mb-blocker');
      const key = `${prefix}:${i}:${b.id}`;
      const go = b.source === 'mission' ? goMission(b.id, key, b.id) : goItem(b.id, key);
      li.append(go, el('b', null, ` ${b.title}`), el('span', 'mb-text', b.text || 'No reason is written down.'));
      ul.append(li);
    });
    return ul;
  }

  function itemPane() {
    if (!itemSel) return [line('Select an item to see its details and change it.')];
    const it = findItem(board, itemSel);
    const h = el('h3', 'mb-detail-h', it ? `${it.id} ${it.title}` : itemSel); h.tabIndex = -1; h.dataset.key = 'detail-h';
    if (!it) return [h, line(`${itemSel} is not on this board any more.`)];
    const state = el('p', 'mb-meta'); state.append(chip(it.status));
    const act = el('div', 'mb-actions'); act.setAttribute('role', 'group'); act.setAttribute('aria-label', `Change ${it.id}`);
    const ended = it.status === 'DONE' || it.status === 'CANCELLED';
    const verbs = [
      it.status !== 'DONE' ? ['done', 'Mark done'] : null, ended ? ['reopen', 'Reopen'] : null, ['status', 'Set status'], ['priority', 'Set priority'],
      ['edit', 'Edit title'], ['move', 'Move'], ['note', 'Add note'], ['follow-up', 'Add follow-up'],
    ].filter(Boolean);
    for (const [verb, label] of verbs) {
      const b = button(label, `verb:${verb}`, () => openForm(verb, it.id, `verb:${verb}`)); b.id = `${P}-verb-${verb}`;
      act.append(b);
    }
    let deps = null;
    if (it.depends_on?.length) {
      deps = el('span', 'mb-links');
      for (const d of it.depends_on) {
        const other = findItem(board, d);
        if (other) deps.append(goItem(d, `dep:${d}`), el('span', 'mb-meta', words(other.status)));
        else deps.append(el('span', null, `${d} (not on this board)`));
      }
    }
    const parent = it.parent && findItem(board, it.parent) ? goItem(it.parent, `parent:${it.parent}`) : it.parent;
    const hasMission = it.mission && MISSION_ID_RE.test(it.mission);
    const known = hasMission ? missions?.missions?.find((m) => m.id === it.mission) : null;
    const link = hasMission ? goMission(it.mission, `mission:${it.mission}`) : it.mission;
    const out = [h, state, act, facts([
      ['Phase', `${it.phase}: ${it.phaseName}`], ['Priority', it.priority ?? 'not set (normal)'], ['Depends on', deps], ['Parent', parent], ['Mission', link],
    ])];
    if (known) {
      const p = el('p', 'mb-meta'); p.append(chip(known.status ?? 'unknown'), progressBar(known.progress?.done ?? 0, known.progress?.total ?? 0, `${known.id} tasks`));
      out.push(p);
    }
    out.push(block('Notes', it.notes ? el('p', 'mb-text', it.notes) : line('No notes.')));
    const warnings = warningsFor(board, it.id);
    if (warnings.length) out.push(block('Board warnings for this item', list(warnings, 'mb-lines mb-warnlist')));
    return out;
  }

  function missionsPane() {
    if (missionsErr) return [errorLine(missionsErr)];
    if (!missions) return [line('Loading the missions…')];
    const out = [...notesBlock(readNotes(missions))];
    if (!missions.missions?.length) { out.push(line('This project has no missions.')); return out; }
    const ul = el('ul', 'mb-missions');
    for (const m of [...missions.missions].reverse()) {
      const li = el('li');
      const b = button(null, `m:${m.id}`, () => selectMission(m.id), 'mb-card');
      if (m.id === missionSel) b.setAttribute('aria-current', 'true');
      const top = el('span', 'mb-card-top');
      top.append(el('b', 'mb-id', slugged(m)), chip(m.status ?? 'unknown'));
      b.append(top, el('span', 'mb-card-title', m.title || '(no title)'), el('span', 'mb-meta', `Owner: ${m.owner ?? 'none'}`),
        progressBar(m.progress?.done ?? 0, m.progress?.total ?? 0, `${m.id} tasks`));
      const stuck = CLOSED.includes(m.status) ? 0 : openEntries(m.blockers).length;
      if (stuck) b.append(el('span', 'mb-blocked', `${stuck} blocker${stuck === 1 ? '' : 's'}`));
      if (m.nextAction?.length) b.append(el('span', 'mb-meta', `Next: ${m.nextAction.join(' ').replace(/^[-*]\s+/, '')}`));
      li.append(b);
      ul.append(li);
    }
    out.push(ul);
    return out;
  }

  function missionPane() {
    if (!missionSel) return [line('Select a mission to see its tasks, agents, blockers and checkpoints.')];
    if (missionErr) return [errorLine(missionErr)];
    if (!mission) return [line(`Loading ${missionSel}…`)];
    const m = mission;
    const h = el('h3', 'mb-detail-h', `${slugged(m)} ${m.title}`); h.tabIndex = -1; h.dataset.key = 'detail-h';
    // Order (spec section 13): objective, briefing, progress and task steps, current work, blockers, next action; the
    // checkpoint log, the rawest part of the file, comes last and closed.
    const state = el('p', 'mb-meta'); state.append(chip(m.status ?? 'unknown'));
    state.append((m.progress?.total ?? 0) > 0 ? progressBar(m.progress.done ?? 0, m.progress.total, `${m.id} tasks`) : el('span', null, 'No tasks in the mission file, so no progress figure.'));
    const out = [h, state];
    if (CLOSED.includes(m.status)) out.push(el('p', 'mb-hint', `This mission is ${m.status} and takes no more checkpoints.`));
    const links = el('span', 'mb-links');
    for (const id of m.boardItems ?? []) links.append(findItem(board, id) ? goItem(id, `bi:${id}`) : el('span', null, id));
    const boardPhases = [...new Set((m.boardItems ?? []).map((id) => findItem(board, id)).filter(Boolean).map((it) => `${it.phase}: ${it.phaseName}`))];
    out.push(facts([['Project', m.project], ['Board phase', boardPhases.join(', ')], ['Current phase', m.currentPhase], ['Board items', m.boardItems?.length ? links : null], ['Updated', m.updated]]));
    const lines = (name, empty) => { const l = sectionLines(m, name); return l.length ? list(l) : line(empty); };
    out.push(block('Objective', lines('Objective', 'None written.')));
    out.push(block('Handler briefing', facts(missionBriefing(m).map((b) => [b.label, list(b.lines)]))));

    const tasks = el('ul', 'mb-tasks');
    for (const s of missionSteps(m.tasks, m.currentTask)) {
      const t = m.tasks.find((x) => x.id === s.id);
      const li = el('li', `mb-step ${s.mark}`);
      if (s.current) li.setAttribute('aria-current', 'step');
      const mark = el('span', 'mb-mark', STEP_MARK[s.mark]); mark.setAttribute('aria-hidden', 'true');
      const top = el('span', 'mb-card-top'); top.append(mark, el('b', 'mb-id', t.id), chip(t.status));
      li.append(top, el('span', 'mb-text', t.title));
      const meta = [t.owner ? `owner ${t.owner}` : 'no owner', t.depends_on?.length ? `needs ${t.depends_on.join(', ')}` : '', s.current ? 'current task' : ''].filter(Boolean).join(' · ');
      li.append(el('span', 'mb-meta', meta));
      tasks.append(li);
    }
    out.push(block('Tasks', m.tasks?.length ? tasks : line('No tasks.')));

    const current = (m.tasks ?? []).find((t) => t.id === m.currentTask);
    const work = current ? `${current.id} (${words(current.status)}${current.owner ? `, ${current.owner}` : ''}): ${current.title}` : m.currentTask;
    out.push(block('Current work', work ? el('p', 'mb-text', work) : line('No current task is written down.')));
    const blockers = openEntries(m.sections?.Blockers);
    const blockerBlock = block(`Blockers (${blockers.length})`, blockers.length ? list(blockers) : line('No blockers.'));
    if (blockers.length) blockerBlock.className = 'mb-section blocked';
    out.push(blockerBlock, block('Next action', lines('Next action', 'No next action is written down.')));
    if (!CLOSED.includes(m.status)) {
      const act = el('div', 'mb-actions');
      const b = button('Record checkpoint', 'verb:checkpoint', () => openForm('checkpoint', m.id, 'verb:checkpoint')); b.id = `${P}-verb-checkpoint`;
      act.append(b);
      out.push(act);
    }
    out.push(block('Last checkpoint', lines('Last checkpoint', 'No checkpoint yet.')));

    const agents = agentsOf(m);
    out.push(block('Agents', facts([
      ['Mission owner', agents.owner],
      ['Task owners', agents.tasks.length ? list(agents.tasks.map((a) => `${a.name}: ${a.ids.join(', ')}`)) : null],
      ['Required agents', agents.required.length ? list(agents.required) : null],
    ])));
    out.push(block('Evidence', lines('Evidence', 'None yet.')));

    const log = sectionLines(m, 'Checkpoint log').reverse();
    const details = el('details', 'mb-log'); details.open = logOpen;
    const summary = el('summary', null, `Checkpoint log, newest first (${log.length})`); summary.dataset.key = 'log';
    details.append(summary, log.length ? list(log) : line('Empty.'));
    details.addEventListener('toggle', () => { logOpen = details.open; });
    out.push(details);
    if (m.warnings?.length) out.push(block('Mission file warnings', list(m.warnings, 'mb-lines mb-warnlist')));
    // On a wide mission page these sit side by side (style.css): the head across, then the work, then the blockers and
    // what follows them. The reading and tab order stay the order above.
    const group = (cls, kids) => { const g = el('div', cls); g.append(...kids); return g; };
    const work1 = out.findIndex((n) => n.className === 'mb-section'), work2 = out.indexOf(blockerBlock);
    return [group('mb-mhead', out.slice(0, work1)), group('mb-mcol', out.slice(work1, work2)), group('mb-mcol', out.slice(work2))];
  }

  function activityPane() {
    if (overviewErr) return [errorLine(overviewErr)];
    if (!overview) return [line('Loading…')];
    const o = overview;
    const held = openBlockers(o.blockers);
    const blockers = blockerList(held, 'ob');
    const activity = el('ol', 'mb-lines');
    (o.activity ?? []).forEach((a, i) => {
      const li = el('li');
      li.append(el('time', 'mb-meta', a.at), goMission(a.mission, `act:${i}:${a.mission}`, a.mission), el('span', 'mb-text', a.text));
      activity.append(li);
    });
    const counts = Object.entries(o.counts ?? {}).map(([k, v]) => `${words(k)} ${v}`).join(', ');
    const p = o.project ?? {};
    return [
      ...notesBlock(readNotes(o)),
      block(`Blockers (${held.length})`, held.length ? blockers : line('Nothing is blocked.')),
      block('Recent activity', o.activity?.length ? activity : line('No checkpoints with a date yet.')),
      block('Project', facts([['Status', p.status], ['Updated', p.updated], ['Purpose', p.purpose], ['Current phase', p.currentPhase], ['Current mission', p.currentMission], ['Board', counts]])),
    ];
  }

  function phaseButtons() {
    const sel = phaseSel();
    const make = (value, label, spoken) => {
      const b = button(label, `phase:${value}`, () => selectPhase(value));
      b.setAttribute('aria-pressed', String(sel === value));
      if (spoken) b.setAttribute('aria-label', spoken);
      return b;
    };
    return [make(ALL_PHASES, 'All phases'), ...phasesOf(board).map((p) => {
      const { done, total } = phaseProgress(p);
      return make(p.number, `${p.number}. ${p.name} (${done}/${total})`, `Phase ${p.number}: ${p.name}, ${done} of ${total} done`);
    })];
  }

  function render() {
    stamp.textContent = readAt ? `Read at ${readAt}` : '';
    const bannerText = conn ? conn.message : '';
    if (banner.textContent !== bannerText) banner.textContent = bannerText;
    banner.hidden = !bannerText;

    const ready = !!projectId && listed();
    tabs.hidden = !ready || only;
    const blocked = openBlockers(overview?.blockers).length;
    for (const [id, b] of tabButtons) {
      b.setAttribute('aria-pressed', String(tab === id));
      const label = TABS.find((t) => t[0] === id)[1];
      const text = id === 'activity' && blocked ? `${label} (${blocked} blocked)` : label;
      if (b.textContent !== text) b.textContent = text;
    }
    phaseNav.hidden = !ready || tab !== 'board' || !phasesOf(board).length;
    region(phaseNav, [phaseSel(), phasesOf(board).map((p) => [p.number, p.name, phaseProgress(p)])], phaseButtons);
    tools.hidden = !ready || tab !== 'board' || !board;
    addItemBtn.hidden = !phasesOf(board).length;
    for (const [id, b] of layoutButtons) b.setAttribute('aria-pressed', String(layout === id));

    main.hidden = only && ready;
    if (!ready) {
      const none = () => (conn ? 'Nothing could be read yet.' : !projects ? 'Loading projects…' : `No project folder named ${projectId ?? '(none)'} is in dossier/projects.`);
      region(main, ['none', projects, !!conn, projectId], () => [line(none())]);
    } else if (only) region(main, ['only'], () => []);
    else if (tab === 'overview') region(main, ['overview', overview, overviewErr, missions, missionsErr, board && itemsOf(board).map((i) => [i.id, i.status, i.title])], overviewPane);
    else if (tab === 'board') region(main, ['board', layout, board, boardErr, phaseSel(), itemSel], boardPane);
    else if (tab === 'missions') region(main, ['missions', missions, missionsErr, missionSel], missionsPane);
    else region(main, ['activity', overview, overviewErr], activityPane);

    const detail = ready && (tab === 'board' || tab === 'missions');
    info.hidden = !detail;
    if (!detail) region(info, ['off'], () => []);
    else if (tab === 'board') region(info, ['item', itemSel, findItem(board, itemSel), board?.warnings, board && itemsOf(board).map((i) => [i.id, i.status]), missions], itemPane);
    else region(info, ['mission', missionSel, mission, missionErr, board && itemsOf(board).map((i) => i.id)], missionPane);
    side.hidden = !detail && !form;
    body.className = side.hidden || only ? 'mb-body wide' : tab === 'board' ? 'mb-body board' : 'mb-body';
  }

  // ---- shown, hidden, and what is shown -----------------------------------------------------------------------------
  /** The page calls this when it is shown or left. An open form and its text are kept while it is hidden. */
  function setOpen(on) {
    if (on === open) return;
    open = on; root.hidden = !on;
    if (on) {
      render();
      reload().finally(schedule);
    } else {
      schedule();                                    // open is false now: this only stops the timer
      showResult('');
    }
  }

  /** Show a project (and a tab, item or mission of it). false: the boss keeps the open form, nothing changed. */
  function show({ project = projectId, tab: wantTab, item, mission: wantMission } = {}) {
    const newProject = project !== projectId;
    const nextTab = only ? 'missions' : wantTab ?? (newProject ? 'overview' : tab);
    const otherTarget = (item !== undefined && item !== itemSel) || (wantMission !== undefined && wantMission !== missionSel);
    if (!newProject && nextTab === tab && !otherTarget) return true;
    if (!leaveForm()) return false;
    if (newProject) {
      dropProject(); projectId = project; logOpen = false;
      phaseWanted = saved.project === project && (saved.phase === ALL_PHASES || Number.isInteger(saved.phase)) ? saved.phase : null;
    }
    tab = nextTab;
    if (item !== undefined) { itemSel = item; if (item && board) phaseWanted = findItem(board, item)?.phase ?? phaseWanted; }
    if (wantMission !== undefined && wantMission !== missionSel) {
      missionSel = wantMission && MISSION_ID_RE.test(wantMission) ? wantMission : null;
      mission = null; missionErr = null; logOpen = false;
    }
    if (projectId) remember();
    showResult('');
    render();
    if (open) reload().then(() => { if (item && itemSel === item) { revealItem(); render(); focusDetail(); } }).finally(schedule);
    return true;
  }

  refreshBtn.addEventListener('click', () => { reload().finally(schedule); });
  document.addEventListener('visibilitychange', () => {
    if (open && !document.hidden) load().finally(schedule);
    else schedule();                                 // hidden or closed: stops the timer
  });
  return { isOpen: () => open, setOpen, show, current: () => ({ project: projectId, tab }) };
}
