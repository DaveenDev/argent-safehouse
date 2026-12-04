// What the Missions and Agents pages say: PURE functions (no DOM, tested in tests/mission-pages.test.mjs). Inputs are the
// Wire's Dossier read answers (mission files) and the live Wire facts already in the page. The rule: nothing is linked by
// guessing. A mission names its owner and task owners; a live session says its own project, agent type and brief. The two
// are listed side by side, never matched. All text is untrusted DATA: trimmed, clipped and labelled only.
import { clip, openEntries, namesBoss, missionProgress } from './report-state.js';
import { STATE_LABEL } from './state.js';
import { AGENT_INFO, keyOfType, keyOfEntity } from './team.js';
import { personaOf } from './personas.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const CLOSED = ['COMPLETED', 'ABANDONED'];
const words = (s) => String(s ?? '').replace(/_/g, ' ') || 'status not readable';

// ---- the Missions list ------------------------------------------------------------------------------------------------

/** The four groups and the mission statuses in each. A status outside them gets its own group: nothing is hidden. */
export const MISSION_GROUPS = Object.freeze([
  { id: 'active', title: 'Active', statuses: ['ACTIVE', 'VERIFYING'] },
  { id: 'waiting', title: 'Waiting', statuses: ['PLANNED', 'INTERRUPTED'] },
  { id: 'blocked', title: 'Blocked', statuses: ['BLOCKED'] },
  { id: 'completed', title: 'Completed', statuses: ['COMPLETED', 'ABANDONED'] },
]);
const OTHER = { id: 'other', title: 'Status not readable', statuses: [] };
const num = (id) => Number(String(id).slice(2)) || 0;

/** Every mission of every project in its group, the latest update first. null until the Dossier has been read once. */
export function groupMissions(feed) {
  if (!feed?.projects) return null;
  const rows = arr(feed.projects).flatMap((p) => arr(feed.missions?.[p.id]).map((m) => ({
    project: p.id, id: m.id, slug: /^[a-z0-9-]{1,40}$/.test(m.slug ?? '') ? m.slug : '', title: clip(m.title, 160) || '(no title)', status: m.status ?? null, word: words(m.status),
    progress: missionProgress(m.progress), updated: String(m.updated ?? ''),
    blockers: CLOSED.includes(m.status) ? 0 : openEntries(m.blockers).length,
    next: CLOSED.includes(m.status) ? '' : clip(openEntries(m.nextAction).join(' '), 240),
  })));
  rows.sort((a, b) => b.updated.localeCompare(a.updated) || num(b.id) - num(a.id) || a.project.localeCompare(b.project));
  const known = MISSION_GROUPS.flatMap((g) => g.statuses);
  const groups = MISSION_GROUPS.map((g) => ({ ...g, rows: rows.filter((r) => g.statuses.includes(r.status)) }));
  const rest = rows.filter((r) => !known.includes(r.status));
  return rest.length ? [...groups, { ...OTHER, rows: rest }] : groups;
}

// ---- one mission ------------------------------------------------------------------------------------------------------

/**
 * The Handler briefing of one mission, only from its file: what happened, the current state, is it blocked, does it name
 * the boss. [{ label, lines }].
 */
