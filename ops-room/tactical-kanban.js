// Mission board and meeting rules for the Tactical Operations Room (pure: no DOM, no three.js).
// One card per operative mission (one delegation). Cards are derived from the live Ops state and move on their own;
// "deployed" is the only status the boss sets, and it is a view-layer flag: it never changes real agent state.
// The same cards decide who sits at the Tactical room's table: an agent that joined stays until it is deployed.
import { seniorTitle } from './tactical-state.js';
import { toolLine } from './a11y.js';

export const COLUMNS = [
  // The ids are internal and unchanged; only the labels read: a new mission, an agent deployed on it, ... done and sent away.
  { id: 'briefed', label: 'New Missions' },
  { id: 'progress', label: 'Deployed' },
  { id: 'clearance', label: 'Needs Clearance' },
  { id: 'reported', label: 'Reported back' },
  { id: 'deployed', label: 'Completed' },
];
export const STATUS_LABEL = Object.fromEntries(COLUMNS.map((c) => [c.id, c.label]));

const TASK = new Set(['Task', 'Agent']);
const MAX_CARDS = 200;

// ───────────── report data on the Wire (contract with the Wire: report <= 4000, issues/concerns <= 10 x 200) ─────────────

const strs = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).slice(0, 10).map((x) => x.trim().slice(0, 200)) : []);

/** The report fields of an event, defensively clamped (they are untrusted text), or null when there are none. */
export function normalizeReport(ev) {
  const report = typeof ev?.report === 'string' ? ev.report.trim().slice(0, 4000) : '';
  const issues = strs(ev?.issues), concerns = strs(ev?.concerns);
  return report || issues.length || concerns.length ? { report, issues, concerns } : null;
}

