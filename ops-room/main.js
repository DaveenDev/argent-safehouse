// Ops Room bootstrap: connects to the Wire (SSE), runs the 30 fps render loop, keeps the roster and ticker.
import { World } from './world.js';
import { Ops, STATE_LABEL, tickerText } from './state.js';
import { Renderer, colorFor } from './render.js';
import { Range } from './range.js';
import { Court } from './court.js';
import { loadRangeSettings, mountRangeSettings } from './range-settings.js';
import { Tactical } from './tactical.js';
import { Team, localStore, standbyKeys, keyOfEntity, describe } from './team.js';
import { mountTeamControl } from './team-ui.js';
import { personaOf, personaName, nameWithRole, roleOf } from './personas.js';
import { mountTacticalUI } from './tactical-ui.js';
import { agentsFrom } from './tactical-compose.js';
import { seniorTitle } from './tactical-state.js';
import { Kanban, applySnapshot } from './tactical-kanban.js';
import { InboxTracker } from './tactical-inbox.js';
import { mountDetail } from './tactical-detail.js';
import { mountKanban } from './kanban-ui.js';
import { consoleApi } from './console-api.js';
import { todoApi } from './todo-client.js';
import { todoCards } from './todo-state.js';
import { initConsolePanel, onState as onConsoleState } from './console-panel.js';
import { mountSidePanel } from './side-panel.js';
import { mountWirePanel } from './wire-panel.js';
import { mountNav } from './nav-ui.js';
import { createDossierFeed } from './dossier-feed.js';
import { createBoardClient } from './mission-board-state.js';
import { buildReport, techLabel } from './report-state.js';
import { mountCommand } from './command-ui.js';
import { mountBriefingDialog } from './briefing-dialog.js';
import { mountAccounts } from './accounts-ui.js';
import { NewsFeed, LoungeChat, StoryMemory } from './news.js';
import { Life } from './life.js';
import { WorkChat } from './work-chat.js';
import { mountLifeSettings } from './life-settings.js';
import { reducedMotion } from './motion.js';
import { mountNews } from './news-ui.js';
import { mountWork } from './work-ui.js';
import { mountMissionBoard } from './mission-board-ui.js';
import { mountProjectsPage } from './projects-page-ui.js';
import { mountMissionsPage } from './missions-page-ui.js';
import { mountAgentsPage } from './agents-page-ui.js';
import { projectHash, missionHash } from './nav-state.js';
import { mountIcons, setIconLabel } from './icons.js';
import { targetSummary, stageSummary, planTicker, LiveGate, rosterPlan, shortId, handlerLabels } from './a11y.js';
import { VIEW_LABELS, STORAGE_KEY, resolveView, detailOf, viewOfDetail, planSwitch, viewAfterFailure, tacticalDetail } from './view-mode.js';
import { AutoEnter, loadAutoEnter, saveAutoEnter, pickSession, isDelegation } from './tactical-state.js';
import { createTorFollow } from './tor-follow.js';
import { createDemo, isDemoSession, liveEvents } from './demo.js';
import { loadMap } from './map-load.js';
import { createSnapshotMerge } from './snapshot-merge.js';
import { mountWireRestart } from './wire-restart.js';

const $ = (id) => document.getElementById(id);
mountIcons();   // inline SVG icons for every [data-icon] span
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

const map = await loadMap();
if (!map) await new Promise(() => {});   // no map, nothing to draw: the notice (map-load.js) is up, and the module stays parked instead of throwing
const world = new World(map);
const ops = new Ops(world);
const r2d = new Renderer(world, $('room'));
let renderer = r2d;       // the active view: 2D (always available) or a 3D view (loaded on demand)
let r3d = null;           // the one live 3D renderer, if any
let r3dDetail = null;     // its detail: 'standard' (3D, sprite agents) or 'hd' (HD-3D, figures)
let switching = false;    // a view switch is in flight: more clicks wait
let viewIntent = '2d';    // the office view chosen or being loaded (set at the start of setView, so a room opened during the load already knows it)
let restoreView = null;   // the 3D view released while the Tactical room is up (one WebGL context at a time): rebuilt on leaving it
const currentView = () => (renderer === r3d && r3d ? viewOfDetail(r3dDetail) : restoreView ?? '2d');
const range = new Range(ops, world, loadRangeSettings());   // idle agents practise at the Range (view only)
r2d.range = range;
// Tactical Operations Room: its own 3D scene, entered by the header button or automatically when a Handler delegates
const tac = new Tactical(ops, $('room').parentElement, { root: $('tac-hud'), title: $('tac-title'), select: $('tac-session') });
const auto = new AutoEnter(loadAutoEnter());
// Lobby news: the Wire polls the publishers, we poll the Wire; idle agents in the Lounge chat about the stories (view only)
const newsFeed = new NewsFeed();
// Lounge chat: not for agents seated at a Tactical meeting; the Range leaves a chatting agent alone
const storyMemory = new StoryMemory();   // one 6 h memory of told stories for the Lounge chat and the residents
const loungeChat = new LoungeChat(ops, newsFeed, { busy: (e) => tac.active && tac.focus === e.session, memory: storyMemory });
range.hold = (h) => loungeChat.holds(h.id) || loungeChat.waiting(h);   // a chatting agent, or one waiting for a resident to come over, stays in the Lounge
// Office life: seven off-duty residents while the office is idle, bubble chatter between working agents. Decoration only:
// the residents are not in ops.ents (so not in the Roster, Wire, Kanban or counts). ?life=off switches it off, ?life=on forces it (preview).
const lifeParam = new URLSearchParams(location.search).get('life');
const life = new Life(world, ops, {
  calm: reducedMotion, idleAfterMs: () => range.idleAfterMs, stories: () => newsFeed.stories(), memory: storyMemory,
  enabled: lifeParam === 'off' ? false : lifeParam === 'on' ? true : undefined, force: lifeParam === 'on',
});
// Pickleball court room: two idle agents play 1v1 while the office is busy (the residents play 2v2 when it is idle, see life.js)
// The Training Range checkbox switches both (Range off = no 1v1 games); the residents' 2v2 stays under Office life.
const court = new Court(ops, world, { calm: reducedMotion, idleAfterMs: () => range.idleAfterMs, enabled: range.enabled });
mountRangeSettings(range, $, court);
const nav = mountNav(document);   // primary navigation (Command, Projects, ...): the view lives in the URL hash
court.hold = (h) => loungeChat.holds(h.id);
court.life = life;
court.range = range;
range.courtHolds = (sid) => court.holds(sid);
loungeChat.life = life;   // idle residents join the lounge chat too
const workChat = new WorkChat(ops, { enabled: life.enabled });
r2d.life = life;
r2d.court = court;
mountLifeSettings(life, workChat, $);
tac.onPin = () => auto.pin(tac.focus);
tac.onUnpin = () => auto.unpin();
// missions board and deploy rules (view layer only: they never change real agent state)
const kanban = new Kanban();
tac.kanban = kanban;
tac.inbox = new InboxTracker();
let dirty = true;   // declared before anything that can set it (team.onChange, refreshBoard)
const refreshBoard = () => { dirty = true; board.render(); };
const detail = mountDetail($, { kanban, ops, onChange: refreshBoard });
const board = mountKanban($, { kanban, detail, onChange: refreshBoard, onCopyId: (id, btn) => copyId(id, btn), onTodoRemove: (id) => consolePanel.removeTodo(id), getScope: () => follow.boardScope() });
const exitSubs = [];   // Accounts listens for terminal-tab exits before the console exists (its Esc handler must be mounted here, see below)
mountAccounts($, { terminal: { showTab: (id) => { nav.show('command'); return consolePanel.showTab(id); }, onTabExit: (cb) => { exitSubs.push(cb); } } });   // its Esc handler must be registered before the room's (below)
mountNews($, newsFeed);   // after mountAccounts: its Esc handler also runs before the room's
let liveProjects = [];    // running Handler project folders ({ id, folder }), kept by onConsoleState below, read by the Work drawer
mountWork($, { live: () => liveProjects });   // Work Registry drawer: same dialog pattern and Esc ordering
const projectsPage = mountProjectsPage($);   // the project list (dossier feed)
// One project's tabs (dossier board.md and mission files), mounted in the Projects page. Its tab is part of the URL hash.
const projectView = mountMissionBoard($('pj-board'), {
  onRoute: ({ project, tab }) => nav.go(projectHash(project, tab)),
  onWrite: () => feed.refresh(),
});
const missionsPage = mountMissionsPage($);   // every project's missions in groups (dossier feed)
// One mission on the Missions page: the same component, showing only that mission and its checkpoint form
const missionView = mountMissionBoard($('ms-mission'), { only: 'mission', prefix: 'mbm', onItem: (project, item) => openBoardItem(project, item), onWrite: () => feed.refresh() });
const agentsPage = mountAgentsPage($, { onReport: (card, opener) => detail.showCard(card, opener) });
const team = new Team(localStore());   // default four + agents the boss added; shared by both rooms
mountTeamControl($('roster-team'), team);
team.onChange(() => { dirty = true; });
ops.onSpawn = (op, s) => { if (!String(s.id).startsWith('demo:')) team.autoJoin(op.type); };   // a real delegation puts the specialist on the team
tac.ui = mountTacticalUI(tac, $, { detail, onDeploy: refreshBoard, team });
let tacBusy = false, tacBroken = false;   // loading / three.js or WebGL failed (then no more automatic tries)
// Right panel (Comms Hub / Roster / Activity tabs; the Briefing is a pop-up, ARG-083); the Activity tab holds the Technical activity list (the Wire ticker)
const side = mountSidePanel(document);
mountWirePanel(document, { side, onOpen: () => { muteTicker(); dirty = true; } });   // opening the tab never reads the list's history out
// Console: the Handler's terminal lives in the Chat tab, shells in the Terminal panel under the stage (xterm loads on first use)
let consoleSession;      // session id of the Claude running in the Console's Handler tab (shows a ⌨ in the roster)
const consolePanel = initConsolePanel({
  api: consoleApi((...a) => fetch(...a), document.querySelector('meta[name="argent-boss"]')?.content ?? ''),
  root: $('console'),
  side,
  todo: todoApi((...a) => fetch(...a), document.querySelector('meta[name="argent-boss"]')?.content ?? ''),   // the Handler to-do list
  // tac.table() throws until the Tactical scene has been built (it is lazy): the bar still works with just the Handler.
  agents: () => { try { return agentsFrom(tac.table(), seniorTitle); } catch { return agentsFrom([], seniorTitle); } },
  onIssueAction: (a) => onIssueAction(a),     // the boss used the Issues tray or the Handler bar (defined with the Tactical room below)
  busy: (session) => !!session && [...ops.ents.values()].some((e) => e.session === session && e.state === 'working'),   // its Handler or an operative is working: stopping asks first
});
for (const cb of exitSubs) consolePanel.onTabExit(cb);
consolePanel.onTodos((items) => { kanban.setTodoCards(todoCards(items)); refreshBoard(); });   // to-do items sit in the Kanban board
tac.issueSource = () => consolePanel.issueItems();   // the Tactical room's pending reports come from the tray's open issues
tac.ui.setConsoleRoute({ handlerSession: () => consoleSession, send: (text) => consolePanel.submitToHandler(text) });
// The Tactical route and the prompt bar follow the SELECTED project's Handler; the roster's ⌨ badge marks every running project's Handler.
const follow = createTorFollow({ panel: consolePanel, tac });   // the room shows the selected project only (tor-follow.js)
consolePanel.onSelect = (_tab, session) => { if (session !== consoleSession) { consoleSession = session; dirty = true; } follow.syncFollow(); dirty = true; feed.refresh(); };