export function missionBriefing(mission) {
  const section = (name) => openEntries(mission?.sections?.[name]);
  const closed = CLOSED.includes(mission?.status);
  const last = section('Last checkpoint').slice(-2).map((t) => clip(t, 400));
  const tasks = arr(mission?.tasks);
  const progress = missionProgress({ done: tasks.filter((t) => t.status === 'DONE' || t.status === 'VERIFIED').length, total: tasks.length });
  const now = [`${mission?.id} is ${words(mission?.status)}${mission?.owner ? `, owner ${clip(mission.owner, 80)}` : ', with no owner written'}.`];
  now.push(progress ? `${progress.done} of ${progress.total} tasks are marked done.` : 'The mission file lists no tasks.');
  const blockers = closed ? [] : section('Blockers');
  const stuck = !closed && (blockers.length > 0 || mission?.status === 'BLOCKED');
  const boss = blockers.filter(namesBoss);
  return [
    { label: 'What happened', lines: last.length ? last : ['No checkpoint is recorded.'] },
    { label: 'Current state', lines: now },
    {
      label: 'Blocked?',
      lines: [!stuck ? 'No: no open blocker is recorded in the mission file.' : blockers.length ? `Yes: ${blockers.length} open ${blockers.length === 1 ? 'blocker' : 'blockers'}, listed below.` : 'Yes: its status is BLOCKED, and no blocker is written down.'],
    },
    {
      label: 'Do you need to decide?',
      lines: boss.length ? boss.map((t) => `A blocker names you: ${clip(t, 300)}`) : ['No blocker in the mission file names you.'],
    },
  ];
}

// ---- agents -----------------------------------------------------------------------------------------------------------

/**
 * The agent a written owner or a ticker name means: the words before a comma, bracket or middle dot, as a codename
 * ("Case Officer (session x)" is case-officer). Anything else written there ("Forger and Sweeper") stays as it is and so
 * matches no agent.
 */
export const ownerKey = (text) => String(text ?? '').split(/[,(·]/)[0].trim().toLowerCase().replace(/\s+/g, '-');

const FIXED = ['handler', 'case-officer'];
const QUIET = ['idle', 'break', 'training', 'watching', 'play', 'leaving', 'away'];
const IN_MOTION = ['IN_PROGRESS', 'ASSIGNED', 'READY_FOR_REVIEW', 'BLOCKED', 'INTERRUPTED'];
export const nameOfKey = (key) => (Object.hasOwn(AGENT_INFO, key) ? AGENT_INFO[key].name : key.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' '));
const TASK_CLOSED = ['DONE', 'VERIFIED'];
const LOG_MAX = 3;

/**
 * The open missions one agent is in, for the Agents detail view: it owns the mission, or owns a task in it that is not done.
 * Per mission: id, title, status word, the task to show (its own task under way, else its next one, else the mission's task
 * under way or next) and the newest checkpoint lines. `read` is false when the mission file was not among those read.
 */
function missionsOf(key, open, details) {
  const byId = new Map(details.map((d) => [`${d.project}\u0000${d.id}`, d]));
  const seen = new Map();
  for (const { project, m } of open) if (ownerKey(m.owner) === key) seen.set(`${project}\u0000${m.id}`, { project, m, owner: true });
  for (const d of details) {
    const id = `${d.project}\u0000${d.id}`;
    if (seen.has(id) || !arr(d.tasks).some((t) => ownerKey(t.owner) === key && !TASK_CLOSED.includes(t.status))) continue;
    seen.set(id, { project: d.project, m: open.find((o) => o.project === d.project && o.m.id === d.id)?.m ?? d, owner: false });
  }
  return [...seen.entries()].map(([id, { project, m, owner }]) => {
    const d = byId.get(id) ?? null;
    const tasks = arr(d?.tasks);
    const mine = tasks.filter((t) => ownerKey(t.owner) === key);
    const t = mine.find((x) => IN_MOTION.includes(x.status)) ?? mine.find((x) => !TASK_CLOSED.includes(x.status))
      ?? tasks.find((x) => IN_MOTION.includes(x.status)) ?? tasks.find((x) => !TASK_CLOSED.includes(x.status)) ?? null;
    const log = openEntries(d?.sections?.['Checkpoint log']).slice(-LOG_MAX).reverse().map((x) => clip(x, 400));
    const last = openEntries(d?.sections?.['Last checkpoint']).slice(-1).map((x) => clip(x, 400));
    return {
      project, id: m.id, title: clip(m.title, 160) || '(no title)', word: words(m.status), owner, read: !!d,
      task: t ? { id: String(t.id ?? ''), title: clip(t.title, 300), word: words(t.status), mine: ownerKey(t.owner) === key, owner: clip(t.owner, 60) } : null,
      last, log,
    };
  });
}