/** Pull "Issues:" / "Concerns:" bullet lists out of a report when the Wire sent no arrays. */
export function extractSections(report) {
  const out = { issues: [], concerns: [] };
  let cur = null;
  for (const raw of String(report ?? '').split('\n')) {
    const line = raw.trim();
    const h = /^(?:#{1,4}\s*)?(issues?|concerns?)\s*:?\s*$/i.exec(line);
    if (h) { cur = h[1].toLowerCase().startsWith('issue') ? 'issues' : 'concerns'; continue; }
    const b = /^(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line);
    if (cur && b && out[cur].length < 10) { out[cur].push(b[1].slice(0, 200)); continue; }
    if (line && !b) cur = null;
  }
  return out;
}

export function formatElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

/**
 * The line a Kanban card shows for a mission. The Wire never carries the brief itself, only the Task description, so
 * when that is missing: the first line of the report, then the last tool the agent used, then "No brief yet".
 * kind: 'brief' (real text) | 'report' | 'tool' | 'none'. The UI mutes the last two.
 */
export function cardText(card, max = 90) {
  const desc = String(card?.desc ?? '').replace(/\s+/g, ' ').trim();
  if (desc) return { text: desc, kind: 'brief' };
  const line = String(card?.report ?? '').split('\n').map((l) => l.replace(/^[\s#>*•-]+/, '').trim()).find(Boolean);
  if (line) return { text: line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line, kind: 'report' };
  const tool = toolLine(card?.last, 60);
  if (tool) return { text: `Last: ${tool}`, kind: 'tool' };
  return { text: 'No brief yet', kind: 'none' };
}

/** What the detail card shows for a mission card. `log` is the Wire ticker (newest first). */
export function describeCard(card, log = [], now = Date.now()) {
  const ex = card.report && !card.issues.length && !card.concerns.length ? extractSections(card.report) : { issues: [], concerns: [] };
  return {
    id: card.id,
    heading: card.name,
    subtitle: card.title,
    status: card.status,
    statusLabel: STATUS_LABEL[card.status],
    meta: [card.project, card.desc].filter(Boolean),
    elapsed: formatElapsed((card.reportedAt ?? now) - (card.startedAt ?? now)),
    hasReport: !!card.report,
    report: card.report || 'No report text on the Wire',
    issues: card.issues.length ? card.issues : ex.issues,
    concerns: card.concerns.length ? card.concerns : ex.concerns,
    timeline: log.filter((l) => l.ent === card.id).map((l) => ({ at: l.at, text: l.text })).reverse(),
    canDeploy: card.status !== 'deployed',
  };
}

// ───────────── the board ─────────────

/** Replay Wire snapshot events so operatives that came and went before the page opened still get cards. skew shifts event times to local time. */
export function applySnapshot(ops, kanban, events, skew = 0) {
  for (const ev of events) {
    const e = { ...ev, at: ev.at + skew };
    ops.apply(e, { instant: true });
    kanban.observe(ops, e.at);      // before the next event removes the operative
    kanban.onEvent(e);
  }
}

// ---- remembering "deployed" across reloads (view layer only; the page works without storage) ----
// Entity ids restart on every page load, so the stable key is session + agent id.

const DEPLOYED_KEY = 'argent.deployed';
const MAX_DEPLOYED = 500;
const deployKey = (c) => (c.agentId ? `${c.session}:${c.agentId}` : null);

/** A store with get(key)/set(key, value) over localStorage; every call is guarded. Tests pass a Map-backed one. */
export function localStore() {
  return {
    get(k) { try { return globalThis.localStorage?.getItem(k) ?? null; } catch { return null; } },
    set(k, v) { try { globalThis.localStorage?.setItem(k, v); } catch { /* no storage: fine */ } },
  };
}

export class Kanban {
  constructor(store = localStore()) {
    this.cards = new Map(); this.order = 0; this.store = store;
    this.deployedIds = this.#load();
  }

  #load() {
    try {
      const raw = JSON.parse(this.store?.get(DEPLOYED_KEY) ?? '[]');
      return new Map(Array.isArray(raw) ? raw.filter((r) => r && typeof r.id === 'string').map((r) => [r.id, Number(r.deployedAt) || 0]) : []);
    } catch { return new Map(); }
  }

  #save() {
    try {
      const keep = [...this.deployedIds].sort((a, b) => b[1] - a[1]).slice(0, MAX_DEPLOYED);
      this.deployedIds = new Map(keep);
      this.store?.set(DEPLOYED_KEY, JSON.stringify(keep.map(([id, deployedAt]) => ({ id, deployedAt }))));
    } catch { /* ignore */ }
  }

  /** Scan the Ops state: create cards for new operatives, move them, retire the ones that left. */
  observe(ops, now = Date.now()) {
    const alive = new Set();
    for (const e of ops.ents.values()) {
      if (e.kind !== 'op') continue;
      alive.add(e.id);
      let c = this.cards.get(e.id);
      if (!c) {
        c = {
          id: e.id, n: ++this.order, session: e.session, project: ops.sessions.get(e.session)?.project ?? null,
          type: e.type, name: e.name, title: seniorTitle(e.type), desc: e.desc ?? '', startedAt: e.missionStart ?? now,
          status: 'briefed', reportedAt: null, deployedAt: null, agentId: null, ent: e, inMeeting: false,
          report: '', issues: [], concerns: [],
        };
        this.cards.set(e.id, c);
      }
      c.ent = e;
      if (e.agentId) c.agentId = e.agentId;
      if (e.desc && !c.desc) c.desc = e.desc;
      if (e.tool) c.last = { tool: e.tool, target: e.target, state: e.state };   // for the card text fallback
      const dk = deployKey(c);
      if (dk && c.status !== 'deployed' && this.deployedIds.has(dk)) { c.status = 'deployed'; c.deployedAt = this.deployedIds.get(dk); }
      if (c.status === 'deployed' || c.status === 'reported') continue;      // sticky
      if (e.leaving) { c.status = 'reported'; c.reportedAt = now; }
      else if (e.state === 'clearance') c.status = 'clearance';
      else if (e.state === 'briefed' || e.state === 'arriving') c.status = 'briefed';
      else c.status = 'progress';
    }
    for (const c of this.cards.values()) {                                   // gone from the office: it reported back
      if (!alive.has(c.id) && c.status !== 'reported' && c.status !== 'deployed') { c.status = 'reported'; c.reportedAt = now; }
    }
    if (this.cards.size > MAX_CARDS) {
      const old = [...this.cards.values()].filter((c) => c.status === 'deployed').sort((a, b) => a.n - b.n);
      for (const c of old.slice(0, this.cards.size - MAX_CARDS)) this.cards.delete(c.id);
    }
  }

  /**
   * Attach report / issues / concerns from a SubagentStop, or a PostToolUse of Agent/Task, to the matching mission.
   * Call after ops.apply() and observe(), so the card exists.
   */
  onEvent(ev) {
    const isStop = ev?.event === 'SubagentStop';
    const isPost = ev?.event === 'PostToolUse' && TASK.has(ev.tool) && !ev.agent;
    if (!isStop && !isPost) return null;
    const rep = normalizeReport(ev);
    if (!rep) return null;
    const type = String(isStop ? ev.agentType : ev.subagent ?? '').toLowerCase();
    const mine = [...this.cards.values()].filter((c) => c.session === ev.session).sort((a, b) => a.n - b.n);
    let card = ev.agent ? mine.find((c) => c.agentId === ev.agent) : null;
    if (!card) {
      const same = mine.filter((c) => !type || c.type.toLowerCase() === type || c.type.toLowerCase().endsWith(`:${type}`));
      card = same.find((c) => !c.report && c.status !== 'deployed') ?? same.at(-1) ?? null;
    }
    if (!card) return null;
    if (rep.report) card.report = rep.report;
    if (rep.issues.length) card.issues = rep.issues;
    if (rep.concerns.length) card.concerns = rep.concerns;
    return card;
  }

  get(id) { return this.cards.get(id) ?? null; }

  forSession(session) { return [...this.cards.values()].filter((c) => c.session === session).sort((a, b) => a.n - b.n); }

  /** The Handler's to-do items as cards (todo-state.js todoCards). They are not missions: only the board shows them. */
  setTodoCards(cards) { this.todoCards = Array.isArray(cards) ? cards : []; }

  /** `keep` (optional card predicate): the room's project scope (tor-follow.js boardScope); the cap of 20 applies after it. */
  byColumn(keep = null) {
    const out = Object.fromEntries(COLUMNS.map((c) => [c.id, []]));
    for (const c of this.todoCards ?? []) if (out[c.status] && (!keep || keep(c))) out[c.status].push(c);   // waiting items lead their column, oldest first
    for (const c of [...this.cards.values()].sort((a, b) => b.n - a.n)) if (!keep || keep(c)) out[c.status].push(c);
    out.deployed = out.deployed.slice(0, 20);
    return out;
  }

  /** How many mission cards with `status` the scope `keep` hides (the board's "need Clearance elsewhere" cue). */
  hiddenCount(keep, status) { return keep ? [...this.cards.values()].filter((c) => c.status === status && !keep(c)).length : 0; }

  /** The boss sends one agent away from the table. View layer only. */
  deploy(id, now = Date.now()) {
    const c = this.cards.get(id);
    if (!c || c.status === 'deployed') return false;
    c.status = 'deployed'; c.deployedAt = now;
    const dk = deployKey(c);
    if (dk) { this.deployedIds.set(dk, now); this.#save(); }
    return true;
  }

  /** Deploy every reported agent of a session. Returns how many. */
  deployReported(session, now = Date.now()) {
    let n = 0;
    for (const c of this.cards.values()) if (c.session === session && c.status === 'reported' && this.deploy(c.id, now)) n++;
    return n;
  }

  reportedCount(session) { return this.forSession(session).filter((c) => c.status === 'reported').length; }

  /**
   * Who sits at the table for a session (operatives only): every mission card that is not deployed, whether or not the
   * room was open when it started. Live operatives come first (oldest first), then the ones that reported back,
   * most recent first, so a crowded table drops the stalest report.
   */
  seated(session) {
    const cards = this.forSession(session).filter((c) => c.status !== 'deployed' && c.ent);
    const live = cards.filter((c) => c.status !== 'reported');
    const done = cards.filter((c) => c.status === 'reported').sort((a, b) => (b.reportedAt ?? 0) - (a.reportedAt ?? 0));
    for (const c of cards) c.inMeeting = true;
    return [...live, ...done].map((c) => c.ent);
  }
}