// ───────────────────────── Command: the Handler briefing and the report panel ─────────────────────────
// A projection of two sources: the Dossier (read through the Wire's routes, dossier-feed.js) and the live Wire stream.
const LS_BRIEF = 'argent.brief.project';
let briefPick = null;   // the project the boss chose for the briefing; null: follow automatically
try { briefPick = localStorage.getItem(LS_BRIEF) || null; } catch { /* private mode: fine */ }
const feed = createDossierFeed({
  client: createBoardClient({ token: () => document.querySelector('meta[name="argent-boss"]')?.content ?? '' }),
  wanted: () => ({ pick: briefPick, tabName: consolePanel.selected() ? consolePanel.selectedName() : '', details: nav.current() === 'agents' }),   // task owners are read only while Agents shows
});
feed.subscribe(() => { dirty = true; });
document.addEventListener('visibilitychange', () => feed.visibility());
const command = mountCommand($, {
  getPick: () => briefPick,
  onPick: (id) => {
    briefPick = id;
    try { if (id) localStorage.setItem(LS_BRIEF, id); else localStorage.removeItem(LS_BRIEF); } catch { /* private mode: fine */ }
    feed.refresh();
  },
  onAction: (a) => openAction(a),
});
// The Briefing pop-up (ARG-083): command-ui.js fills it; it opens by itself once per page load (first report render below)
// and the header's Briefing button opens it again.
const briefDlg = mountBriefingDialog(document);
let wireLive = false;
/** An Action required button opens the place where the thing is handled. It never answers or approves anything, and never
 *  puts the keyboard in a terminal (a key there could answer a permission dialog). */
function openAction(a) {
  consolePanel.cancelTerminalFocus();
  if (a.go === 'board') { openBoardItem(a.project, a.ref); return; }
  if (a.go === 'mission') { nav.go(missionHash(a.project, a.ref)); return; }
  if (a.go === 'report') { detail.showCard(a.ent, document.activeElement); return; }
  nav.show('command');
  if (a.go === 'issues') { side.select('chat'); $('it-head').focus(); return; }
  const hosted = consolePanel.projectOfSession(a.session);   // its permission dialog is in that project's Handler terminal
  if (hosted) { consolePanel.showProject(hosted); return; }
  side.select('roster');
  renderer.selected = a.ent;
  lastRosterHtml = null;
  renderPanels(Date.now());
  const row = [...$('roster').querySelectorAll('.row')].find((r) => r.dataset.id === a.ent);
  if (row) row.focus(); else { $('side-tab-roster').focus(); notice(`${a.text}. Its session is not in the Roster of the selected project.`, 8000); }
}
function renderReport() {
  const snap = feed.snapshot();
  const agents = [...ops.ents.values()].filter((e) => !e.leaving).map((e) => ({
    id: e.id, session: e.session, project: ops.sessions.get(e.session)?.project ?? '', kind: e.kind, name: e.name, type: e.type, away: !!e.away, desc: e.desc ?? '',
    state: e.state === 'clearance' ? 'clearance' : stateOf(e), note: e.state === 'clearance' ? e.bubble?.text ?? '' : '', demo: String(e.session).startsWith('demo:'),
  }));
  const cards = [...kanban.cards.values()];
  const report = buildReport({ wireLive, feed: snap, agents, cards, issues: consolePanel.issueItems(), log: ops.log });
  command.render(report, { projects: snap.projects, why: snap.why });
  briefDlg.autoOpen();   // a no-op after the first time in this page load
  projectsPage.render(snap);
  missionsPage.render(snap);
  if (nav.current() === 'agents') agentsPage.render({ wireLive, feed: snap, team: team.keys, agents, cards, log: ops.log });
  nav.setInbox(report.actions.length);
  const label = techLabel(ops.log.length);
  if ($('tech-label').textContent !== label) $('tech-label').textContent = label;
}
let hostedKey = '';
onConsoleState((st) => {
  liveProjects = Array.isArray(st.projects) ? st.projects : [];
  if (st.session !== consoleSession) { consoleSession = st.session; dirty = true; }
  const k = (st.sessions ?? []).join(',');
  if (k !== hostedKey) { hostedKey = k; dirty = true; }
});
{   // the devtools handle exists only on a page opened with ?debug or ?stats: nothing else in the page (or an extension) can reach the live state through it
  const q = new URLSearchParams(location.search);
  if (q.has('debug') || q.has('stats')) window.argent = { ops, world, range, court, newsFeed, life, get loungeChat() { return loungeChat; }, get renderer() { return renderer; }, stats: () => stats() };
}