function statusOf(wireLive, live) {
  if (wireLive === false) return { id: 'unknown', text: 'Unknown: the Wire is offline' };
  if (!live.length) return { id: 'off', text: 'Not on the Wire' };
  if (live.some((e) => e.state === 'clearance')) return { id: 'clearance', text: 'Needs Clearance' };
  if (live.some((e) => !e.away && !QUIET.includes(e.state))) return { id: 'working', text: 'Working' };
  return { id: 'idle', text: 'Idle' };
}

/**
 * One row per agent: the Handler, the Case Officer, the team, any other type live on the Wire, and a known codename that an
 * open mission file names. agents: live entities { type, kind, project, state, away, desc, demo }; cards: the Kanban
 * cards (reports); log: the Wire ticker; feed.details: open mission files (task owners).
 */
export function agentRows({ wireLive = true, feed = null, team = [], agents = [], cards = [], log = [] } = {}) {
  const open = arr(feed?.projects).flatMap((p) => arr(feed.missions?.[p.id]).filter((m) => !CLOSED.includes(m.status)).map((m) => ({ project: p.id, m })));
  const details = arr(feed?.details).filter((d) => !CLOSED.includes(d.status));
  const liveKey = (e) => (e.kind === 'handler' ? 'handler' : keyOfEntity(e));
  const named = [...open.map(({ m }) => ownerKey(m.owner)), ...details.flatMap((d) => arr(d.tasks).map((t) => ownerKey(t.owner)))]
    .filter((k) => Object.hasOwn(AGENT_INFO, k));
  const keys = [...new Set([...FIXED, ...team, ...agents.map(liveKey), ...named])];
  return keys.map((key) => {
    const live = agents.filter((e) => liveKey(e) === key);
    const owns = open.filter(({ m }) => ownerKey(m.owner) === key).map(({ project, m }) => ({ project, id: m.id, title: clip(m.title, 140), word: words(m.status) }));
    const tasks = details.flatMap((d) => arr(d.tasks).filter((t) => ownerKey(t.owner) === key && IN_MOTION.includes(t.status))
      .map((t) => ({ project: d.project, id: d.id, task: t.id, title: clip(t.title, 200), word: words(t.status) })));
    const report = arr(cards).filter((c) => c.report && c.reportedAt && keyOfType(c.type) === key).sort((a, b) => b.reportedAt - a.reportedAt)[0] ?? null;
    const persona = personaOf(key);
    return {
      key,
      name: nameOfKey(key),
      // What the card shows: the persona's name and "Codename · Role"; an agent with no persona keeps its label and no line.
      shownName: persona ? persona.name : nameOfKey(key),
      line: persona ? `${persona.codename} · ${persona.role}` : '',
      inMissions: missionsOf(key, open, details),
      role: Object.hasOwn(AGENT_INFO, key) ? AGENT_INFO[key].does : key === 'case-officer' ? 'Mission coordinator: keeps mission files, tasks, checkpoints and handoffs.' : '',
      status: statusOf(wireLive, live),
      live: live.map((e) => ({
        text: `${e.project || 'unknown project'}: ${e.away ? 'away' : STATE_LABEL[e.state] ?? e.state}`, brief: clip(e.desc, 200), demo: !!e.demo,
      })),
      missions: owns,
      tasks,
      report: report ? { card: report.id, project: report.project ?? '', demo: String(report.session ?? '').startsWith('demo:'), text: clip(report.report, 400) } : null,
      activity: arr(log).filter((l) => ownerKey(l.who) === key).map((l) => ({ at: l.at, text: clip(`${l.demo ? 'DEMO · ' : ''}${l.text}`, 300) })),
    };
  });
}
