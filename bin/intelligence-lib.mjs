// Project intelligence library (Phase 11, M-006 T-1): numbers derived from a parsed board and parsed missions.
//   import { intelligence } from './intelligence-lib.mjs';
//   const report = intelligence({ board: parseBoard(text), missions: [parseMission(a), ...], now: new Date() });
// No I/O and no stored state: every function is pure (parsed data and `now` in, plain data out), nothing is written.
// The parsers are the existing ones (board-lib.mjs parseBoard, mission-lib.mjs parseMission); this file only reads
// their results. No dependencies.
//
// DEFINITIONS (the boss may adjust them; each is one small function below):
// - progress: per phase and for the project, items by status; percent = DONE / (all items except CANCELLED).
// - blocked work: board items with status BLOCKED (reason = their notes) and missions with status BLOCKED (reason =
//   their Blockers lines).
// - activity date of a mission: the latest date found in its Updated header and the start of its Checkpoint log lines
//   (ISO date or timestamp). A mission with no readable date has no activity date (reported as unknown, never guessed).
// - overdue: the board has no due date, so an item is overdue when it is IN_PROGRESS or READY and the latest activity
//   date over its missions (board `mission:` line) is older than `thresholdDays` (default 14) before `now`. Items with
//   no mission or no dated mission go to `unknownAge`, not to `items`.
// - abandoned: a mission marked ABANDONED, or one that is not COMPLETED and whose activity date (Updated header or
//   Checkpoint log, see above) is older than `thresholdDays`.
// - velocity: items moved to DONE per week. An item's DONE date is the latest Checkpoint log entry of its mission(s)
//   that names the item ID next to DONE, else the entry that sets the mission COMPLETED, else (mission COMPLETED) the
//   mission's activity date. Items DONE with no such date are counted in `undated` (a caller may fall back to git).
//   Weeks start on Monday, UTC, and the window is the last `weeks` weeks (default 4) ending at `now`.
// - active agent: the Owner of a mission whose status is ACTIVE.
// - recurring blocker: the same blocker text (case and spacing ignored) held by 2 or more different missions or items.
//   Sources: BLOCKED item notes, a mission's Blockers lines, and its "replaced Blockers:" Checkpoint log lines.

export const DEFAULT_THRESHOLD_DAYS = 14;
export const DEFAULT_WEEKS = 4;
const DAY = 86400000;
const WEEK = 7 * DAY;
const OPEN_ITEM = ['IN_PROGRESS', 'READY'];
const CLOSED_MISSION = ['COMPLETED', 'ABANDONED'];
const REPLACED_LINE = /^\s*(?:[-*]\s+)?\d{4}-\d{2}-\d{2}\S*\s*(?:\S{1,3}\s+)?replaced [^:]+:/;   // "<date> — replaced <section>: <line>", dash optional
const NO_BLOCKER =/^(?:\(?none\)?|n\/a|-)\s*$/i;

const ms = (now) => new Date(now).getTime();

/**
 * Milliseconds for an ISO date or timestamp at the start of `text`, else null. Always UTC-based, whatever the machine's
 * timezone: a timestamp with Z or a +-HH:MM (or +-HHMM) offset uses it, one with no offset is read as UTC, a short one
 * (hour only, or hour and minute) is padded with zeros, and a time part that cannot be read falls back to the date at 00:00 UTC.
 */
export function leadingDate(text) {
  const m = /^\s*(?:[-*]\s+)?(\d{4}-\d{2}-\d{2})(?:T(\d{2})(?::(\d{2})(?::(\d{2}(?:\.\d+)?))?)?(Z|[+-]\d{2}:?\d{2})?)?/.exec(String(text ?? ''));
  if (!m) return null;
  const midnight = Date.parse(`${m[1]}T00:00:00Z`);
  if (Number.isNaN(midnight)) return null;
  if (m[2] === undefined) return midnight;
  const zone = m[5] === undefined ? 'Z' : m[5] === 'Z' ? 'Z' : m[5].includes(':') ? m[5] : `${m[5].slice(0, 3)}:${m[5].slice(3)}`;
  const t = Date.parse(`${m[1]}T${m[2]}:${m[3] ?? '00'}:${m[4] ?? '00'}${zone}`);
  return Number.isNaN(t) ? midnight : t;
}

/** Checkpoint log lines as { at (ms or null), text }. */
function logEntries(mission) {
  return mission.entries('Checkpoint log').map((text) => ({ at: leadingDate(text), text }));
}

/** Latest date (ms) the mission shows, from its Updated header and Checkpoint log; null if none is readable. */
export function missionActivity(mission) {
  const dates = [leadingDate(mission.header('Updated')), ...logEntries(mission).map((e) => e.at)].filter((t) => t !== null);
  return dates.length ? Math.max(...dates) : null;
}

/** First date (ms) in the mission's Checkpoint log, else its Updated header, else null. */
function missionStart(mission) {
  const dates = logEntries(mission).map((e) => e.at).filter((t) => t !== null);
  return dates.length ? Math.min(...dates) : leadingDate(mission.header('Updated'));
}