// ───────────────────────── the Wire ─────────────────────────

let source = null;
let retryMs = 1000;
const snapshotMerge = createSnapshotMerge();
/** /stream needs the boss token, which EventSource cannot send: trade it for a one-use ticket (POST /stream/ticket), as the console does.
 *  A ticket is used up by one connection, so on an error the page closes the source and asks for a new ticket (backoff 1 s to 15 s). */
async function connect() {
  let ticket = '';
  try {
    const r = await fetch('/stream/ticket', { method: 'POST', headers: { 'X-Argent-Boss': document.querySelector('meta[name="argent-boss"]')?.content ?? '' } });
    if (r.ok) ticket = String((await r.json())?.ticket ?? '');
  } catch { /* the Wire is down: retry below */ }
  if (!ticket) { setConn(false); setTimeout(connect, retryMs); retryMs = Math.min(retryMs * 2, 15000); return; }
  source = new EventSource(`/stream?ticket=${encodeURIComponent(ticket)}`);
  source.addEventListener('snapshot', (m) => {
    const { events, now } = JSON.parse(m.data);
    muteTicker();   // a snapshot replays old lines: they are not news
    const keepDemo = [...ops.sessions.keys()].some((k) => k.startsWith('demo:'));
    const plan = snapshotMerge.plan(liveEvents(events));   // the first snapshot builds the office; one after a reconnect only adds what the page missed
    if (plan.reset && !keepDemo) { ops.reset(); kanban.cards.clear(); }
    const skew = Date.now() - (now ?? Date.now());
    applySnapshot(ops, kanban, plan.events, skew);
    ops.settle(Date.now());
    kanban.observe(ops, Date.now());
    consolePanel.syncIssues(kanban.cards.values());
    setConn(true);
    dirty = true;
  });
  source.onmessage = (m) => {
    try { const ev = JSON.parse(m.data); snapshotMerge.note(isDemoSession(ev?.session) ? null : ev?.at); if (!isDemoSession(ev?.session)) onEvent(ev); } catch { /* ignore bad frame */ }   // the demo prefix is for the local demo only
  };
  source.onopen = () => { setConn(true); retryMs = 1000; };
  source.onerror = () => { setConn(false); source.close(); setTimeout(connect, retryMs); retryMs = Math.min(retryMs * 2, 15000); };
}

function onEvent(ev) {
  ev.at = Date.now();
  const before = ops.log[0];
  if (ev.event === 'inbox_queued' || ev.event === 'inbox_delivered') {      // the Wire echoing the inbox: not office activity
    const u = tac.inbox.onEvent(ev);
    if (u) tac.chat.setStatus(u.ref, u.state);
    if (u?.state === 'delivered') tac.armReply(ev.session, ev.via ?? 'UserPromptSubmit');      // the Handler has the message: the Stop that answers it is the reply (via: see ReplyGate)
    return;
  }
  if (ev.event === 'console_bound' || ev.event === 'console_waiting') {      // the Console's Handler: not office activity
    consolePanel.onWireEvent(ev);
    return;
  }
  ops.apply(ev);
  kanban.observe(ops, ev.at);
  kanban.onEvent(ev);   // report / issues / concerns on SubagentStop or PostToolUse Agent/Task
  if (ev.report || ev.issues) consolePanel.syncIssues(kanban.cards.values());   // new operative issues -> the Chat tab's Issues tray
  consolePanel.onWireEvent(ev);                                                 // the Handler's own turn (prompt, Stop) -> its status line
  tac.onHandlerPrompt(ev); tac.onHandlerStop(ev);                                                // a Stop after a boss message: the Handler's reply, Transcript only
  range.onEvent(ev);   // same call stack: any non-Stop event ends training this frame
  court.onEvent(ev);   // ... and takes a pickleball player off the court
  loungeChat.onEvent(ev);   // an agent that gets work leaves the Lounge chat at once
  workChat.onEvent(ev, Date.now());   // live events only (never a snapshot replay): handoff and review bubbles, view only
  if (isDelegation(ev)) tac.lastDelegating = ev.session;
  const go = auto.onEvent(ev, { officeShown: officeVisible() });   // an automatic entry never pulls the boss off another page
  // a delegation of another project never pulls the room or the boss away
  if (go && !tacBroken && follow.autoAllowed(go.session)) { if (go.action === 'enter') enterTactical(go.session); else if (!tac.ui?.busy()) tac.setSession(go.session); }
  if (ops.log[0] !== before && ops.log[0]?.kind === 'alert') chime();
  dirty = true;
}

const wireRestart = mountWireRestart({ doc: document, anchor: $('conn'), bridge: window.argentDesktop });   // desktop app only

function setConn(live) {
  wireRestart.setLive(live);
  const c = $('conn'), text = live ? 'Wire live' : 'Wire offline · retrying', label = c.querySelector('span');
  c.className = `badge ${live ? 'live' : 'off'}`;
  if (label.textContent !== text) label.textContent = text;   // live region: setting the same text again would be announced again
  if (wireLive !== live) { wireLive = live; dirty = true; if (live) feed.refresh(); }
}

// ───────────────────────── demo (local only) ─────────────────────────

const demo = createDemo({
  button: $('demo'), badge: $('demo-badge'), onEvent, sessionIds: () => [...ops.sessions.keys()],
  loadText: async () => (await fetch('demo.jsonl')).text(),
});
const toggleDemo = demo.toggle;
$('demo').addEventListener('click', toggleDemo);
$('empty-demo').addEventListener('click', toggleDemo);   // the quiet office offers the same recorded run (also under Settings, Developer)

// News polling: on load and every 10 min. Demo and replay sessions get canned stories and never touch the network.
const isCanned = () => [...ops.sessions.keys()].some((k) => k.startsWith('demo:') || k.startsWith('replay-'));
setInterval(() => newsFeed.setCanned(isCanned()), 1000);
newsFeed.setCanned(isCanned());
newsFeed.start();   // every 10 min; an empty first poll is retried after 30 s, 60 s and 120 s

// ───────────────────────── sound cue ─────────────────────────

let soundOn = false, audio = null;
$('sound').addEventListener('click', () => {
  soundOn = !soundOn;
  setIconLabel($('sound'), soundOn ? 'bell' : 'bell-off', '');   // aria-pressed says on or off; the label stays the same
  $('sound').setAttribute('aria-pressed', String(soundOn));
  if (soundOn) { audio ??= new AudioContext(); chime(); }
});
function chime() {
  if (!soundOn || !audio) return;
  const t = audio.currentTime;
  for (const [i, f] of [[0, 880], [1, 1320]]) {
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = 'triangle'; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t + i * 0.14);
    g.gain.exponentialRampToValueAtTime(0.18, t + i * 0.14 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.14 + 0.25);
    o.connect(g).connect(audio.destination); o.start(t + i * 0.14); o.stop(t + i * 0.14 + 0.3);
  }
}

