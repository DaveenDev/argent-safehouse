// Console panel: the Handler's real Claude Code TUI (Chat tab, right panel) and PowerShell shells
// (Terminal panel, under the stage), rendered with xterm.js.
// The Wire owns the pseudo-terminals; this file is only the view. API calls live in console-api.js.
// xterm is vendored (vendor/xterm/) and loaded with plain <script> tags the first time a terminal is needed,
// so the 3D room's startup is untouched. Server-provided strings (cwd, errors) only ever go through textContent.
import { WireRestartedError } from './console-api.js';
import { mountBar } from './console-bar.js';
import { mountIssuesTray } from './issues-tray.js';
import { mountLoginNotice } from './login-notice-ui.js';
import { flag, pickActiveShell, wantedViews, toRgba, wireStopped, exitedTabs, removedTabs, isPasteKey, carriedKeys } from './side-state.js';
import { projectName, canStart, issueBadges, projectBarState, resumeEntries } from './projects-state.js';
import { stackTabs, pickActive, afterClose, stackOrder, parseClosed, closedKey } from './session-stack.js';
import { trapTab } from './dialog.js';
import { mountNewSession } from './new-session.js';
import { createTodoSync } from './todo-sync.js';
import { handlerOrder } from './todo-state.js';
import { electLeader } from './todo-leader.js';

const LS_OPEN = 'argent.console.open';      // the Terminal panel (shells) is shown
const LS_H = 'argent.console.h';
const LS_SEL = 'argent.console.project';    // the selected project tab in the Comms Hub
const LS_CLOSED = 'argent.console.closed';  // session tabs the boss closed (ARG-083): hidden, never stopped
const MIN_H = 120, DEFAULT_H = 280, MAX_FRAC = 0.8, SHEET_MQ = '(max-width: 767px)';
const MAX_SHELLS = 4;               // the Wire enforces it too; this only disables the + button
const POLL_MS = 5000;
const CAP_MSG = '4 projects are running: stop one first';
const INPUT_CHUNK = 30000;          // below the Wire's 64K cap

// ── state shared with the prompt bar (Task 5) and main.js ──
const listeners = new Set();
let current = null;
/** Subscribe to { enabled, running, waiting, session, sessions, selected, projects: [{ id, folder }] (every running Handler's folder) } (the selected project's Handler; `sessions`: every running project's). Called at once and on every change. */
export function onState(cb) {
  listeners.add(cb);
  if (current) cb(current.state());
  return () => listeners.delete(cb);
}
/** The empty <form id="console-bar"> under the Handler terminal (Chat tab). */
export function getBarMount() { return document.getElementById('console-bar'); }

const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode: fine */ } };
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const isCtrlBackquote = (ev) => ev.ctrlKey && !ev.metaKey && !ev.altKey && (ev.key === '`' || ev.code === 'Backquote');

/** Load xterm once, with plain tags from our own origin. No CDN. */
let xtermLoading = null;
function loadXterm(doc) {
  if (globalThis.Terminal && globalThis.FitAddon?.FitAddon) return Promise.resolve();
  xtermLoading ??= (async () => {
    const link = doc.createElement('link');
    link.rel = 'stylesheet'; link.href = 'vendor/xterm/xterm.css';
    doc.head.append(link);
    for (const src of ['vendor/xterm/xterm.js', 'vendor/xterm/addon-fit.js']) {
      await new Promise((ok, fail) => {
        const s = doc.createElement('script');
        s.src = src; s.onload = ok; s.onerror = () => fail(new Error(`could not load ${src}`));
        doc.head.append(s);
      });
    }
    if (!globalThis.Terminal || !globalThis.FitAddon?.FitAddon) throw new Error('xterm did not initialise');
  })().catch((err) => { xtermLoading = null; throw err; });
  return xtermLoading;
}

/**
 * @param side  the right panel (side-panel.js): { current(), select(tab), onChange(cb) }.
 *              The Handler terminal lives in its Chat tab and streams only while that tab is selected.
 * @param busy  (session) => boolean: that Handler or its operatives are working (main.js knows the office); asked before stopping a project
 * @param onIssueAction the Issues tray / Handler bar callback (see mountIssuesTray's onAction): main.js uses it for the Tactical room's reports
 */