const missionIds = (item) => [...new Set(String(item.mission ?? '').match(/\bM-\d{3,}\b/g) ?? [])];
const byId = (missions) => new Map(missions.filter((m) => m.id).map((m) => [m.id, m]));
const daysBetween = (from, to) => Math.max(0, Math.floor((to - from) / DAY));
const items = (board) => board.phases.flatMap((p) => p.items);
const normal = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();

/** Items by status for the project and each phase, with percent DONE (CANCELLED items are not counted). */
export function progress(board) {
  const count = (list) => {
    const byStatus = {};
    for (const it of list) byStatus[it.status ?? 'UNKNOWN'] = (byStatus[it.status ?? 'UNKNOWN'] ?? 0) + 1;
    const counted = list.filter((it) => it.status !== 'CANCELLED').length;
    const done = byStatus.DONE ?? 0;
    return { total: list.length, counted, done, percent: counted ? Math.round((done / counted) * 100) : 0, byStatus };
  };
  return { project: count(items(board)), phases: board.phases.map((p) => ({ number: p.number, name: p.name, ...count(p.items) })) };
}

/** BLOCKED items (reason: notes) and BLOCKED missions (reason: Blockers lines). */
export function blockedWork(board, missions) {
  return {
    items: items(board).filter((it) => it.status === 'BLOCKED').map((it) => ({ id: it.id, title: it.title, reason: it.notes ?? '' })),
    missions: missions.filter((m) => m.status === 'BLOCKED').map((m) => ({ id: m.id, title: m.title, reasons: realBlockers(m) })),
  };
}

/** IN_PROGRESS or READY items whose missions show no activity for `thresholdDays`; items with no dated mission are unknownAge. */
export function overdueWork(board, missions, now, { thresholdDays = DEFAULT_THRESHOLD_DAYS } = {}) {
  const t = ms(now);
  const lookup = byId(missions);
  const out = { thresholdDays, items: [], unknownAge: [] };
  for (const it of items(board).filter((x) => OPEN_ITEM.includes(x.status))) {
    const dates = missionIds(it).map((id) => lookup.get(id)).filter(Boolean).map(missionActivity).filter((d) => d !== null);
    if (!dates.length) { out.unknownAge.push(it.id); continue; }
    const last = Math.max(...dates);
    const idleDays = daysBetween(last, t);
    if (idleDays > thresholdDays) out.items.push({ id: it.id, title: it.title, status: it.status, lastActivity: new Date(last).toISOString(), idleDays });
  }
  return out;
}

/** Every mission, oldest ID first, with its dates and task counts. */
export function missionHistory(missions) {
  return missions.filter((m) => m.id).map((m) => {
    const start = missionStart(m), last = missionActivity(m);
    const done = m.tasks.filter((x) => x.status === 'DONE' || x.status === 'VERIFIED').length;
    return {
      id: m.id, title: m.title, status: m.status, owner: m.header('Owner'), boardItems: m.header('Board items'),
      started: start === null ? null : new Date(start).toISOString(), lastActivity: last === null ? null : new Date(last).toISOString(),
      tasksDone: done, tasksTotal: m.tasks.length,
    };
  }).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
}

/** Owners of ACTIVE missions: [{ agent, missions: [id] }], sorted by agent. */
export function activeAgents(missions) {
  const map = new Map();
  for (const m of missions.filter((x) => x.status === 'ACTIVE')) {
    const agent = m.header('Owner') || '(no owner)';
    map.set(agent, [...(map.get(agent) ?? []), m.id]);
  }
  return [...map].map(([agent, ids]) => ({ agent, missions: ids })).sort((a, b) => a.agent.localeCompare(b.agent));
}

/** ABANDONED missions, and missions not closed with no activity for `thresholdDays` (reason 'stale'); undated ones are unknownAge. */
export function abandonedMissions(missions, now, { thresholdDays = DEFAULT_THRESHOLD_DAYS } = {}) {
  const t = ms(now);
  const out = { thresholdDays, missions: [], unknownAge: [] };
  for (const m of missions.filter((x) => x.id)) {
    if (m.status === 'ABANDONED') { out.missions.push({ id: m.id, title: m.title, reason: 'marked', idleDays: null }); continue; }
    if (CLOSED_MISSION.includes(m.status)) continue;
    const last = missionActivity(m);
    if (last === null) { out.unknownAge.push(m.id); continue; }
    const idleDays = daysBetween(last, t);
    if (idleDays > thresholdDays) out.missions.push({ id: m.id, title: m.title, reason: 'stale', idleDays });
  }
  return out;
}

/** Blocker lines of a mission that are real (placeholders like "(none)" are not blockers). */
function realBlockers(m) {
  return m.entries('Blockers').filter((e) => !NO_BLOCKER.test(e));
}