// ───────────────────────── panels ─────────────────────────

let lastTickerTop;   // the newest Wire line already in the ticker
let lastRosterHtml = null;
const tickerEl = $('ticker');
const tickerGate = new LiveGate();   // the ticker is a live region, but stays quiet while it is (re)filled
let tickerTimer = 0;

function timer(e, now) {
  if (!e.missionStart) return '';
  const ms = (e.missionEnd ?? now) - e.missionStart;
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

function stateOf(e) { return e.away ? 'away' : e.state; }

/** `dis` ({ primary, secondary }) is set for Handlers whose project is shared by several sessions: what it is doing, plus the short id. */
function rowHtml(e, project, dis = null) {
  const st = stateOf(e);
  const key = e.kind === 'handler' ? 'handler' : keyOfEntity(e);
  const name = personaName(key, e.kind === 'handler' ? 'Handler' : e.name);   // the persona; the role stays in the meta line
  const where = dis ? dis.primary : e.kind === 'handler' ? `${roleOf(key)}${project ? ` · ${project}` : ''}` : (personaOf(key) ? roleOf(key) : e.type);
  const hosted = e.kind === 'handler' && !!consolePanel.projectOfSession(e.session);   // runs in the Console (any project)
  const sum = targetSummary(e);          // a short phrase; the full text stays in the tooltip
  const stateWord = st === 'away' ? 'away' : STATE_LABEL[st] ?? st;
  const label = dis ? `${name}${hosted ? ' (in the Console)' : ''}, ${dis.primary}, session ${dis.secondary}, ${stateWord}` : `${name}${hosted ? ' (in the Console)' : ''}, ${where ?? ''}, ${stateWord}${sum && sum.length <= 32 ? `, ${sum}` : ''}`;
  return `<div class="row ${e.kind === 'op' ? 'op' : ''} ${renderer.selected === e.id ? 'sel' : ''}" data-id="${e.id}" role="button" tabindex="0" aria-pressed="${renderer.selected === e.id}" aria-label="${esc(label)}">
    <span class="dot" style="background:${colorFor(e.type)}"></span>
    <span class="name">${esc(name)}${hosted ? ' <span class="console-hosted" title="Runs in the Console" aria-hidden="true">⌨</span>' : ''} <span class="meta-inline" style="color:var(--muted);font-weight:400">· ${esc(where ?? '')}</span></span>
    <span class="timer" data-t="${e.id}"></span>
    <span class="meta"${e.target ? ` title="${esc(e.target)}"` : ''}><span class="state ${st}">${esc(st === 'away' ? 'away 💤' : STATE_LABEL[st] ?? st)}</span>${sum ? ` · ${esc(sum)}` : ''}</span>
    ${dis ? `<span class="sidline">${esc(project ?? 'unknown project')} · ${esc(dis.secondary)}</span>` : ''}
    ${e.branch || e.cover ? `<span class="branch">⎇ ${esc(e.branch ?? e.cover)}</span>` : ''}
  </div>`;
}

function renderPanels(now) {
  const teams = follow.rosterTeams(ops.roster());   // the selected project's team only
  const labels = handlerLabels(teams, ops.log);   // only sessions that share a project
  let html = teams.length
    ? teams.map(({ session, handler, ops: list }) => `
      <div class="team">
        <div class="team-head"><b>${esc(session.project ?? 'unknown project')}</b><button type="button" class="sid" data-sid="${esc(session.id)}" aria-label="Copy session id ${esc(shortId(session.id))}" title="Copy session id: ${esc(session.id)}">${esc(shortId(session.id))}</button></div>
        ${rowHtml(handler, session.project, labels.get(session.id))}
        ${list.map((o) => rowHtml(o, session.project)).join('')}
      </div>`).join('')
    : '<p class="none">No operatives on duty.</p>';

  const standby = standbyKeys(team.keys, [...ops.ents.values()].map((e) => (e.kind === 'handler' ? 'handler' : keyOfEntity(e))));
  if (standby.length) {
    html += `<div class="team standby-team"><div class="team-head"><b>Standby</b><span>not on duty</span></div>${standby.map((k) => `<div class="srow" aria-label="${esc(k)}, standby" title="${esc(describe(k))}"><span class="dot" style="background:${colorFor(k)}"></span><span class="name">${esc(personaName(k, k.charAt(0).toUpperCase() + k.slice(1)))}${personaOf(k) ? ` <span class="meta-inline" style="color:var(--muted);font-weight:400">· ${esc(roleOf(k))}</span>` : ''}</span><span class="state">${team.sourceOf(k) === 'spawned' ? 'spawned · standby' : 'standby'}</span></div>`).join('')}</div>`;
  }

  // The markup (clocks aside) only changes when something happens: then rebuild and keep keyboard focus by data-id.
  // Otherwise only the clocks move, so the list is not replaced every second (focus, hover and tooltips stay put).
  if (rosterPlan(html, lastRosterHtml) === 'rebuild') {
    const focusId = document.activeElement?.closest?.('#roster .row')?.dataset.id;
    const focusSid = document.activeElement?.closest?.('#roster .sid')?.dataset.sid;
    $('roster').innerHTML = html; lastRosterHtml = html;
    if (focusId) $('roster').querySelector(`.row[data-id="${CSS.escape(focusId)}"]`)?.focus();
    else if (focusSid) $('roster').querySelector(`.sid[data-sid="${CSS.escape(focusSid)}"]`)?.focus();
  }
  for (const t of $('roster').querySelectorAll('.timer[data-t]')) {
    const next = timer(ops.ents.get(t.dataset.t) ?? {}, now);
    if (t.textContent !== next) t.textContent = next;
  }

  const waiting = [...ops.ents.values()].filter((e) => e.state === 'clearance' && !e.leaving).length;
  $('clearance').hidden = !waiting;
  if ($('clearance-n').textContent !== String(waiting)) $('clearance-n').textContent = waiting;   // live region: change only with the count
  $('empty').hidden = ops.sessions.size > 0 || tac.active;

  renderTicker(now);
  renderStageLabel(now);
  renderReport();
}

const tickerLi = (l, now) => `<li class="${esc(l.kind)} ${now - l.at < 3000 ? 'fresh' : ''}${l.demo ? ' demo' : ''}"><time>${hhmm(l.at)}</time><span class="who">${esc(l.who)}</span><span class="what">${esc(tickerText(l))}</span></li>`;

/** The ticker is a polite live region (additions only): new lines go in at the top instead of rebuilding the list. */
function renderTicker(now) {
  const plan = planTicker(ops.log, lastTickerTop);
  if (plan.mode === 'add') {
    tickerEl.insertAdjacentHTML('afterbegin', plan.added.map((l) => tickerLi(l, now)).join(''));
    while (tickerEl.children.length > ops.log.length) tickerEl.lastElementChild.remove();
  } else if (plan.mode === 'rebuild') {         // log reset or replayed (or more lines than fit): rebuild with announcements off
    muteTicker();
    tickerEl.innerHTML = ops.log.map((l) => tickerLi(l, now)).join('');
  }
  lastTickerTop = ops.log[0];
  if (tickerGate.rendered()) {                  // the (re)fill is on screen: allow announcements again shortly after
    clearTimeout(tickerTimer);
    tickerTimer = setTimeout(() => tickerEl.setAttribute('aria-live', tickerGate.arm() ? 'polite' : 'off'), 800);
  }
}
function muteTicker() { tickerGate.mute(); clearTimeout(tickerTimer); tickerEl.setAttribute('aria-live', 'off'); }

// ───────────────────────── canvas text summary ─────────────────────────

let stageLabel = '', stageAt = 0;
/** The canvases are pictures: give them a one-line text of what they show. Checked about once a second, set only when it changes. */
function renderStageLabel(now) {
  if (now - stageAt < 1000) return;
  stageAt = now;
  const label = tac.active
    ? stageSummary(tac.tableMembers ?? [], 'tactical')
    : stageSummary(ops.ents.values(), currentView());
  const targets = [$('room'), $('room3d'), tac.active ? tac.canvas : null];
  if (label === stageLabel && targets.every((c) => !c || c.getAttribute('aria-label') === label)) return;
  stageLabel = label;
  for (const c of targets) if (c) { c.setAttribute('role', 'img'); c.setAttribute('aria-label', label); }
}

function toggleRow(row) {
  renderer.selected = renderer.selected === row.dataset.id ? null : row.dataset.id;
  dirty = true;
}
$('roster').addEventListener('click', (ev) => {
  const sid = ev.target.closest('.sid');
  if (sid) { copyId(sid.dataset.sid, sid); return; }
  const row = ev.target.closest('.row');
  if (ev.target.closest('.console-hosted')) { nav.show('command'); consolePanel.focusHandler(consolePanel.projectOfSession(ops.ents.get(row?.dataset.id)?.session)); return; }   // the ⌨ badge: jump to that project's Handler in the Chat tab (the Roster may be on the Agents page)
  if (row) toggleRow(row);
});
$('roster').addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter' && ev.key !== ' ') return;
  const row = ev.target.closest?.('.row');
  if (!row || ev.target !== row) return;
  ev.preventDefault();
  toggleRow(row);
});