export function initConsolePanel({ api, root, agents = () => [], side, todo: todoApi, onIssueAction, busy = () => false } = {}) {
  const doc = root.ownerDocument;
  const $ = (id) => doc.getElementById(id);
  const els = {
    grip: root.querySelector('.console-grip'), tabs: $('console-tabs'), host: $('console-host'),
    empty: $('console-empty'), newShell: $('console-newshell'), plus: $('console-plus'), closeShell: $('console-closeshell'), close: $('console-close'),
    banner: $('console-banner'), bannerText: $('console-banner').querySelector('span'), reload: $('console-banner').querySelector('button'),
    toast: $('console-toast'), bar: $('console-bar'),
    btn: $('term-toggle'), stop: $('console-stop'), reason: $('console-reason'),
    chat: $('pane-chat'), chatHost: $('chat-host'), chatOff: $('chat-off'), chatDot: $('chat-dot'), chatNote: $('chat-note'),
    chatStart: $('chat-start'), chatMenu: $('chat-menu-btn'), tabDot: $('chat-tab-dot'), tabSr: $('chat-tab-sr'),
    chatHead: $('chat-head'), chatTitle: $('chat-title'),
    projRow: $('proj-row'), switcher: $('project-switcher'), projCount: $('project-count'), addBtn: $('add-project'),
    addMenu: $('add-project-menu'), addPanel: $('add-project-panel'), projEmpty: $('project-empty'),
    stack: $('session-stack'), stackMain: $('session-main'), stackEmpty: $('stack-empty'),
    addClosed: $('add-project-menu').querySelector('[data-act="closed"]'),
  };
  const sheetMq = matchMedia(SHEET_MQ);

  let enabled = false, known = false, restored = false, termOpen = false, dead = false;     // dead: the Wire restarted or stopped
  let tabs = [], tabsKey = '';
  let projects = [];                // the Wire's per-project rows: { tab, project, session?, waiting }
  let selected = lsGet(LS_SEL) || null;   // the active session tab in the Comms Hub (kept across reloads; never started by a reload)
  // Stacked session tabs (ARG-083, rules in session-stack.js): which Handler tabs show as tabs. Closing one only hides it.
  let closedTabs = parseClosed(lsGet(LS_CLOSED));   // remembered across reloads, keyed by project folder (closedKey)
  let openedTabs = [];              // opened in this page load (+ Add, Resume, Closed tabs, a running Handler)
  let openTabs = [];                // what the stack shows, in Wire order
  let selectedKey = '';             // what onSelect last heard: "<tab>|<session>"
  const seen = new Set();           // project tabs whose terminal has printed something since they started (until then: "starting…")
  let addMode = null;               // what the Add project panel shows: null | 'new' | 'resume'
  let focusEpoch = 0;               // bumped by cancelTerminalFocus(): a terminal focus asked before that is dropped when its async work ends
  let addAsked = 0;                 // focusEpoch when the New session pop-up asked for its folder
  let active = null;                // the shell tab on screen in the Terminal panel (null: no shells)
  let height = Number(lsGet(LS_H)) || DEFAULT_H;
  let pollTimer = null, toastTimer = null, stateKey = '', xtermOk = false, xtermFailed = false;
  const views = new Map();          // tab id -> { id, term, fit, el, source, timer, backoff, gen, on, pending, sending, sent }
  let menu = null, menuTab = null;  // the Handler menu and the project tab it was opened for
  let bar = null;                   // the prompt bar (console-bar.js), mounted once the panel is wired
  let issues = null;                // the Issues tray (issues-tray.js), mounted with the bar
  let todoSync = null;              // the Handler to-do list (todo-sync.js); off when main.js passes no `todo` client
  const todoListeners = new Set();
  const loginNotice = mountLoginNotice({ head: els.chatHead, isActive: () => enabled && side.current() === 'chat', focus: () => views.get(selected)?.term });   // chat header login status + dismissible login error notice

  // ───────────── state out ─────────────
  const isHandlerId = (id) => typeof id === 'string' && id.startsWith('handler-');
  const handlerTabs = () => tabs.filter((t) => t.kind === 'handler');
  const handlerTab = () => handlerTabs().find((t) => t.id === selected);
  const projectRow = (id) => projects.find((p) => p.tab === id);
  const selectedSession = () => (handlerTab()?.status === 'running' ? projectRow(selected)?.session : undefined);
  const sessionsOf = () => projects.filter((p) => p.session && handlerTabs().some((t) => t.id === p.tab && t.status === 'running')).map((p) => p.session).sort();
  const state = () => ({
    enabled, running: handlerTab()?.status === 'running', waiting: !!projectRow(selected)?.waiting && handlerTab()?.status === 'running',
    session: selectedSession(), sessions: sessionsOf(), selected,
    projects: handlerTabs().filter((t) => t.status === 'running' && typeof t.project === 'string' && t.project).map((t) => ({ id: t.id, folder: t.project })),
  });
  function emitState() {
    const s = state(), k = JSON.stringify(s);
    if (k === stateKey) return;
    stateKey = k;
    bar?.setState(s);
    issues?.setState(s);
    renderChat();
    renderSwitcher();
    const sel = `${selected ?? ''}|${s.session ?? ''}`;
    if (sel !== selectedKey) {
      selectedKey = sel;
      try { api2.onSelect?.(selected, s.session); } catch { /* a bad listener must not stop the panel */ }
    }
    for (const cb of listeners) { try { cb(s); } catch { /* a bad listener must not stop the panel */ } }
  }

  // ───────────── messages ─────────────
  function toast(text) {
    els.toast.textContent = text; els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.hidden = true; }, 5000);
  }
  function banner(text) {
    els.bannerText.textContent = text; els.banner.hidden = false;
  }
  function fail(err, quiet = false) {
    if (err instanceof WireRestartedError) { wireGone(err.message); return; }
    if (quiet) return;
    const msg = String(err?.message ?? err);
    toast(err instanceof TypeError ? 'The Wire is not answering.' : msg === 'max shells' ? 'Four shell tabs is the limit. Close one first.' : msg === 'max handlers' ? CAP_MSG : msg === 'folder missing' ? 'That folder is missing.' : msg === 'already running' ? 'That project is already running, so nothing was resumed. Stop it first to resume a session.' : msg);
  }
  function wireGone(text) {
    dead = true;
    clearInterval(pollTimer);
    todoSync?.stop();
    for (const v of views.values()) detach(v);
    banner(text);                  // the banner lives in the side panel: visible whatever tab is selected
  }

  // ───────────── tab list ─────────────
  /** A shell tab that was running (or that appeared after the first list, already finished) is now exited. */
  const exitCbs = new Set();
  let tabsSeen = false;             // the first tab list has arrived: tabs that exist from the start are old news
  function notifyExits(before, after, hadList) {
    if (!exitCbs.size) return;
    for (const ev of [...exitedTabs(before, after, hadList), ...removedTabs(before, after, hadList).map((r) => ({ ...r, closed: true }))]) {
      for (const cb of exitCbs) { try { cb(ev); } catch { /* a bad listener must not stop the panel */ } }
    }
  }
  function setTabs(list) {
    const k = JSON.stringify(list);
    if (k === tabsKey) return;
    const before = tabs, hadList = tabsSeen;
    tabsKey = k; tabs = list; tabsSeen = true;
    notifyExits(before, list, hadList);
    active = pickActiveShell(shellTabs().map((t) => t.id), active);     // the shell on screen was closed (here or elsewhere)
    for (const [id, v] of views) if (!tabs.some((t) => t.id === id)) { detach(v); v.term.dispose(); v.el.remove(); views.delete(id); }
    for (const id of [...seen]) if (handlerTabs().find((t) => t.id === id)?.status !== 'running') seen.delete(id);
    restack(true);      // a removed or closed project: the next open tab (never started by this); its menu no longer applies
    renderTabs();
    renderChat();
    renderSwitcher();
    sync();
    emitState();
  }
  /** Work out the open session tabs and the active one. `prune`: forget closed ids whose project is gone (a full tab list). */
  function restack(prune = false) {
    const hs = handlerTabs().map((t) => ({ id: t.id, status: t.status, project: t.project }));
    if (prune) {     // closed keys are project folders (Wire ids renumber after a restart): forget folders no longer listed
      const kept = closedTabs.filter((k) => hs.some((t) => closedKey(t.project) === k));
      if (kept.length !== closedTabs.length) { closedTabs = kept; lsSet(LS_CLOSED, JSON.stringify(closedTabs)); }
    }
    const r = stackTabs({ tabs: hs, opened: openedTabs, closed: closedTabs });
    openTabs = r.open; openedTabs = r.opened;
    const pick = pickActive(openTabs, selected);
    if (pick !== selected) { selected = pick; if (pick) lsSet(LS_SEL, pick); closeMenu(false); }
  }
  /** Show a session as a tab (+ Add, Resume, Closed tabs, or anything that selects it). Does not start its Handler. */
  const keyOf = (id) => closedKey(handlerTabs().find((t) => t.id === id)?.project);
  function openTab(id) {
    const k = keyOf(id);
    if (k && closedTabs.includes(k)) { closedTabs = closedTabs.filter((x) => x !== k); lsSet(LS_CLOSED, JSON.stringify(closedTabs)); }
    if (!openedTabs.includes(id)) openedTabs = [...openedTabs, id];
    restack();
  }
  /** Close a session tab: it only leaves the stack. Its Handler keeps running; Stop and Remove are in the Handler menu. */
  function closeTab(id) {
    const before = openTabs, wasActive = id === selected, hadFocus = !!doc.activeElement?.closest?.('#session-stack');
    const k = keyOf(id);
    if (k && !closedTabs.includes(k)) { closedTabs = [...closedTabs, k]; lsSet(LS_CLOSED, JSON.stringify(closedTabs)); }
    openedTabs = openedTabs.filter((x) => x !== id);
    if (wasActive) { closeMenu(false); selected = afterClose(before, id); if (selected) lsSet(LS_SEL, selected); }
    restack();
    renderChat(); renderSwitcher(); sync(); emitState();
    const t = handlerTabs().find((x) => x.id === id), name = projectName(t?.project) || 'Session';
    toast(`${name} tab closed.${t?.status === 'running' ? ' Its Handler keeps running.' : ''} + Add > Closed tabs opens it again.`);
    if (hadFocus || wasActive) (els.switcher.querySelector('.proj-tab[aria-selected="true"]') ?? els.addBtn).focus();
  }
  async function refresh() {
    if (dead) return;
    let r;
    try { r = await api.tabs(); } catch (err) { if (!known) setChatOff('The Wire is not answering. Retrying…'); fail(err, true); return; }
    if (!known || enabled !== r.enabled) applyEnabled(r);
    if (!r.enabled) return;
    projects = Array.isArray(r.projects) ? r.projects.filter((p) => p && typeof p.tab === 'string') : [];
    setTabs(r.tabs ?? []);
    emitState();
  }
  function applyEnabled(r) {
    known = true; enabled = !!r.enabled;
    els.btn.hidden = !enabled; els.stop.hidden = !enabled;
    els.reason.hidden = enabled || !r.reason;
    els.reason.textContent = enabled || !r.reason ? '' : `Console off: ${r.reason}`;
    if (!enabled) {
      clearInterval(pollTimer);
      for (const v of views.values()) detach(v);
      if (termOpen) { termOpen = false; root.hidden = true; applySheet(); syncToggle(); }       // not saved: the Wire may be back soon
      setChatOff(r.reason ? `The console is off: ${r.reason}` : 'The console is off.');
    } else {
      setChatOff('');
      if (!restored) {
        restored = true;      // restore the last state, but never steal focus on page load, and never cover a phone with the sheet
        if (flag(lsGet(LS_OPEN), false) && !sheetMq.matches) open({ focus: false });
      }
      sync();
    }
    renderChat();
    emitState();
  }

  const shellTabs = () => tabs.filter((t) => t.kind === 'shell');
  const label = (t, i) => (t.kind === 'handler' ? 'Handler' : t.title ? String(t.title) : i === 1 ? 'PowerShell' : `PowerShell ${i}`);   // a task tab (Accounts login) carries its own title
  const statusText = (t) => (t.status === 'running' ? 'running' : t.status === 'exited' ? `exited${t.exitCode !== undefined ? `, code ${t.exitCode}` : ''}` : 'not running');
  function el(tag, cls, text) { const n = doc.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }

  // ───────────── Chat tab header (the Handler's status and menu) ─────────────
  function setChatOff(text) {
    els.chatOff.textContent = text;
    els.chatOff.hidden = enabled || !text;
  }
  const emptyProjects = () => enabled && !handlerTabs().length;
  const waitingNow = () => handlerTab()?.status === 'running' && !!projectRow(selected)?.waiting;
  function renderChat() {
    const h = handlerTab(), st = h?.status ?? 'idle';
    const show = enabled && !!h && st !== 'stopped';        // a stopped project has no terminal to show, only its Start button
    els.chat.classList.toggle('off', !enabled || !h);
    els.stack.hidden = !enabled || !openTabs.length;
    els.stackEmpty.hidden = !enabled || !handlerTabs().length || openTabs.length > 0;
    els.chatHost.hidden = !show;
    els.chatOff.hidden = enabled || !els.chatOff.textContent;
    els.chatHead.hidden = !enabled || !h;
    loginNotice.select(enabled && h ? selected : null);
    els.projEmpty.hidden = !emptyProjects();
    els.chatMenu.hidden = !enabled || !h;
    const booting = enabled && st === 'running' && !seen.has(selected);
    const w = waitingNow();
    els.chatStart.hidden = !enabled || !h || st === 'running' || !!h.missing;
    els.chatStart.textContent = st === 'exited' ? 'Restart' : 'Start';
    els.chatStart.setAttribute('aria-label', `${els.chatStart.textContent} ${projectName(h?.project)}`.trim());
    els.chatDot.dataset.s = w ? 'waiting' : st === 'stopped' ? 'idle' : st;
    els.chatTitle.textContent = h ? projectName(h.project) || 'Handler' : 'Handler';
    els.chatNote.textContent = enabled && h ? (h.missing ? 'folder missing' : w ? 'waiting on a permission dialog' : booting ? 'starting…' : statusText(h)) : '';
    els.chatNote.title = h?.project ?? '';
    els.chatNote.hidden = els.chatNote.textContent === 'running';   // same row as the green chip and "N of 4 running" (ARG-075): only news shows
    els.tabDot.dataset.s = enabled ? (w ? 'waiting' : st === 'stopped' ? 'idle' : st) : 'idle';
    els.tabSr.textContent = enabled && h ? `, Handler ${w ? 'waiting on a permission dialog' : booting ? 'starting' : statusText(h)}` : '';
  }

  /** The stacked session tabs (ARG-083): one narrow vertical spine per open session, the active one's chat expanded right
   *  after its spine (flex order from stackOrder). Names, paths and ids come from the Wire: textContent only. */
  function renderSwitcher() {
    const hs = handlerTabs();
    els.projRow.hidden = !enabled || !hs.length;
    els.addClosed.hidden = !enabled || hs.every((t) => openTabs.includes(t.id));   // + Add > Closed tabs: only when one is closed
    if (!enabled || !hs.length) { els.switcher.textContent = ''; return; }
    const sessionTab = new Map(projects.filter((p) => p.session).map((p) => [p.session, p.tab]));
    const st = projectBarState({ tabs: hs, selected, working: issueBadges(issues?.book.list() ?? [], sessionTab) });
    const focusId = doc.activeElement?.closest?.('#project-switcher') ? doc.activeElement.dataset.id : null;   // list is rebuilt: keep keyboard focus
    const order = stackOrder(openTabs, selected);
    els.switcher.textContent = '';
    for (const it of st.items) {
      if (!openTabs.includes(it.id)) continue;
      const wrap = el('div', 'spine');
      wrap.setAttribute('role', 'presentation'); wrap.style.order = String(order.spines.get(it.id) ?? 0);
      if (it.selected) wrap.dataset.active = 'true';
      const b = el('button', 'proj-tab spine-tab');
      b.type = 'button'; b.setAttribute('role', 'tab'); b.dataset.id = it.id;
      b.setAttribute('aria-selected', String(it.selected)); b.setAttribute('aria-controls', 'session-main');
      b.tabIndex = it.selected ? 0 : -1;
      b.title = `${it.folder}\nDelete closes this tab (the Handler keeps running)`;
      if (it.missing) b.dataset.missing = 'true';
      const waiting = it.running && !!projectRow(it.id)?.waiting;
      const dot = el('span', 'console-dot'); dot.dataset.s = it.running ? (waiting ? 'waiting' : 'running') : it.status === 'exited' ? 'exited' : 'idle'; dot.setAttribute('aria-hidden', 'true');
      b.append(dot, el('span', 'proj-name spine-name', it.name));
      if (it.badge) b.append(el('span', 'proj-badge', String(it.badge)));
      const word = it.missing ? 'folder missing' : it.running ? (waiting ? 'waiting on a permission dialog' : 'running') : it.status === 'exited' ? 'exited' : 'not running';
      b.setAttribute('aria-label', `${it.name}, ${word}${it.badge ? `, ${it.badge} open ${it.badge === 1 ? 'issue' : 'issues'}` : ''}`);
      const x = el('button', 'spine-close', '×');
      x.type = 'button'; x.tabIndex = -1; x.dataset.close = it.id;     // keyboard: Delete on the focused tab
      x.setAttribute('aria-label', `Close the ${it.name} tab`); x.title = `Close the ${it.name} tab. The Handler is not stopped`;
      wrap.append(x, b);
      els.switcher.append(wrap);
    }
    els.stackMain.style.order = String(order.main);
    els.projCount.textContent = st.runningText;
    if (focusId) els.switcher.querySelector(`.proj-tab[data-id="${CSS.escape(focusId)}"]`)?.focus();
  }

  // ───────────── shell tabs (Terminal panel) ─────────────
  function renderTabs() {
    const shells = shellTabs();
    const focusKey = doc.activeElement?.closest?.('#console-tabs') ? doc.activeElement.dataset.key : null;   // list is rebuilt: keep keyboard focus
    els.tabs.textContent = '';
    els.tabs.hidden = !shells.length;
    els.host.hidden = !shells.length;
    els.empty.hidden = !!shells.length;
    els.closeShell.hidden = !shells.length;
    let n = 0, activeBtn = null;
    for (const t of shells) {
      const name = label(t, ++n);
      const wrap = el('div', `console-tab${t.id === active ? ' on' : ''}`);
      wrap.setAttribute('role', 'presentation');
      const b = el('button', 'console-tab-btn');
      b.type = 'button'; b.setAttribute('role', 'tab'); b.dataset.key = `tab:${t.id}`; b.dataset.id = t.id;
      b.id = `console-tab-${n}`; b.setAttribute('aria-controls', 'console-host');
      b.setAttribute('aria-selected', String(t.id === active));
      b.tabIndex = t.id === active ? 0 : -1;
      if (t.cwd) b.title = t.cwd;
      const dot = el('span', 'console-dot'); dot.dataset.s = t.status; dot.setAttribute('aria-hidden', 'true');
      b.append(dot, el('span', 'console-tab-name', name));
      if (t.status === 'exited') b.append(el('span', 'console-tab-note bad', t.exitCode !== undefined ? `exit ${t.exitCode}` : 'exited'));
      b.append(el('span', 'sr-only', `, ${statusText(t)}`));
      wrap.append(b);
      els.tabs.append(wrap);
      if (t.id === active) {
        activeBtn = b;
        els.closeShell.setAttribute('aria-label', `Close ${name}`); els.closeShell.title = `Close ${name}`;
        els.closeShell.textContent = t.title ? `Close ${name}` : 'Close shell';   // a login tab says so: the way out of one stuck waiting for a code
      }
    }
    if (activeBtn) els.host.setAttribute('aria-labelledby', activeBtn.id); else els.host.removeAttribute('aria-labelledby');
    els.plus.disabled = n >= MAX_SHELLS; els.newShell.disabled = n >= MAX_SHELLS;
    if (focusKey) els.tabs.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus();
  }

  els.tabs.addEventListener('click', (ev) => {
    const t = ev.target.closest('button');
    if (t?.dataset.id) selectShell(t.dataset.id, { focus: true });
  });
  els.tabs.addEventListener('keydown', (ev) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return;
    const all = [...els.tabs.querySelectorAll('.console-tab-btn')];
    const i = all.indexOf(doc.activeElement);
    if (i < 0) return;
    ev.preventDefault();
    all[ev.key === 'Home' ? 0 : ev.key === 'End' ? all.length - 1 : (i + (ev.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length].focus();
  });
  els.plus.addEventListener('click', () => newShell());
  els.newShell.addEventListener('click', () => newShell());
  els.closeShell.addEventListener('click', () => { if (active) closeShell(active); });

  // ───────────── Handler menu (in the Chat tab header) ─────────────
  const MENU = [['start', 'Start'], ['restart', 'Restart'], ['stop', 'Stop'], ['remove', 'Remove project']];
  function buildMenu() {
    menu = el('div', 'console-menu handler-menu'); menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'Handler actions'); menu.hidden = true;
    for (const [act, text] of MENU) {
      const b = el('button', '', text); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.dataset.act = act;
      menu.append(b);
    }
    els.chat.append(menu);
    menu.addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b && !b.disabled) { closeMenu(true); menuAction(menuTab, b.dataset.act); } });
    menu.addEventListener('keydown', (ev) => {
      const items = [...menu.querySelectorAll('button:not([disabled]):not([hidden])')];
      const i = items.indexOf(doc.activeElement);
      if (ev.key === 'ArrowDown') { ev.preventDefault(); items[(i + 1) % items.length]?.focus(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeMenu(true); }
      else if (ev.key === 'Tab') closeMenu(false);
    });
  }
  function toggleMenu() {
    if (menu && !menu.hidden) { closeMenu(true); return; }
    menu ??= (buildMenu(), menu);
    menuTab = selected;               // the project this menu belongs to
    const running = handlerTab()?.status === 'running', missing = !!handlerTab()?.missing;
    for (const b of menu.children) {
      const a = b.dataset.act;
      b.hidden = a === 'start' && running;
      b.disabled = (a === 'stop' && !running) || (a === 'restart' && (!running || missing)) || (a === 'start' && missing);
    }
    menu.hidden = false;
    els.chatMenu.setAttribute('aria-expanded', 'true');
    menu.querySelector('button:not([disabled]):not([hidden])')?.focus();
  }
  function closeMenu(refocus) {
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    els.chatMenu.setAttribute('aria-expanded', 'false');
    if (refocus) els.chatMenu.focus();
  }
  els.chatMenu.addEventListener('click', toggleMenu);
  els.chatStart.addEventListener('click', () => { if (selected) startProject(selected); });
  doc.addEventListener('pointerdown', (ev) => {
    if (menu && !menu.hidden && !menu.contains(ev.target) && !ev.target.closest?.('#chat-menu-btn')) closeMenu(false);
    if (!els.addMenu.hidden && !els.addMenu.contains(ev.target) && !ev.target.closest?.('#add-project')) closeAddMenu(false);
  });

  /** The project is working (its turn runs, or a permission dialog waits, or operatives are active): stopping loses that work. */
  function isWorking(tabId) {
    const row = projectRow(tabId);
    if (!row) return false;
    return !!row.waiting || (tabId === selected && issues?.flow.view().s === 'working') || !!busy(row.session);
  }
  /** The menu acts on the project it was opened for (menuTab), never on whatever is selected at click time. */
  async function menuAction(tabId, act) {
    const t = handlerTabs().find((x) => x.id === tabId);
    if (!t) return;
    const name = projectName(t.project) || t.id;
    if (act === 'start') return startProject(t.id);
    if (act === 'restart' || act === 'stop') {
      const asked = focusEpoch;
      if (t.status === 'running' && isWorking(t.id) && !globalThis.confirm(`Stop ${name}? It is working.`)) return;
      if (act === 'stop') return runAction(() => api.projectStop(t.id));
      if (!(await runAction(() => api.projectStop(t.id)))) return;   // the stop failed: do not start over a running Handler
      return startProject(t.id, undefined, asked);
    }
    if (act === 'remove') {
      if (!globalThis.confirm(removeText(t, name))) return;      // always ask: one click used to remove it
      return runAction(() => api.projectRemove(t.id));
    }
  }
  /** The Remove project question: says what goes (the tab, a running Handler) and what stays (the folder). */
  function removeText(t, name) {
    const running = t.status === 'running'
      ? `\n\nIts Handler will be stopped${isWorking(t.id) ? ' (it is working now)' : ''}.` : '';
    return `Remove ${name} from the Ops Room?${running}\nFiles in the project folder are not touched.`;
  }
  async function runAction(fn) {
    let r;
    try { r = await fn(); } catch (err) { fail(err); await refresh(); return false; }
    await refresh();
    return r ?? true;                 // a 204 answer has no body: that is still success
  }
  /** Start (or resume) one project's Handler. The Wire allows 4 at once: say so before asking it. */
  async function startProject(tabId, resumeSession, asked = focusEpoch) {
    const t = handlerTabs().find((x) => x.id === tabId);
    if (!t || t.missing) return false;
    if (t.status !== 'running' && !canStart(handlerTabs().map((x) => ({ tab: x.id, status: x.status })))) { toast(CAP_MSG); return false; }
    let ok = true;
    try { await api.projectStart(tabId, resumeSession); } catch (err) { ok = false; fail(err); }
    await refresh();
    if (ok && tabId === selected && asked === focusEpoch) focusHandler();
    return ok;
  }
  // ───────────── project switcher and Add project ─────────────
  /** Show a project in the Chat tab. A stopped project's Handler starts on its first selection (when fewer than 4 run).
   *  focus: false shows it without putting the keyboard in its terminal. */
  async function select(tabId, { start = true, focus = true } = {}) {
    const t = handlerTabs().find((x) => x.id === tabId);
    if (!t) return;
    if (selected !== tabId) closeMenu(false);
    selected = tabId; lsSet(LS_SEL, tabId);
    openTab(tabId);                   // selecting a session always shows it as a tab (ARG-083)
    side.select('chat');
    renderChat(); renderSwitcher(); sync(); emitState();
    if (start && t.status === 'stopped' && !t.missing) await startProject(tabId);
    else sync({ focus: !focus || t.status === 'stopped' ? null : tabId });
  }
  // A spine click makes that session active; it never starts a stopped Handler (the Start button in the row does).
  els.switcher.addEventListener('click', (ev) => {
    const x = ev.target.closest('.spine-close');
    if (x?.dataset.close) { closeTab(x.dataset.close); return; }
    const b = ev.target.closest('.proj-tab');
    if (b?.dataset.id) select(b.dataset.id, { start: false });
  });
  els.switcher.addEventListener('keydown', (ev) => {     // arrows only move focus: Enter or Space picks; Delete closes the tab
    const all = [...els.switcher.querySelectorAll('.proj-tab')];
    const i = all.indexOf(doc.activeElement);
    if (i < 0) return;
    if (ev.key === 'Delete') { ev.preventDefault(); closeTab(all[i].dataset.id); return; }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(ev.key)) return;
    ev.preventDefault();
    const fwd = ev.key === 'ArrowRight' || ev.key === 'ArrowDown';
    all[ev.key === 'Home' ? 0 : ev.key === 'End' ? all.length - 1 : (i + (fwd ? 1 : -1) + all.length) % all.length].focus();
  });

  function openAddMenu() {
    closeMenu(false);
    els.addMenu.hidden = false;
    els.addBtn.setAttribute('aria-expanded', 'true');
    els.addMenu.querySelector('button')?.focus();
  }
  function closeAddMenu(refocus) {
    if (els.addMenu.hidden) return;
    els.addMenu.hidden = true;
    els.addBtn.setAttribute('aria-expanded', 'false');
    if (refocus) els.addBtn.focus();
  }
  function closeAddPanel(refocus) {
    addMode = null;
    els.addPanel.hidden = true; els.addPanel.textContent = '';
    if (refocus) (els.addBtn.offsetParent ? els.addBtn : els.projEmpty.querySelector('button'))?.focus();
  }
  els.addBtn.addEventListener('click', () => (els.addMenu.hidden ? openAddMenu() : closeAddMenu(true)));
  els.addMenu.addEventListener('keydown', (ev) => {
    const items = [...els.addMenu.querySelectorAll('button:not([disabled])')];
    const i = items.indexOf(doc.activeElement);
    if (ev.key === 'ArrowDown') { ev.preventDefault(); items[(i + 1) % items.length]?.focus(); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeAddMenu(true); }
    else if (ev.key === 'Tab') closeAddMenu(false);
  });
  const addAction = (act) => { closeAddMenu(false); if (act === 'new') newSession(); else if (act === 'resume') resumeList(); else if (act === 'closed') closedList(); };
  /** + Add > Closed tabs: every session that is not a tab now. Picking one shows it again; it never starts or stops a Handler. */
  function closedList() {
    const shut = handlerTabs().filter((t) => !openTabs.includes(t.id));
    if (!shut.length) { panelShow('closed', [['No closed session tabs.']], closeBtn()); return; }
    const ul = el('ul'); ul.setAttribute('aria-label', 'Closed session tabs');
    for (const t of shut) {
      const li = el('li'), b = el('button'), name = projectName(t.project) || t.id;
      b.type = 'button'; b.title = t.project ?? '';
      b.append(el('span', 'rs-name', name), el('span', 'rs-meta', t.missing ? 'folder missing' : statusText(t)));
      b.setAttribute('aria-label', `Open the ${name} tab, Handler ${t.missing ? 'folder missing' : statusText(t)}`);
      b.addEventListener('click', async () => {      // the keyboard lands on the reopened tab's spine, never in its terminal
        closeAddPanel(false);
        await select(t.id, { start: false, focus: false });
        els.switcher.querySelector('.proj-tab[aria-selected="true"]')?.focus();
      });
      li.append(b); ul.append(li);
    }
    panelShow('closed', [['Open a closed session tab:']], ul, closeBtn());
    ul.querySelector('button')?.focus();
  }
  els.addMenu.addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b) addAction(b.dataset.act); });
  els.projEmpty.addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b) addAction(b.dataset.act); });
  els.addPanel.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeAddPanel(true); } });

  /** Fill the Add panel: a message (aria-live) and any controls. Text from the Wire only goes through textContent. */
  function panelShow(mode, lines = [], ...controls) {
    addMode = mode;
    els.addPanel.textContent = '';
    els.addPanel.hidden = false;
    for (const [text, warn] of lines) { const p = el('p', warn ? 'add-warn' : '', text); p.setAttribute('role', 'status'); els.addPanel.append(p); }
    for (const c of controls) els.addPanel.append(c);
  }
  const closeBtn = () => { const b = el('button', '', 'Close'); b.type = 'button'; b.addEventListener('click', () => closeAddPanel(true)); return b; };

  /** A folder is chosen (picked or typed): add it, then start its Handler. Resolves false (with a message) when the Wire refuses. */
  async function addFolder(path, resumeSession) {
    const asked = focusEpoch;
    let r;
    try { r = await api.projectAdd(path); } catch (err) { return { error: String(err?.message ?? err) }; }
    const id = r?.tab?.id;
    if (!id) return { error: 'The Wire did not answer with a project.' };
    await refresh();
    selected = id; lsSet(LS_SEL, id);
    openTab(id);
    side.select('chat');
    renderChat(); renderSwitcher(); sync(); emitState();
    const t = handlerTabs().find((x) => x.id === id);
    if (t && t.status !== 'running') await startProject(id, resumeSession, asked);
    return { ok: true };
  }

  // New session: a pop-up (new-session.js) with recent folders and the `argent` command. There is no native folder dialog.
  const newSessionDialog = mountNewSession(doc, {
    api, tabs: () => handlerTabs().map((t) => ({ id: t.id, project: t.project, status: t.status })), toast,
    add: (path) => { addAsked = focusEpoch; return addFolder(path); },
    onError: (err) => { if (err instanceof WireRestartedError) fail(err); },
    onAdded: async () => {                      // never let focus fall to the page body
      if (addAsked === focusEpoch) await focusHandler(selected);
      if (!doc.activeElement || doc.activeElement === doc.body) (els.switcher.querySelector('.proj-tab[aria-selected="true"]') ?? els.addBtn).focus();
    },
    returnFocus: () => (els.addBtn.offsetParent ? els.addBtn : els.projEmpty.querySelector('button')),
  });
  function newSession() { closeAddPanel(false); newSessionDialog.open(); }

  async function resumeList() {
    panelShow('resume', [['Loading recent sessions…']], closeBtn());
    let list;
    try { list = await api.recents(); } catch (err) { if (err instanceof WireRestartedError) { fail(err); return; } closeAddPanel(false); toast(String(err?.message ?? err)); return; }
    if (addMode !== 'resume') return;
    const entries = resumeEntries({ recents: list, tabs: handlerTabs().map((t) => ({ id: t.id, project: t.project, status: t.status })), now: Date.now() }).slice(0, 20);
    if (!entries.length) { panelShow('resume', [['No recent sessions found.']], closeBtn()); return; }
    const ul = el('ul'); ul.setAttribute('aria-label', 'Recent sessions');
    for (const e of entries) {
      const li = el('li'), b = el('button'); b.type = 'button';
      b.append(el('span', 'rs-name', e.name), el('span', 'rs-meta', [e.ago, e.short, e.open ? 'already open' : ''].filter(Boolean).join(' · ')));
      b.title = e.folder;
      b.setAttribute('aria-label', `${e.name}, ${e.ago ? `${e.ago}, ` : ''}session ${e.short}${e.open ? ', already open' : ''}`);
      b.addEventListener('click', () => resumeEntry(e));
      li.append(b); ul.append(li);
    }
    panelShow('resume', [['Resume a recent conversation:']], ul, closeBtn());
    ul.querySelector('button')?.focus();
  }

  async function resumeEntry(e) {
    if (e.open && e.live) {      // that folder's Handler is running here: resuming would clash with it, so warn and do nothing
      panelShow('resume', [[`${e.name} is already open and running, so this session may be live in another window and nothing was resumed. Stop ${e.name} first to resume it here.`, true]], closeBtn());
      return;
    }
    closeAddPanel(false);
    if (e.open) { selected = e.tab; lsSet(LS_SEL, e.tab); openTab(e.tab); side.select('chat'); renderChat(); renderSwitcher(); sync(); emitState(); await startProject(e.tab, e.sessionId); return; }
    const a = await addFolder(e.folder, e.sessionId);
    if (a.error) toast(a.error === 'not a directory' ? 'That folder is gone.' : a.error);
  }

  async function newShell() {
    let r;
    try { r = await api.action({ action: 'shell' }); } catch (err) { fail(err); return; }
    await refresh();
    if (!termOpen) await open({ focus: false });
    if (r?.tab?.id) selectShell(r.tab.id, { focus: true });
  }
  /** Bring a shell tab (e.g. an Accounts login the Wire just opened) on screen with the keyboard in it.
   *  Resolves the tab as the Wire listed it ({ status, exitCode, ... }), or null when it is not there. */
  async function showTab(id) {
    await refresh();
    const t = enabled ? tabs.find((x) => x.id === id) : null;
    if (!t) return null;
    if (!termOpen) await open({ focus: false });       // opens the panel without grabbing focus for the old active tab
    selectShell(id, { focus: true });
    return t;
  }
  async function closeShell(id) {
    const v = views.get(id);
    if (v) detach(v);
    try { await api.action({ action: 'close', tab: id }); } catch (err) { fail(err); }
    await refresh();
    (els.tabs.querySelector('[aria-selected="true"]') ?? els.newShell).focus();
  }

  // ───────────── terminals ─────────────
  function theme() {
    const cs = getComputedStyle(doc.documentElement), v = (n) => cs.getPropertyValue(n).trim();
    return {
      theme: {
        background: v('--bar'), foreground: v('--text'), cursor: v('--amber'), cursorAccent: v('--bar'),
        selectionBackground: toRgba(v('--amber'), 0.3),
        black: v('--raised'), red: v('--red'), green: v('--green'), yellow: v('--amber'), blue: v('--blue'), white: v('--text'),
        brightBlack: v('--muted'),
      },
      fontFamily: v('--mono'),
    };
  }
  function makeView(id) {
    const el0 = el('div', 'console-term');
    el0.dataset.id = id;
    (isHandlerId(id) ? els.chatHost : els.host).append(el0);
    const { theme: th, fontFamily } = theme();
    const term = new globalThis.Terminal({
      theme: th, fontFamily, fontSize: 13, cursorBlink: true, scrollback: 5000,
      minimumContrastRatio: 4.5, allowProposedApi: false,
    });
    const fit = new globalThis.FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(el0);
    term.textarea?.setAttribute('aria-label', isHandlerId(id) ? `Handler terminal, ${projectName(handlerTabs().find((t) => t.id === id)?.project) || id}` : `Terminal ${id}`);
    const v = { id, term, fit, el: el0, source: null, timer: null, backoff: 1000, gen: 0, on: false, pending: '', sending: false, sent: null };
    // The panel hotkey is not a keystroke for the shell. Paste keys are left to the browser: xterm would send ^V and cancel the native
    // paste, so a code pasted into a login prompt (which ignores ^V) never arrived. The paste event then reaches term.onData as usual.
    // A held Enter or Space that moved focus here is dropped (preventDefault: or the textarea would still receive the character).
    const carried = carriedKeys();
    term.textarea?.addEventListener('blur', carried.reset);
    term.attachCustomKeyEventHandler((ev) => {
      if (carried.drop(ev)) { ev.preventDefault(); return false; }
      return !isCtrlBackquote(ev) && !isPasteKey(ev);
    });
    term.onData((d) => sendInput(v, d));
    views.set(id, v);
    return v;
  }

  async function sendInput(v, d) {
    v.pending += d;
    if (v.sending) return;            // one POST at a time keeps keystrokes in order; what piled up goes out together
    v.sending = true;
    try {
      while (v.pending) {
        let n = Math.min(INPUT_CHUNK, v.pending.length);
        const last = v.pending.charCodeAt(n - 1);
        if (n < v.pending.length && last >= 0xd800 && last <= 0xdbff) n--;   // never split a surrogate pair
        const chunk = v.pending.slice(0, n);
        v.pending = v.pending.slice(n);
        await api.input(v.id, chunk);
      }
    } catch (err) {
      v.pending = '';
      if (err instanceof WireRestartedError) fail(err);
      else toast('Input not delivered');          // the Wire answered with an error or did not answer: never drop keystrokes silently
    }
    finally { v.sending = false; }
  }

  function detach(v) {
    v.gen++; v.on = false;
    clearTimeout(v.timer); v.timer = null;
    if (v.source) { v.source.close(); v.source = null; }
  }

  // Only the selected project's Handler streams (and only while it is not stopped); a hidden or unselected one is detached.
  const wantNow = () => wantedViews({
    enabled, dead, sideTab: side.current(), termOpen, activeShell: active,
    selectedHandler: handlerTab() && handlerTab().status !== 'stopped' ? selected : null,
  });
  // The prompt bar and the Issues tray write to "the Handler": that is always the selected project's terminal.
  const selApi = { ...api, input: (tab, data) => (tab === 'handler' ? (selected ? api.input(selected, data) : Promise.reject(new Error('no project selected'))) : api.input(tab, data)) };

  /** Open the stream with a fresh one-time ticket. Called again (with backoff) after any stream error. */
  async function attach(v) {
    const gen = ++v.gen;
    v.on = true;
    clearTimeout(v.timer);
    const retry = () => {
      if (gen !== v.gen || dead || !wantNow().includes(v.id)) return;
      v.timer = setTimeout(() => attach(v), v.backoff);
      v.backoff = Math.min(5000, v.backoff * 2);
    };
    let ticket;
    try { ticket = await api.ticket(v.id); } catch (err) { if (err instanceof WireRestartedError) fail(err); else retry(); return; }
    if (gen !== v.gen) return;
    const es = new EventSource(`/console/stream?ticket=${encodeURIComponent(ticket)}`);
    v.source = es;
    const parse = (m) => { try { return JSON.parse(m.data); } catch { return null; } };
    es.addEventListener('snapshot', (m) => {
      const d = parse(m); if (!d) return;
      v.backoff = 1000;
      v.term.reset();
      if (isHandlerId(v.id)) { loginNotice.reset(v.id); if (d.scrollback) loginNotice.feed(v.id, d.scrollback); }
      if (d.scrollback) { v.term.write(d.scrollback); if (isHandlerId(v.id) && !seen.has(v.id)) { seen.add(v.id); renderChat(); } }
      fitView(v, true);               // tell the pty our real size now that we are attached
    });
    es.addEventListener('data', (m) => { const d = parse(m); if (d && typeof d.data === 'string') { v.term.write(d.data); if (isHandlerId(v.id)) { loginNotice.feed(v.id, d.data); if (v.id === selected) issues?.onOutput(); if (!seen.has(v.id)) { seen.add(v.id); renderChat(); } } } });   // output = the Issues status line's fallback signal
    es.addEventListener('exit', (m) => {
      const d = parse(m);
      v.term.write(`\r\n\x1b[2m[process exited${d && d.code !== undefined ? ` with code ${d.code}` : ''}]\x1b[0m\r\n`);
      refresh();
    });
    es.addEventListener('status', (m) => { const d = parse(m); if (d && Array.isArray(d.tabs)) { setTabs(d.tabs); emitState(); } });
    es.onerror = () => {
      if (gen !== v.gen) return;
      es.close(); if (v.source === es) v.source = null;
      retry();
    };
  }

  async function ensureXterm() {
    if (xtermOk) return true;
    try { await loadXterm(doc); xtermOk = true; return true; }
    catch (err) {
      if (!xtermFailed) { xtermFailed = true; toast(`Terminal unavailable: ${err.message}`); }
      setChatOff(`Terminal unavailable: ${err.message}`);
      return false;
    }
  }

  /**
   * Make the streams match what is on screen (side.current() and the Terminal panel):
   * the Handler while the Chat tab is selected, the active shell while the panel is open, nothing else.
   * @param focus  id of the terminal to focus once it is laid out
   */
  async function sync({ focus = null } = {}) {
    const asked = focusEpoch;
    if (!enabled || dead) return;
    if (wantNow().length && !(await ensureXterm())) return;
    if (!enabled || dead) return;
    const want = wantNow();
    for (const id of want) if (!views.has(id) && tabs.some((t) => t.id === id)) makeView(id);
    for (const v of views.values()) {
      v.el.hidden = isHandlerId(v.id) ? v.id !== selected : v.id !== active;
      if (want.includes(v.id)) { if (!v.on) { v.backoff = 1000; attach(v); } }     // fresh ticket on every attach; the snapshot restores scrollback
      else detach(v);
    }
    requestAnimationFrame(() => { fitAll(true); if (focus && asked === focusEpoch) views.get(focus)?.term.focus(); });
  }
  function selectShell(id, { focus = false } = {}) {
    active = id;
    renderTabs();
    sync({ focus: focus ? id : null });
  }
  /** Show the Chat tab and put the keyboard in the Handler's terminal. */
  async function focusHandler(tabId) {
    if (!enabled) return;
    if (tabId && tabId !== selected && handlerTabs().some((t) => t.id === tabId)) { await select(tabId, { start: false }); return; }
    side.select('chat');
    await sync({ focus: selected });
  }
  const cancelTerminalFocus = () => { focusEpoch++; };
  /** Where a button that only points at a Handler leads (Inbox, Action required): its project in the Chat tab, with the
   *  keyboard on the Chat tab button. Never the terminal: it may be at a permission dialog, and a key there answers it. */
  function showProject(tabId) {
    cancelTerminalFocus();
    if (tabId && tabId !== selected) select(tabId, { start: false, focus: false });
    side.select('chat', { focus: true });
  }
  side.onChange(() => { closeMenu(false); sync(); });

  // ───────────── fit and resize ─────────────
  function fitView(v, force) {
    if (!v.el.getClientRects().length) return;      // hidden (other tab, closed panel): nothing to measure
    try { v.fit.fit(); } catch { return; }
    const { cols, rows } = v.term;
    if (force || !v.sent || v.sent.cols !== cols || v.sent.rows !== rows) {
      v.sent = { cols, rows };
      api.resize(v.id, cols, rows).catch((err) => fail(err, true));
    }
  }
  function fitAll(force) { for (const v of views.values()) if (v.on) fitView(v, force); }
  const fitSoon = debounce(() => fitAll(false), 100);
  const ro = new ResizeObserver(fitSoon);       // the Terminal panel, the right panel (width drag) and the window all end up here
  ro.observe(els.host); ro.observe(els.chatHost);

  // ───────────── docking, sheet, persistence ─────────────
  const maxH = () => Math.max(MIN_H, Math.floor(innerHeight * MAX_FRAC));
  function setHeight(h, save) {
    height = Math.min(maxH(), Math.max(MIN_H, Math.round(h)));
    root.style.setProperty('--console-h', `${height}px`);
    els.grip.setAttribute('aria-valuenow', String(height));
    els.grip.setAttribute('aria-valuemax', String(maxH()));
    if (save) lsSet(LS_H, String(height));
  }
  function applySheet() {
    const sheet = sheetMq.matches;
    root.classList.toggle('sheet', sheet);
    if (sheet && termOpen) { root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); }
    else { root.removeAttribute('role'); root.removeAttribute('aria-modal'); }
  }
  sheetMq.addEventListener('change', () => { applySheet(); fitSoon(); });
  trapTab(root, () => !root.hidden && root.classList.contains('sheet'));       // the phone sheet is modal: Tab stays inside it
  addEventListener('resize', () => setHeight(height, false));

  let dragging = null;
  els.grip.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    dragging = { y: ev.clientY, h: height };
    els.grip.setPointerCapture(ev.pointerId);
    root.classList.add('resizing');
    ev.preventDefault();
  });
  els.grip.addEventListener('pointermove', (ev) => { if (dragging) setHeight(dragging.h + (dragging.y - ev.clientY), false); });
  const endDrag = () => { if (!dragging) return; dragging = null; root.classList.remove('resizing'); lsSet(LS_H, String(height)); };
  els.grip.addEventListener('pointerup', endDrag);
  els.grip.addEventListener('pointercancel', endDrag);
  els.grip.addEventListener('keydown', (ev) => {
    const step = ev.shiftKey ? 96 : 24;
    if (ev.key === 'ArrowUp') setHeight(height + step, true);
    else if (ev.key === 'ArrowDown') setHeight(height - step, true);
    else if (ev.key === 'Home') setHeight(maxH(), true);
    else if (ev.key === 'End') setHeight(MIN_H, true);
    else return;
    ev.preventDefault();
  });

  /** The stage toggle, Ctrl+` and the panel's own × all drive the same state; this repaints the toggle. */
  function syncToggle() {
    els.btn.setAttribute('aria-pressed', String(termOpen));
    els.btn.title = termOpen ? 'Hide the terminal (Ctrl+`)' : 'Show the terminal (Ctrl+`)';
  }

  async function open({ focus = true } = {}) {
    if (!enabled) return;
    termOpen = true;
    root.hidden = false;
    applySheet(); syncToggle(); lsSet(LS_OPEN, '1');
    await sync({ focus: focus ? active : null });
  }
  function close() {
    if (!termOpen) return;
    const hadFocus = root.contains(doc.activeElement);
    termOpen = false;
    root.hidden = true;
    applySheet(); syncToggle(); lsSet(LS_OPEN, '0');
    sync();                                      // the shell stops streaming to a hidden panel
    if (hadFocus && !els.btn.hidden) els.btn.focus();
  }
  const toggle = () => (termOpen ? close() : open({ focus: true }));

  els.btn.addEventListener('click', toggle);
  els.close.addEventListener('click', close);
  els.reload.addEventListener('click', () => location.reload());
  // Issues tray (Chat tab): composes messages and sends them through the prompt bar's own raw send, nothing else reaches the Handler.
  issues = mountIssuesTray(doc, {
    send: (text) => bar.submitText(text, { raw: true, noQueue: true }),
    interrupt: () => selApi.input('handler', '\x1b'),       // Esc is Claude Code's interrupt
    clearInput: (n = 1) => selApi.input('handler', '\x15'.repeat(Math.min(Math.max(1, n), 20))),      // Ctrl+U: wipes the prompt Claude Code puts back after an interrupt
    agents,
    // An order that names @handler becomes a to-do (New Missions column) and goes out when the Handler is quiet. null: send as usual.
    capture: async (text) => {
      const order = todoSync ? handlerOrder(text, agents()) : null;
      return order && (await todoSync.capture(order)) ? 'Added to the Handler to-do list' : null;
    },
    onAction: onIssueAction,
  });
  bar = mountBar(els.bar, { api: selApi, agents, extras: issues.extras });
  bar.setState(state());
  issues.setState(state());
  if (todoApi) {
    const leader = electLeader();
    todoSync = createTodoSync({
      api: todoApi,
      handler: () => { const v = issues.flow.view(), st = state(); return { running: st.running, waiting: st.waiting || v.waiting, s: v.s, queued: v.queued, probable: v.probable }; },
      // the same path as a typed message (hold / permission-dialog rules apply), the text as it is (a note keeps its framing).
      // A message the tray had to hold is taken back (that one job only, never the boss's own queue), so it cannot go out twice.
      send: async (text) => { const r = await issues.submitToHandler(text, { todo: false, raw: true }); if (r.mode === 'held') issues.flow.dropQueued(text.trim()); return r; },
      onChange: (items, meta) => { for (const cb of todoListeners) { try { cb(items, meta); } catch { /* a bad listener must not stop the list */ } } },
      visible: () => !doc.hidden,
      canDispatch: leader.isLeader,            // one tab at a time acts on the list (todo-leader.js)
      onStop: leader.release,                  // a stopped list (the Wire restarted) lets go of the lock
    });
    todoSync.start();
  }

  // Ctrl+` toggles the terminal. Capture phase so it works from inside a terminal; ignored in other text fields (the prompt bar excepted).
  addEventListener('keydown', (ev) => {
    if (!isCtrlBackquote(ev) || ev.isComposing || !enabled) return;
    const t = ev.target;
    if (t?.closest?.('input, textarea, select, [contenteditable]') && !t.closest('.xterm, #console-bar')) return;
    ev.preventDefault();
    toggle();
  }, true);

  els.stop.addEventListener('click', async () => {
    if (!globalThis.confirm('Stop the Wire?\n\nThis ends the Handler and every shell, and the Ops Room goes offline until you start the Wire again.')) return;
    try { await api.shutdown(); }
    catch (err) {
      if (err instanceof WireRestartedError) { fail(err); return; }
      if (!wireStopped(err)) { toast(`Could not stop the Wire: ${String(err?.message ?? err)}`); return; }   // only a dropped connection means it went down
    }
    dead = true; clearInterval(pollTimer);
    for (const v of views.values()) detach(v);
    banner('The Wire has stopped. Start it again, then reload.');
  });

  // ───────────── events from the main /stream (console_bound, console_waiting) ─────────────
  function onWireEvent(ev) {
    if (ev?.event && !String(ev.event).startsWith('console_') && !String(ev.event).startsWith('inbox_')) { issues?.onWireEvent(ev); if (ev.event === 'UserPromptSubmit' || ev.event === 'Stop') return false; }   // the Handler's turn: Sent -> Working -> Done; any other hook event of its session means the turn is alive
    if (ev?.event === 'console_bound') {
      const row = projectRow(ev.tab);
      if (row && typeof ev.session === 'string') row.session = ev.session;
      refresh();
    } else if (ev?.event === 'console_waiting') {
      const row = projectRow(ev.tab) ?? projects.find((p) => p.session && p.session === ev.session);
      if (row) row.waiting = !!ev.waiting;
      renderChat(); renderSwitcher();
    } else return false;
    emitState();
    return true;
  }

  // ───────────── start ─────────────
  setHeight(height, false);
  syncToggle();
  renderTabs();
  const api2 = {
    open, close, toggle, isOpen: () => termOpen, state, onWireEvent, refresh,
    focusHandler, showTab, showProject, cancelTerminalFocus,
    /** cb({ id, title, code }) when a shell tab that was running becomes exited; cb({ id, title, closed: true }) when a shell tab disappears. Returns the unsubscribe function. */
    onTabExit: (cb) => { exitCbs.add(cb); return () => exitCbs.delete(cb); },
    /** Send text to the Handler through the bar's own path (hold/disabled rules apply). Resolves { mode }. */
    submitToHandler: (text) => { side.select('chat'); return issues.submitToHandler(text); },
    /** The selected project's tab id (or null), its session, and a way to change it. select() starts a stopped project's Handler. */
    selected: () => selected,
    selectedSession,
    /** The selected project's folder name ('' when none): the Tactical room's "waiting for <project>" label. */
    selectedName: () => projectName(handlerTab()?.project) || '',
    select: (tabId, opts) => select(tabId, opts),
    /** Set by main.js: (tabId, session) => void, called when the selection or its session changes. */
    onSelect: null,
    /** The project tab whose Handler runs this Claude session, or undefined. */
    projectOfSession: (s) => (s ? projects.find((p) => p.session === s && handlerTabs().some((t) => t.id === p.tab && t.status === 'running'))?.tab : undefined),
    /** The kanban cards (operative reports) -> the Issues tray (and the switcher badges). */
    syncIssues: (cards) => { issues.sync(cards); renderSwitcher(); },
    /** The Handler's to-do list: cb(items, { error }) now and on every change. Returns an unsubscribe. */
    onTodos(cb) { todoListeners.add(cb); if (todoSync) { try { cb(todoSync.items(), {}); } catch { /* ignore */ } } return () => todoListeners.delete(cb); },
    removeTodo: (id) => todoSync?.remove(id),
    /** Every issue the tray knows (IssueBook items, each with status and session): the Tactical room's pending reports come from here. */
    issueItems: () => issues?.book.list() ?? [],
    getBarMount, stopWire: () => els.stop.click(),
  };
  current = api2;
  pollTimer = setInterval(() => { if (!doc.hidden) refresh(); }, POLL_MS);   // a "disabled" answer stops it; a network error keeps retrying
  // /?project=<tab id> (opened by the `argent` command): select that project once the first list is in, then drop the param.
  const wanted = (() => { try { return new URL(location.href).searchParams.get('project'); } catch { return null; } })();
  refresh().then(async () => {
    if (wanted === null) return;
    if (/^[\w-]{1,40}$/.test(wanted) && handlerTabs().some((t) => t.id === wanted)) await select(wanted, { start: false });
    try { const u = new URL(location.href); u.searchParams.delete('project'); history.replaceState(null, '', u.pathname + u.search + u.hash); } catch { /* no history: fine */ }
  });
  return api2;
}