/** Blocker texts held by 2+ different missions or items: [{ text, count, holders }], most common first. */
export function recurringBlockers(board, missions) {
  const seen = new Map();   // normalized text -> { text, holders: Set }
  const add = (holder, text) => {
    const key = normal(text);
    if (!key || NO_BLOCKER.test(key)) return;
    const e = seen.get(key) ?? { text: String(text).trim(), holders: new Set() };
    e.holders.add(holder);
    seen.set(key, e);
  };
  for (const it of items(board).filter((x) => x.status === 'BLOCKED' && x.notes)) add(it.id, it.notes);
  for (const m of missions.filter((x) => x.id)) {
    for (const b of realBlockers(m)) add(m.id, b);
    for (const e of logEntries(m)) {
      const hit = /\breplaced Blockers:\s*(.*)$/.exec(e.text);
      if (hit) add(m.id, hit[1]);
    }
  }
  return [...seen.values()].filter((e) => e.holders.size >= 2)
    .map((e) => ({ text: e.text, count: e.holders.size, holders: [...e.holders].sort() }))
    .sort((a, b) => b.count - a.count || a.text.localeCompare(b.text));
}

/** The date (ms) an item moved to DONE, from its missions' Checkpoint logs; null if none says so. */
function doneDate(item, lookup) {
  // The ID, then optionally ->, = or :, then DONE ("ARG-012 DONE", "ARG-012 -> DONE", "ARG-012=DONE"), or "board done ARG-012".
  // Also "ARG-012 marked DONE" / "ARG-012 is now DONE", and a list: "ARG-008 and ARG-028 DONE", "ARG-008, ARG-028 DONE".
  // A line that only names the ID and, elsewhere, the word DONE is not a match.
  // Only IDs of the item's own board prefix with 3+ digits count in a list: "ARG-035, T-1 DONE" is a task, not the item.
  const prefix = String(item.id).replace(/-\d+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const more = `(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+|\\s*&\\s*)${prefix}-\\d{3,}`;
  const verb = '(?:(?:is|are|was|were|now|marked|set(?:\\s+to)?)\\s+)*';
  const named = new RegExp(`\\b${item.id}\\b(?:${more})*\\s*(?:->|=|:)?\\s*${verb}DONE\\b|\\b[Bb]oard done\\s+${item.id}\\b`);
  const found = [];
  for (const m of missionIds(item).map((id) => lookup.get(id)).filter(Boolean)) {
    // A "replaced <section>: <old line>" entry quotes a line that was removed; it is not an event of its own.
    const log = logEntries(m).filter((e) => e.at !== null && !REPLACED_LINE.test(e.text));
    const direct = log.filter((e) => named.test(e.text));
    // The closing entry is only recognised when the checkpoint had no --note (then the log line says status=COMPLETED,
    // mission-lib.mjs checkpoint). With a --note the line shows the note instead, so there is no closing match and the
    // COMPLETED mission's activity date (its latest Updated or log date, which is that closing checkpoint) is used below.
    const closing = log.filter((e) => /\bstatus=COMPLETED\b|\bmission COMPLETED\b|\bstatus COMPLETED\b/.test(e.text));
    const pick = direct.length ? direct : closing;
    if (pick.length) found.push(Math.max(...pick.map((e) => e.at)));
    else if (m.status === 'COMPLETED' && missionActivity(m) !== null) found.push(missionActivity(m));
  }
  return found.length ? Math.max(...found) : null;
}

/** Items moved to DONE per week for the last `weeks` weeks (Monday-start, UTC), plus the average and the undated count. */
export function velocity(board, missions, now, { weeks = DEFAULT_WEEKS } = {}) {
  const t = ms(now);
  const lookup = byId(missions);
  const monday = (x) => { const d = new Date(x); const back = (d.getUTCDay() + 6) % 7; return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back); };
  const thisWeek = monday(t);
  const buckets = Array.from({ length: weeks }, (_, i) => ({ weekStart: new Date(thisWeek - (weeks - 1 - i) * WEEK).toISOString().slice(0, 10), done: 0 }));
  let undated = 0, total = 0;
  for (const it of items(board).filter((x) => x.status === 'DONE')) {
    total++;
    const at = doneDate(it, lookup);
    if (at === null) { undated++; continue; }
    const idx = Math.floor((monday(at) - (thisWeek - (weeks - 1) * WEEK)) / WEEK);
    if (idx >= 0 && idx < weeks) buckets[idx].done++;
  }
  const inWindow = buckets.reduce((n, b) => n + b.done, 0);
  return { weeks: buckets, doneInWindow: inWindow, perWeek: weeks ? Math.round((inWindow / weeks) * 100) / 100 : 0, totalDone: total, undated };
}

/** Everything above in one object. board and missions are the parsed results of parseBoard and parseMission. */
export function intelligence({ board, missions = [], now = new Date(), thresholdDays = DEFAULT_THRESHOLD_DAYS, weeks = DEFAULT_WEEKS } = {}) {
  return {
    generatedAt: new Date(now).toISOString(),
    progress: progress(board),
    blocked: blockedWork(board, missions),
    overdue: overdueWork(board, missions, now, { thresholdDays }),
    missionHistory: missionHistory(missions),
    recurringBlockers: recurringBlockers(board, missions),
    activeAgents: activeAgents(missions),
    abandoned: abandonedMissions(missions, now, { thresholdDays }),
    velocity: velocity(board, missions, now, { weeks }),
  };
}