// ───────────────────────── hover tooltip ─────────────────────────

const stageEl = $('room').parentElement;
let pointer = null;
stageEl.addEventListener('mousemove', (ev) => { const r = stageEl.getBoundingClientRect(); pointer = { x: ev.clientX - r.left, y: ev.clientY - r.top }; });
stageEl.addEventListener('mouseleave', () => { pointer = null; renderer.hover = null; $('tip').hidden = true; });
stageEl.addEventListener('click', (ev) => {
  if (ev.target.closest('button')) return;    // camera and panel buttons are not clicks on the floor
  if (dragged) { dragged = false; return; }   // the end of a camera drag is not a click
  if (renderer.hover && life.byId.has(renderer.hover)) return;   // ambient staff are not selectable
  if (renderer.hover) {
    const hit = ops.ents.get(renderer.hover);
    renderer.selected = renderer.selected === renderer.hover ? null : renderer.hover; dirty = true;
    const hostTab = hit?.kind === 'handler' ? consolePanel.projectOfSession(hit.session) : undefined;
    if (hostTab) consolePanel.focusHandler(hostTab);   // a Console Handler: jump to its project's terminal
    return;
  }
  const p = local(ev);   // no agent under the click: the conference table opens the Tactical view (the T key does the same)
  if (tableClickable() && !renderer.hitTest(ops, p.x, p.y) && renderer.hitTable(p.x, p.y)) { tacBroken = false; enterTactical(); }
});

// ───────────────────────── 3D camera controls ─────────────────────────
// Mouse: left-drag pans, right-drag (or Shift+left) rotates/tilts. Touch: one finger rotates,
// pinch zooms and pans. Wheel or pinch: zoom 1×–2.5× in 3D (limited, never very close), up to a face close-up in HD-3D.
// Keys: Q / E turn 90°, + / − zoom, 0 resets, F (HD-3D) face close-up of the selected agent; double-click an agent for the same.
// Only the 3D renderers have a camera to move.

const cam = () => (!tac.active && officeVisible() && renderer.orbit ? renderer : null);
const touches = new Map();    // pointerId -> {x, y}
let drag = null, dragged = false;
const local = (ev) => { const r = stageEl.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };

stageEl.addEventListener('pointerdown', (ev) => {
  if (!cam() || ev.target.closest('button')) return;
  touches.set(ev.pointerId, local(ev));
  drag = { ...local(ev), moved: 0, pan: ev.pointerType !== 'touch' && ev.button === 0 && !ev.shiftKey, pinch: touches.size === 2 ? pinchOf() : null };
  dragged = false;
});
stageEl.addEventListener('pointermove', (ev) => {
  if (!drag || !touches.has(ev.pointerId) || !cam()) return;
  const p = local(ev), prev = touches.get(ev.pointerId);
  touches.set(ev.pointerId, p);
  if (touches.size === 2) {                     // pinch: zoom around the midpoint, and pan with it
    const now = pinchOf();
    if (drag.pinch) {
      cam().zoomAt(now.d / drag.pinch.d, now.x, now.y);
      cam().pan(drag.pinch.x, drag.pinch.y, now.x, now.y);
    }
    drag.pinch = now; dragged = true;
    return;
  }
  drag.moved += Math.abs(p.x - prev.x) + Math.abs(p.y - prev.y);
  if (drag.moved < 5) return;                   // small wobble during a click: not a drag
  if (!dragged) { dragged = true; stageEl.setPointerCapture(ev.pointerId); stageEl.classList.add('dragging'); }
  if (drag.pan) cam().pan(prev.x, prev.y, p.x, p.y);
  else cam().orbit(p.x - prev.x, p.y - prev.y);
});
function endDrag(ev) {
  touches.delete(ev.pointerId);
  if (touches.size === 0) { drag = null; stageEl.classList.remove('dragging'); }
  else if (drag) drag.pinch = null;
}
stageEl.addEventListener('pointerup', endDrag);
stageEl.addEventListener('pointercancel', endDrag);
function pinchOf() {
  const [a, b] = [...touches.values()];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
}
stageEl.addEventListener('wheel', (ev) => {
  if (!cam()) return;
  ev.preventDefault();
  const p = local(ev);
  cam().zoomAt(Math.exp(-Math.max(-200, Math.min(200, ev.deltaY)) * 0.0018), p.x, p.y);
}, { passive: false });
stageEl.addEventListener('contextmenu', (ev) => { if (cam()) ev.preventDefault(); });

const TURN = Math.PI / 2;
function camAction(a) {
  const c = cam();
  if (!c) return;
  if (a === 'left') c.turn(-TURN);
  else if (a === 'right') c.turn(TURN);
  else if (a === 'in') c.zoomAt(1.4);
  else if (a === 'out') c.zoomAt(1 / 1.4);
  else if (a === 'home') c.resetView();
  else if (a === 'focus') { if (renderer.selected) c.focusOn?.(renderer.selected); }   // HD-3D only: face close-up of the selected agent
}
// HD-3D: double-click an agent (or its name label) for a face-level close-up; Home (0) restores the default view.
stageEl.addEventListener('dblclick', (ev) => {
  if (ev.target.closest('button') || !cam() || !renderer.focusOn) return;
  const p = local(ev), e = renderer.hitTest(ops, p.x, p.y);
  if (!e || !renderer.focusOn(e.id)) return;
  if (!life.byId.has(e.id)) renderer.selected = e.id;   // ambient staff are not selectable, but they can be looked at
  dirty = true;
});
$('camera').addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b) camAction(b.dataset.cam); });
window.addEventListener('keydown', (ev) => {
  if (!cam() || ev.ctrlKey || ev.metaKey || ev.altKey || ev.target.closest?.('input, textarea, select')) return;
  const a = { q: 'left', e: 'right', '+': 'in', '=': 'in', '-': 'out', _: 'out', 0: 'home', f: 'focus' }[ev.key.toLowerCase()];
  if (a) { camAction(a); ev.preventDefault(); }
});

// The conference table of the Tactical Ops Room (map zone 'briefing') is a button for the Tactical view.
const tableClickable = () => !tac.active && !tacBusy && officeVisible() && !!renderer.hitTable;
function showTableTip(tip) {
  tip.innerHTML = '<b>Tactical Ops Room</b> <span style="color:var(--muted)">· Click to enter the Tactical Ops Room (or press T)</span>';
  tip.style.left = `${Math.min(Math.max(pointer.x, 120), stageEl.clientWidth - 120)}px`;
  tip.style.top = `${Math.max(pointer.y, 60)}px`;
  tip.hidden = false;
}

function updateTip(now) {
  const tip = $('tip');
  const e = pointer ? renderer.hitTest(ops, pointer.x, pointer.y) : null;
  renderer.hover = e?.id ?? null;
  const onTable = !e && tableClickable() && pointer && renderer.hitTable(pointer.x, pointer.y);   // an agent always wins over the table
  stageEl.style.cursor = (e && e.kind !== 'resident') || onTable ? 'pointer' : !renderer.orbit ? 'default' : drag && dragged ? 'grabbing' : 'grab';
  if (onTable) { showTableTip(tip); return; }
  if (!e) { tip.hidden = true; return; }
  if (e.kind === 'resident') {   // ambient staff (life.js): no session, no mission
    tip.innerHTML = `<b>${esc(e.name)}</b> <span style="color:var(--muted)">· Off-duty staff (ambient)</span>`;
    const p = renderer.screenOf(e), stage = stageEl.getBoundingClientRect();
    tip.style.left = `${Math.min(Math.max(p.x, 120), stage.width - 120)}px`;
    tip.style.top = `${Math.max(p.y - 20, 120)}px`;
    tip.hidden = false;
    return;
  }
  const s = ops.sessions.get(e.session);
  const st = stateOf(e);
  const rows = [
    ['state', st === 'away' ? `away since ${hhmm(s.lastAt)}` : STATE_LABEL[st] ?? st],
    ['project', s?.project],
    e.kind === 'op' ? ['type', e.type] : null,
    ['target', targetSummary(e)],
    ['cover', e.branch ?? e.cover ?? (e.kind === 'op' ? 'none (not in a worktree)' : null)],
    ['mission', timer(e, now)],
    ['session', String(e.session).slice(-12)],
  ].filter((r) => r && r[1]);
  tip.innerHTML = `<b>${esc(nameWithRole(e.kind === 'handler' ? 'handler' : keyOfEntity(e), e.kind === 'handler' ? 'Handler' : e.name))}</b>${e.desc ? ` <span style="color:var(--muted)">· ${esc(e.desc)}</span>` : ''}
    <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
  const p = renderer.screenOf(e);
  const stage = stageEl.getBoundingClientRect();
  tip.style.left = `${Math.min(Math.max(p.x, 120), stage.width - 120)}px`;
  tip.style.top = `${Math.max(p.y - 20, 120)}px`;
  tip.hidden = false;
}

// ───────────────────────── loop (≤30 fps, paused when hidden) ─────────────────────────

const FRAME_MS = 1000 / 30;
let lastFrame = 0, lastPanel = 0, lastSim = performance.now();

// Simulation runs on wall-clock time, separate from drawing, so throttled tabs keep up.
function simulate() {
  const t = performance.now();
  const dt = Math.min(5, (t - lastSim) / 1000);
  lastSim = t;
  if (dt > 0) { ops.tick(dt, Date.now()); court.update(dt, Date.now()); range.update(dt, Date.now()); loungeChat.update(Date.now()); life.update(dt, Date.now()); workChat.update(Date.now()); kanban.observe(ops, Date.now()); }
}
setInterval(simulate, 250);

// HD-3D and 2D draw on demand: renderer.frame() syncs every tick but only draws when something changed or something is
// animating (see demand.js and office-demand.js), and returns false when it skipped the draw. A quiet 2D office redraws about once a second.
// `fps` therefore counts drawn frames: idle and typing figures redraw about every 160 ms (a few fps); it reads 0 only with
// reduced motion or when everyone is away.
let officeShown = false;
document.addEventListener('visibilitychange', () => { if (!document.hidden) renderer.invalidate?.(); });
document.fonts?.ready.then(() => renderer.invalidate?.());   // labels redraw once the web font is in, even in a quiet office

function loop(t) {
  requestAnimationFrame(loop);
  if (document.hidden || t - lastFrame < FRAME_MS - 2) return;
  lastFrame = t;
  simulate();
  const now = Date.now();
  let drew = false;
  if (!officeVisible()) { officeShown = false; /* another page is shown: the office and the Tactical room are not drawn */ }
  else if (tac.active) { officeShown = false; tac.frame(now, t / 1000); drew = true; }
  else {   // the office does not render while the Tactical Ops Room is up
    if (dirty || !officeShown) renderer.invalidate?.();   // an event, or the office coming back from under the board or Tactical
    officeShown = true;
    drew = renderer.frame(ops, now, t / 1000) !== false;
    updateTip(now);
  }
  if (drew) frames++;
  if (dirty || now - lastPanel > 1000) {
    renderPanels(now); lastPanel = now; dirty = false;
    board.render(now);
    fps = frames; frames = 0;
    if (showStats) $('stats').textContent = statsLine();
  }
  $('clock').textContent = hhmm(now);
}

// ───────────────────────── 2D / 3D view switch ─────────────────────────
// 3D is optional: three.js loads only when 3D is chosen, and switching back to 2D
// disposes the WebGL context so a weak machine gets its memory back.

const params = new URLSearchParams(location.search);
const showStats = params.has('stats');
let fps = 0, frames = 0;

function stats() {
  const mem = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null;
  return { view: tac.active ? 'tactical' : currentView(), fps, heapMB: mem, ...((tac.active ? tac.stats() : renderer.stats?.()) ?? {}) };
}
function statsLine() {
  const s = stats();
  return [`${(VIEW_LABELS[s.view] ?? s.view).toUpperCase()}`, `${s.fps} fps`, s.heapMB != null ? `heap ${s.heapMB} MB` : null,
    s.calls != null ? `${s.calls} draws` : null, s.triangles != null ? `${(s.triangles / 1000).toFixed(1)}k tris` : null]
    .filter(Boolean).join(' · ');
}

// The view to open with: ?view=2d|3d|hd3d, else what was chosen last time, else HD-3D (view-mode.js). An old stored '3d' is still the sprite 3D.
function savedView() {
  let stored = null;
  try { stored = localStorage.getItem(STORAGE_KEY); } catch { /* private mode: fine */ }
  return resolveView(params.get('view'), stored);
}

const viewButtons = () => [...$('view').querySelectorAll('button[data-view]')];
const lockViewSwitch = (on) => { for (const b of viewButtons()) b.disabled = on; $('view').setAttribute('aria-busy', String(!!switching)); };
const paintViewSwitch = (mode) => { for (const b of viewButtons()) b.setAttribute('aria-pressed', String(b.dataset.view === mode)); };

/**
 * Switch the office view: 2D, 3D (sprite agents) or HD-3D (figures). Both 3D views load lazily and only one 3D renderer is
 * alive at a time: a switch frees the live one (planSwitch) before it builds the next. A WebGL or module failure in either
 * 3D view falls back to 2D with a notice and remembers 2D.
 */
async function setView(mode, remember = true) {   // remember false: the view came from the default, so neither it nor a failure fallback is stored
  if (switching) return;
  const plan = planSwitch(mode, r3dDetail);
  mode = plan.mode;
  viewIntent = mode;
  switching = true; lockViewSwitch(true);
  try {
    if (remember) { try { localStorage.setItem(STORAGE_KEY, mode); } catch { /* private mode: fine */ } }
    if (plan.dispose) {   // the old 3D renderer goes first (2D shows meanwhile)
      const prev = renderer;
      renderer = r2d; renderer.selected = prev.selected; renderer.hover = null;
      r3d.dispose(); r3d = null; r3dDetail = null;
    }
    if (plan.create) {
      notice(`Loading ${VIEW_LABELS[mode]}…`, 2500);
      try {
        const { createRenderer3D } = await import('./render3d.js');
        // a canvas whose WebGL context was released can't get a new one: start from a fresh element
        const old = $('room3d'), fresh = old.cloneNode(false);
        old.replaceWith(fresh);
        r3d = await createRenderer3D(world, fresh, $('overlay3d'), { detail: plan.detail });
        r3dDetail = plan.detail;
        r3d.range = range;
        r3d.life = life;
        r3d.court = court;
      } catch (err) {
        console.warn(`${VIEW_LABELS[mode]} view unavailable, staying in 2D:`, err);
        notice(`${VIEW_LABELS[mode]} view unavailable (${err.message}). Showing 2D.`);
        mode = viewAfterFailure();
        if (remember) { try { localStorage.setItem(STORAGE_KEY, mode); } catch { /* ignore */ } }
      }
    }
    const held = tac.active && r3d ? mode : null;   // the Tactical room opened while this view was loading: it has its own WebGL context, so this one is freed again
    if (held) { r3d.dispose(); r3d = null; r3dDetail = null; restoreView = held; }
    const three = !!detailOf(mode) && !!r3d;
    if (!three) mode = '2d';
    if (held) mode = held;   // the chosen view stays the intent (and the pressed button); the room is up, so the office shows 2D meanwhile
    viewIntent = mode;   // after a failed HD-3D load this is 2D: the Tactical room then seats sprites
    const prev = renderer;
    renderer = three ? r3d : r2d;
    renderer.selected = prev.selected; renderer.hover = null;
    $('room').hidden = three;
    $('room3d').hidden = !three;
    $('overlay3d').hidden = !three;
    $('camera').hidden = !three;
    stageEl.classList.toggle('three', three);
    paintViewSwitch(mode);
    stageAt = 0;
    renderer.resize();
    dirty = true;
  } finally {
    switching = false;
    syncOffice();
  }
}

// ───────────────────────── Tactical Operations Room ─────────────────────────

/** Show the office canvases for the current view, or none of them while the Tactical Ops Room is up. */
function syncOffice() {
  const three = renderer === r3d && !!r3d, t = tac.active;
  $('room').hidden = three || t;
  $('room3d').hidden = !three || t;
  $('overlay3d').hidden = !three || t;
  $('camera').hidden = !three || t;
  lockViewSwitch(t || tacBusy || switching);
  stageEl.classList.toggle('tactical', t);
  stageAt = 0;   // new view: refresh the canvas text at once
  const b = $('tac');   // kept for its label and state but always hidden: the table click enters, the door button leaves
  const exitBtn = $('tac-exit');
  exitBtn.hidden = !t;
  exitBtn.disabled = tacBusy;
  b.querySelector('.full').textContent = t ? '← Back to Ops Room' : 'Enter Tactical Operations Room';
  b.querySelector('.short').textContent = t ? '← Ops Room' : 'Tactical Ops';
  b.setAttribute('aria-pressed', String(t));
  b.disabled = tacBusy;
  $('empty').hidden = ops.sessions.size > 0 || t;
}

/** The Tactical room has its own WebGL context, so while it is up the office 3D renderer is freed (its view is kept in restoreView). */
function releaseOffice3d() {
  if (!r3d) return;
  restoreView = viewOfDetail(r3dDetail);
  const prev = renderer;
  renderer = r2d; renderer.selected = prev.selected; renderer.hover = null;
  r3d.dispose(); r3d = null; r3dDetail = null;
}

async function enterTactical(sessionId = null) {
  if (tac.active || tacBusy) return;
  nav.show('command');   // the room lives in the Office panel: auto-enter and View / Ask bring Command forward first
  tacBusy = true; syncOffice();
  // An issue of a console project selects that project first. An external session (no project tab) keeps the selection and gets the room as it is.
  const hosted = sessionId ? await follow.selectProjectOf(sessionId) : false;
  const following = !!consolePanel.selected() && (hosted || !sessionId);     // a project is selected: the room shows its table (empty and labelled while it has no session)
  try {
    // the room seats low-poly figures in HD-3D and pixel sprites in 2D and 3D (view-mode.js tacticalDetail)
    await tac.enter(following ? null : sessionId ?? pickSession([...ops.sessions.values()].map((s) => ({ id: s.id, lastAt: s.lastAt, hasHandler: !!ops.ents.get(s.handler) })), tac.lastDelegating), { detail: tacticalDetail(viewIntent) });
    if (following) follow.syncFollow(); else tac.unfollow();
  } catch (err) {
    console.warn('Tactical Operations Room unavailable, staying in the office:', err);
    tacBroken = true;
    notice(`Tactical Operations Room unavailable (${err.message}). Staying in the office.`);
    tacBusy = false; syncOffice(); wantedIssue = null;
    return;
  }
  tacBusy = false;
  auto.entered();
  $('tip').hidden = true;
  releaseOffice3d();
  syncOffice();
  dirty = true;
  if (wantedIssue) { const w = wantedIssue; wantedIssue = null; follow.showIssue(w.issue, w); }   // View / Ask opened the room: now explain, or open the question
}

// View / Ask in the Issues tray: switch to the issue's project, then to the Tactical room right away (same as the table click).
// View lets the issue's owner explain it; Ask puts "Re: issue #N <title>: " in the composer and sends nothing.
// Other tray actions and bar messages only quiet the room.
let wantedIssue = null;   // { issue, ask }: an issue to show once the room has finished loading
async function openIssue(issue, ask) {
  await follow.selectProjectOf(issue.session);     // another project's issue: select it first (the room never changes project by itself)
  follow.showIssue(issue, { ask });
}
function onIssueAction(a) {
  const ask = a.type === 'ask';
  const explain = ask || (a.type === 'view' && a.open);
  if (!explain || !a.issue) { if (tac.active) tac.bossAction(a.type); return; }
  if (tac.active) { nav.show('command'); tac.bossAction(a.type); openIssue(a.issue, ask); return; }
  if (tacBroken) return;       // the room already failed to load (its notice was shown once): no repeated notice on every click, a table click or the T key retries
  wantedIssue = { issue: a.issue, ask };
  if (!tacBusy) enterTactical(a.issue.session ?? null);     // when it is still loading, enterTactical picks wantedIssue up at its end
}

function exitTactical() {
  if (!tac.active) return;
  detail.hide();
  auto.exited({ manual: true, session: tac.focus });
  tac.exit();
  syncOffice();
  renderer.resize();
  dirty = true;
  if (restoreView && !switching) { const v = restoreView; restoreView = null; setView(v, false); }   // the office 3D view comes back (2D shows meanwhile); not a new choice, so nothing is stored
  // The room's controls (the door, the composer) just hid: focus fell to the page body, so give it to the main area
  // (focus that sits on a control outside the room stays where it is).
  if (!document.activeElement || document.activeElement === document.body) $('main').focus({ preventScroll: true });
}

// #tac stays in the page (hidden) and keeps its label state in syncOffice; nothing shows it now.
$('tac').addEventListener('click', () => { if (tacBusy) return; if (tac.active) exitTactical(); else { tacBroken = false; enterTactical(); } });
// The door in the room's top-right corner: back to the office (exitTactical moves the focus).
$('tac-exit').addEventListener('click', () => { if (tacBusy || !tac.active) return; exitTactical(); });
// T enters the room from the keyboard (the table click has no keyboard equivalent). Same gates as the table click, and never while
// typing, with a modifier, held down, or with a dialog, popover or card open (Accounts and News are aria-modal; Settings and the
// team popover are listed by id/class; the detail card and the Kanban board have their own checks).
const isTKey = (ev) => ev.key.toLowerCase() === 't' || (ev.code === 'KeyT' && !/^[a-z]$/i.test(ev.key));   // also the T key of a non-Latin layout
// A dialog counts as open only when nothing around it is hidden: the New session card has no hidden attribute of its own.
const dialogOpen = () => [...document.querySelectorAll('[aria-modal="true"]:not([hidden]), .team-pop:not([hidden])')].some((n) => !n.closest('[hidden]'));
window.addEventListener('keydown', (ev) => {
  if (!isTKey(ev) || ev.repeat || ev.isComposing || ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
  if (ev.target.closest?.('input, textarea, select, button, a, [contenteditable]')) return;
  if (!tableClickable() || detail.isOpen() || dialogOpen()) return;
  ev.preventDefault();
  tacBroken = false;     // like the old button: an explicit request retries a room that failed to load
  enterTactical();
});
// Esc closes the topmost thing first: detail card, agent menu, and only then the room (and only while the room is on screen)
window.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape' || ev.isComposing || ev.defaultPrevented) return;
  if (detail.isOpen()) { detail.hide(); return; }
  if (!officeVisible()) return;
  if (tac.ui?.escape()) return;
  if (tac.active && !tacBusy) exitTactical();
});

// ───────────────────────── pages ─────────────────────────

function officeVisible() { return nav.current() === 'command'; }
/** What moves or wakes when the page changes. The Roster node moves to Agents. */
function onView(view) {
  if (view === 'agents') feed.refresh();   // it also reads the task owners
  const home = view === 'agents' ? $('agents-host') : $('pane-roster');
  if ($('roster-box').parentElement !== home) home.append($('roster-box'));
  const noticeHome = view === 'command' ? stageEl : $('main');   // "Session id copied" must show on every page
  if ($('notice').parentElement !== noticeHome) noticeHome.append($('notice'));
  if (view === 'command') {
    officeShown = false;   // redraw at once, at the size the panel has now
    renderer.resize(); tac.resize();
    stageAt = 0;
  } else {
    $('tip').hidden = true; pointer = null; renderer.hover = null;
  }
  dirty = true;
}
nav.onChange(onView);

/** The Missions page: the list, one mission, or the live board of operative cards, as the URL hash says. */
let shownMission = null;
function routeMissions(route) {
  const here = route.view === 'missions';
  const one = here && route.mission ? `${route.project}/${route.mission}` : null;
  if (one && !missionView.show({ project: route.project, mission: route.mission })) {   // an open form is kept
    nav.go(missionHash(missionView.current().project, shownMission?.split('/')[1]));
    return false;
  }
  const live = here && route.sub === 'live';
  missionView.setOpen(!!one);
  board.setOpen(live);
  $('ms-live').hidden = !live;
  $('ms-detail').hidden = !one;
  $('ms-index').hidden = live || !!one;
  for (const [id, on] of [['ms-nav-list', here && !live], ['ms-nav-live', live]]) {
    if (on) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
  $('ms-title').textContent = one ? `${route.project} · ${route.mission}` : '';
  if (one) $('ms-project').href = projectHash(route.project, 'board');
  if (here && one !== shownMission) {                          // moving between the list and a mission: focus follows
    if (one) $('ms-title').focus({ preventScroll: true });
    else if (shownMission) [...$('ms-groups').querySelectorAll('[data-key]')].find((n) => n.dataset.key === `ms:${shownMission.replace('/', ':')}`)?.focus();
  }
  if (here) shownMission = one;
  return true;
}

/** The Projects page shows the list, or one project's tabs, as the URL hash says. */
let shownProject = null;
function onRoute(route) {
  if (!routeMissions(route)) return;
  const id = route.view === 'projects' ? route.project ?? null : null;
  if (id && !projectView.show({ project: id, tab: route.tab })) {   // the boss keeps an open form: stay where it is
    const kept = projectView.current();
    nav.go(projectHash(kept.project, kept.tab));
    return;
  }
  projectView.setOpen(!!id);
  $('pj-index').hidden = !!id;
  $('pj-detail').hidden = !id;
  $('pj-title').textContent = id ?? '';
  if (route.view === 'projects' && id !== shownProject) {        // moving between the list and a project: focus follows
    if (id) $('pj-title').focus({ preventScroll: true });
    else if (shownProject) [...$('pj-list').querySelectorAll('[data-key]')].find((n) => n.dataset.key === `pj:${shownProject}`)?.focus();
  }
  if (route.view === 'projects') shownProject = id;
}
nav.onRoute(onRoute);
/** Open a project's Mission Board with one item selected. */
function openBoardItem(project, item) {
  nav.go(projectHash(project, 'board'));
  if (item && projectView.current().project === project) projectView.show({ project, tab: 'board', item });
}
// Ctrl+` opens the Terminal panel, which is part of Command
window.addEventListener('keydown', (ev) => {
  if (ev.ctrlKey && ev.code === 'Backquote' && !ev.target.closest?.('input, textarea, select')) nav.show('command');
}, true);
$('tac-auto').checked = auto.enabled;
$('tac-auto').addEventListener('change', () => { auto.enabled = $('tac-auto').checked; saveAutoEnter(auto.enabled); });

let noticeTimer = 0;
function notice(text, ms = 6000) {
  const n = $('notice');
  n.textContent = text; n.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { n.hidden = true; }, ms);
}

/** Copy a session id: the notice is the live "Copied"; the button also says it for a moment. */
async function copyId(id, btn) {
  try {
    await navigator.clipboard.writeText(String(id));
    notice('Session id copied', 2200);
    if (btn?.isConnected) { const was = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { if (btn.isConnected && btn.textContent === 'Copied') btn.textContent = was; }, 1500); }
  } catch { notice(`Could not copy automatically. Session id: ${id}`, 8000); }
}

$('view').addEventListener('click', (ev) => { const b = ev.target.closest('button[data-view]'); if (b && !b.disabled) setView(b.dataset.view); });
$('stats').hidden = !showStats;

new ResizeObserver(() => { if (!stageEl.clientWidth) return; renderer.resize(); tac.resize(); }).observe(stageEl);   // a hidden panel has no size
renderer.resize();
onView(nav.current());   // a reload on #missions or #agents opens that page
onRoute(nav.route());    // ... and one on #projects/<id>/board that project's board
connect();
feed.start();
requestAnimationFrame(loop);
{
  const v = savedView();
  let stored = null;
  try { stored = localStorage.getItem(STORAGE_KEY); } catch { /* private mode: fine */ }
  const chosen = !!(params.get('view') || stored);   // false: nobody picked a view, so a failed default load must not be remembered as a choice
  if (v !== '2d') setView(v, chosen); else paintViewSwitch('2d');
}

if (params.get('view') === 'tactical') enterTactical();   // ?view=tactical opens the Tactical Operations Room directly
if (params.has('demo')) toggleDemo();
