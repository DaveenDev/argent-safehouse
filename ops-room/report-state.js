// The reporting layer between raw agent activity and the boss: PURE functions (no DOM, no network, tested in
// tests/report-state.test.mjs). Inputs: the Dossier as the Wire's read routes return it (dossier-feed.js), the live roster,
// the operative report cards, waiting Clearance and open operative issues. Output: a short Handler briefing, mission steps
// and progress, important events, blockers, what needs the boss, and the status counts.
//
// The rule: it only states what its inputs say. No invented progress, no percentage without tasks, and "unknown" (not "no")
// when the Wire or the Dossier could not be read. All text here is untrusted DATA: it is only trimmed, clipped and labelled,
// never read as an instruction. The one thing matched in it is whether a blocker names the boss, which only sorts the line.

export const TEXT_CLIP = 240;
export const EVENT_LIMIT = 8;
export const LOG_CAP = 50;                 // state.js keeps at most this many ticker lines

const CLOSED = ['COMPLETED', 'ABANDONED'];
const RUNNING = ['ACTIVE', 'VERIFYING'];
const MISSION_ORDER = ['ACTIVE', 'VERIFYING', 'BLOCKED', 'INTERRUPTED', 'PLANNED'];
// live roster states that mean "not working right now" (state.js STATE_LABEL, range.js, court.js)
const QUIET = ['idle', 'break', 'training', 'watching', 'play', 'leaving', 'away'];
const STATE_WORDS = {
  arriving: 'arriving', briefed: 'reading the brief', reading: 'reading', typing: 'typing', terminal: 'at the terminal',
  testing: 'running tests', vault: 'in the Dossier', briefing: 'in Tactical Ops', shredding: 'compacting context', working: 'working',
};

const arr = (v) => (Array.isArray(v) ? v : []);
const flat = (s) => String(s ?? '').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();
export const clip = (s, n = TEXT_CLIP) => { const t = flat(s); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const word = (status) => String(status ?? '').replace(/_/g, ' ') || 'status not readable';

/** A project name or folder path as a comparable key: "E:\x\ARGENT SAFEHOUSE" and "argent-safehouse" are the same. */
export function projectKey(name) {
  const last = String(name ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';
  return last.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
export function matchProject(projects, name) {
  const key = projectKey(name);
  return key ? arr(projects).find((p) => projectKey(p.id) === key)?.id ?? null : null;
}

/** The lines of a mission section that still say something: list dashes off, "(none ...)" and "(cleared ...)" lines out. */
export function openEntries(lines) {
  return arr(lines).map((l) => flat(String(l).replace(/^\s*[-*]\s+/, ''))).filter((l) => l && !/^\((none|cleared)\b/i.test(l) && !/^none\.?$/i.test(l));
}

/**
 * The overview's blocker rows that are really open, for every place that lists or counts them. A board row stands for a
 * BLOCKED item and always stays; a mission row is one line of the Blockers section and goes through openEntries.
 */
export function openBlockers(rows) {
  return arr(rows).flatMap((b) => (b.source === 'board' ? [b] : openEntries([b.text]).map((text) => ({ ...b, text }))));
}

/** Does the blocker's own text say it waits on the boss? Used only to list it under what may need a decision. */
export const namesBoss = (text) => /\bwho:\s*(?:the\s+)?boss\b|\bwait(?:s|ing)?\s+(?:on|for)\s+the\s+boss\b|\bneeds?\s+the\s+boss\b|\bboss(?:'s)?\s+own\s+(?:message|answer|ok|decision)\b/i.test(String(text ?? ''));

const newest = (missions) => arr(missions).reduce((best, m) => (String(m.updated ?? '') > best ? String(m.updated) : best), '');
const byRecency = (a, b) => (a.stamp !== b.stamp ? (a.stamp < b.stamp ? 1 : -1) : a.id < b.id ? -1 : 1);

/**
 * Which project the briefing shows: the boss's own pick, else the project of the selected Chat tab, else a project with a
 * running mission, else one with a board item in progress, else the one whose missions changed last, else the first with
 * a board. -> { id, why } (id null when there are no projects).
 */
export function pickBriefingProject({ projects, missions = {}, pick = null, tabName = '' } = {}) {
  const list = arr(projects);
  if (pick && list.some((p) => p.id === pick)) return { id: pick, why: 'pick' };
  const tab = matchProject(list, tabName);
  if (tab) return { id: tab, why: 'tab' };
  const ranked = (keep) => list.filter(keep).map((p) => ({ id: p.id, stamp: newest(missions[p.id]) })).sort(byRecency)[0]?.id;
  const running = ranked((p) => arr(missions[p.id]).some((m) => RUNNING.includes(m.status)));
  if (running) return { id: running, why: 'active' };
  const inProgress = ranked((p) => (p.counts?.IN_PROGRESS ?? 0) > 0);
  if (inProgress) return { id: inProgress, why: 'board' };
  const recent = ranked((p) => !!newest(missions[p.id]));
  if (recent) return { id: recent, why: 'recent' };
  const first = list.find((p) => p.hasBoard) ?? list[0];
  return first ? { id: first.id, why: 'first' } : { id: null, why: null };
}

export const WHY_TEXT = {
  pick: 'your choice', tab: 'the selected project tab', active: 'it has a running mission', board: 'its board has work in progress',
  recent: 'its missions changed last', first: 'first project with a board',
};

const number = (m) => Number(String(m.id ?? '').slice(2)) || 0;

/** The mission to report on: running first, then blocked, interrupted, planned; with none open, the last completed one. */
export function pickMission(missions) {
  const list = arr(missions);
  const recent = (a, b) => (String(a.updated ?? '') !== String(b.updated ?? '') ? (String(a.updated ?? '') < String(b.updated ?? '') ? 1 : -1) : number(b) - number(a));
  for (const status of MISSION_ORDER) {
    const hit = list.filter((m) => m.status === status).sort(recent)[0];
    if (hit) return hit.id;
  }
  const rest = list.filter((m) => !MISSION_ORDER.includes(m.status));
  return (rest.filter((m) => m.status === 'COMPLETED').sort(recent)[0] ?? rest.sort(recent)[0])?.id ?? null;
}

/** Task list -> steps with a mark and the status word (the mark is never the only signal). */
export function missionSteps(tasks, currentTask = null) {
  return arr(tasks).map((t) => {
    const done = t.status === 'DONE' || t.status === 'VERIFIED';
    const stuck = t.status === 'BLOCKED' || t.status === 'INTERRUPTED';
    const moving = ['IN_PROGRESS', 'ASSIGNED', 'READY_FOR_REVIEW'].includes(t.status);
    return {
      id: t.id, title: clip(t.title, 160), status: t.status ?? null, word: word(t.status), owner: t.owner ?? null,
      mark: done ? 'done' : stuck ? 'blocked' : moving ? 'current' : 'todo', current: !!currentTask && t.id === currentTask,
    };
  });
}

/** { done, total, percent } from task counts, or null when the mission has no tasks (then no percentage is shown). */
export function missionProgress(progress) {
  const total = progress?.total, done = progress?.done;
  if (!Number.isInteger(total) || total <= 0 || !Number.isInteger(done)) return null;
  return { done, total, percent: Math.floor((Math.min(done, total) / total) * 100) };
}

/** Missions by state across all projects. null until the Dossier has been read once. */
export function statusCounts(feed) {
  if (!feed?.projects) return null;
  const out = { active: 0, waiting: 0, blocked: 0, completed: 0, incomplete: Object.keys(feed.missionErrors ?? {}).length > 0 };
  for (const list of Object.values(feed.missions ?? {})) {
    for (const m of arr(list)) {
      if (RUNNING.includes(m.status)) out.active++;
      else if (m.status === 'PLANNED' || m.status === 'INTERRUPTED') out.waiting++;
      else if (m.status === 'BLOCKED') out.blocked++;
      else if (m.status === 'COMPLETED') out.completed++;
    }
  }
  return out;
}

/** What to say about the data itself, or [] when both sources are fine. */
export function notices({ wireLive, feed }) {
  const out = [];
  if (wireLive === false) out.push('The live Wire is offline. Agent activity shown here may be out of date.');
  if (!feed || feed.state === 'loading') out.push('Reading the Dossier…');
  else if (feed.state !== 'ok') out.push(`${feed.message || 'The Dossier could not be read.'}${feed.projects ? ' Mission facts below are the last ones read.' : ''}`);
  else if (!arr(feed.projects).length) out.push('No project folders were found in the Dossier.');
  return out;
}

const workingAgents = (agents) => arr(agents).filter((a) => !a.away && !QUIET.includes(a.state) && a.state !== 'clearance');
const agentName = (a) => (a.kind === 'handler' ? 'Handler' : a.name);

/** Agents waiting for Clearance right now, from the live roster. */
export function clearanceWaits(agents) {
  return arr(agents).filter((a) => a.state === 'clearance').map((a) => ({
    key: `clearance:${a.id}`, ent: a.id, session: a.session, project: a.project ?? '', who: agentName(a), note: clip(a.note, 160), demo: !!a.demo,
  }));
}

/** Blockers recorded in the Dossier for the briefed project (board items and open missions). known: the overview was read. */
export function projectBlockers(feed) {
  const o = feed?.overview;
  if (!o || o.id !== feed.projectId) return { known: false, items: [] };
  return { known: true, items: blockerEntries(o.id, o.blockers) };
}

/** The blocker entries of one project, from rows shaped like the overview's. */
function blockerEntries(project, rows) {
  return openBlockers(rows).map((b) => {
    const base = { project, source: b.source, id: b.id, title: clip(b.title, 120) };
    if (b.source === 'board') return { ...base, key: `board:${project}:${b.id}`, text: clip(b.text) || 'No note on the board says why.', boss: namesBoss(b.text) };
    return { ...base, key: `mission:${project}:${b.id}:${b.text.slice(0, 40)}`, text: clip(b.text), boss: namesBoss(b.text) };
  });
}

/**
 * Every recorded blocker of every project. A project's overview (board items and mission blockers) is used when it was
 * read; else its mission list. known is false when something that could hold a blocker was not read.
 */
export function allBlockers(feed) {
  let known = !!feed?.projects && !Object.keys(feed.missionErrors ?? {}).length;
  const items = arr(feed?.projects).flatMap((p) => {
    const o = feed.overview?.id === p.id ? feed.overview : feed.overviews?.[p.id];
    if (o) return blockerEntries(p.id, o.blockers);
    if (p.counts?.BLOCKED || p.id === feed.projectId) known = false;
    return blockerEntries(p.id, arr(feed.missions?.[p.id]).filter((m) => !CLOSED.includes(m.status))
      .flatMap((m) => arr(m.blockers).map((text) => ({ source: 'mission', id: m.id, title: m.title, text }))));
  });
  return { known, items };
}

/** Open blockers of other projects, counted from the mission list and the board counts. */
export function blockersElsewhere(feed) {
  const out = [];
  for (const p of arr(feed?.projects)) {
    if (p.id === feed.projectId) continue;
    const items = p.counts?.BLOCKED ?? 0;
    const missions = arr(feed.missions?.[p.id]).filter((m) => !CLOSED.includes(m.status) && (m.status === 'BLOCKED' || openEntries(m.blockers).length));
    if (items || missions.length) out.push({ project: p.id, items, missions: missions.map((m) => m.id) });
  }
  return out;
}

export const elsewhereText = (e) => `${e.project}: ${[e.items ? plural(e.items, 'blocked board item') : '', e.missions.length ? `blockers on ${e.missions.join(', ')}` : ''].filter(Boolean).join(', ')}`;

/** Where a blocker is handled: its board item, or its mission. */
const blockerTarget = (b) => ({ go: b.source === 'board' ? 'board' : 'mission', project: b.project, ref: b.id });

export const INFO_LIMIT = 8;

/**
 * The Inbox. action and decision are the same items Command lists under Action required (so the counts agree); information
 * needs nothing from the boss: blockers that do not name the boss, operative reports and completed missions.
 */
export function inboxItems({ actions, blockers, feed, cards }) {
  const others = arr(blockers?.items).filter((b) => !b.boss).map((b) => ({
    key: `info:${b.key}`, kind: 'blocker', label: 'Blocker, does not name you', ...blockerTarget(b), text: `${b.project} ${b.id}: ${b.text}`,
  }));
  const completed = arr(feed?.projects).flatMap((p) => arr(feed.missions?.[p.id]).filter((m) => m.status === 'COMPLETED').map((m) => ({ project: p.id, m })))
    .sort((a, b) => String(b.m.updated ?? '').localeCompare(String(a.m.updated ?? '')) || number(b.m) - number(a.m))
    .slice(0, INFO_LIMIT)
    .map(({ project, m }) => ({
      key: `completed:${project}:${m.id}`, kind: 'completed', label: 'Mission completed', go: 'mission', project, ref: m.id,
      text: `${project} ${m.id}: ${clip(m.title, 160)}${m.updated ? ` (updated ${clip(m.updated, 25)})` : ''}`,
    }));
  const reports = arr(cards).filter((c) => c.report && c.reportedAt).sort((a, b) => b.reportedAt - a.reportedAt).slice(0, INFO_LIMIT).map((c) => ({
    key: `report:${c.id}`, kind: 'report', label: 'Report', go: 'report', ent: c.id, demo: String(c.session ?? '').startsWith('demo:'),
    text: `${c.name}${c.project ? ` (${c.project})` : ''}: ${clip(firstLine(c.report), 180)}`,
  }));
  return {
    action: arr(actions).filter((a) => a.kind !== 'decision'),
    decision: arr(actions).filter((a) => a.kind === 'decision'),
    information: [...reports, ...completed, ...others],
  };
}

/**
 * What needs the boss, most urgent first: Clearance waiting, then blockers that name the boss, then open operative issues.
 * Each item says which place handles it (`go`).
 */
export function actionItems({ agents, issues, blockers }) {
  const out = clearanceWaits(agents).map((w) => ({
    ...w, kind: 'clearance', label: 'Clearance', go: 'agent',
    text: `${w.who}${w.project ? ` (${w.project})` : ''} needs Clearance${w.note ? `: ${w.note}` : ''}`,
  }));
  for (const b of arr(blockers?.items).filter((x) => x.boss)) {
    out.push({ key: `decision:${b.key}`, kind: 'decision', label: 'Decision', ...blockerTarget(b), text: `${b.project} ${b.id}: ${b.text}` });
  }
  for (const i of arr(issues).filter((x) => x.status === 'open')) {
    out.push({
      key: `issue:${i.n}`, kind: 'issue', label: i.sev ? `Issue, ${i.sev}` : 'Issue', go: 'issues', n: i.n, session: i.session, project: i.project ?? '',
      text: `#${i.n} from ${i.from}${i.project ? ` (${i.project})` : ''}: ${clip(i.title, 160)}`,
    });
  }
  return out;
}

const dayStamp = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  const t = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : Date.parse(s);
  return Number.isFinite(t) ? t : 0;
};
const firstLine = (report) => String(report ?? '').split('\n').map((l) => l.replace(/^[\s#>*•-]+/, '').trim()).find(Boolean) ?? '';
// ticker kinds that are news to a human: Clearance asked, a mission done or reported, a delegation. Tool use is not.
const IMPORTANT = { alert: 'alert', done: 'done', task: 'info' };

/** Important events only, newest first: live Wire lines of the important kinds, and the Dossier's checkpoint log. */
export function importantEvents({ log, cards, activity, limit = EVENT_LIMIT } = {}) {
  const reports = new Map(arr(cards).filter((c) => c.report).map((c) => [c.id, c]));
  const live = arr(log).filter((l) => Object.hasOwn(IMPORTANT, l.kind)).map((l) => ({
    key: `wire:${l.at}:${l.ent}:${l.kind}:${l.text}`, source: 'wire', at: l.at, when: null, tone: IMPORTANT[l.kind], demo: !!l.demo,
    text: clip(`${l.who}: ${l.text}`),
    detail: l.kind === 'done' && l.text === 'reported back' && reports.has(l.ent) ? clip(firstLine(reports.get(l.ent).report)) : '',
  }));
  const dossier = arr(activity).filter((a) => !/^replaced /i.test(a.text)).map((a) => ({
    key: `dossier:${a.at}:${a.mission}:${a.text}`, source: 'dossier', at: dayStamp(a.at), when: String(a.at).slice(0, 10), tone: 'note', demo: false,
    text: clip(`${a.mission}: ${a.text}`), detail: '',
  }));
  const seen = new Set();
  return [...live, ...dossier].filter((e) => !seen.has(e.key) && seen.add(e.key)).sort((a, b) => b.at - a.at).slice(0, limit);
}

const answered = (answer, text, items = []) => ({ answer, text, items });

/**
 * The Handler briefing for one project: what happened, the current state, is anything blocked, is a decision needed,
 * and what is next.
 */
export function buildBriefing({ wireLive, feed, agents = [], cards = [], issues = [] }) {
  const id = feed?.projectId ?? null;
  const project = arr(feed?.projects).find((p) => p.id === id) ?? null;
  const missions = id ? feed?.missions?.[id] : null;
  const head = arr(missions).find((m) => m.id === feed?.missionId) ?? null;
  const detail = feed?.mission && feed.mission.project === id && feed.mission.id === feed.missionId ? feed.mission : null;
  const m = detail ?? head;
  const missionsUnread = !!(id && feed?.missionErrors?.[id]);
  const overview = feed?.overview?.id === id ? feed.overview : null;
  const mine = (name) => !!id && projectKey(name) === projectKey(id);

  const out = {
    project: project ? { id: project.id, why: feed.why ?? null, phase: project.currentPhase ?? null } : null,
    mission: m ? { id: m.id, title: clip(m.title, 160), status: m.status ?? null, word: word(m.status), owner: m.owner ?? null, closed: CLOSED.includes(m.status) } : null,
    missionNote: m ? '' : !project ? 'No project to report on.' : missionsUnread ? 'The mission files could not be read.'
      : project.missionCount > 0 && !missions ? 'The mission files have not been read yet.' : 'This project has no mission file.',
    progress: m ? missionProgress(detail ? { done: arr(detail.tasks).filter((t) => t.status === 'DONE' || t.status === 'VERIFIED').length, total: arr(detail.tasks).length } : m.progress) : null,
    steps: detail ? missionSteps(detail.tasks, detail.currentTask) : [],
  };

  // 1. what happened
  const happened = [];
  if (detail) happened.push(...openEntries(detail.sections?.['Last checkpoint']).slice(-2).map((t) => `Last checkpoint: ${clip(t)}`));
  else if (overview) happened.push(...importantEvents({ activity: overview.activity, limit: 2 }).map((e) => `${e.when}, ${e.text}`));
  const reports = arr(cards).filter((c) => c.report && c.reportedAt && mine(c.project)).sort((a, b) => b.reportedAt - a.reportedAt).slice(0, 2);
  for (const c of reports) happened.push(`${c.name} reported: ${clip(firstLine(c.report), 180)}`);
  out.happened = happened.length ? happened : [id && (overview || detail) ? 'No checkpoint or report is recorded.' : 'Nothing could be read.'];

  // 2. current state
  const now = [];
  if (m) now.push(`${m.id} is ${word(m.status)}${m.owner ? `, owner ${clip(m.owner, 80)}` : ''}.`);
  const current = out.steps.find((s) => s.current);
  if (current) now.push(`Current task ${current.id} (${current.word}${current.owner ? `, ${current.owner}` : ''}): ${current.title}`);
  else if (m?.currentTask) now.push(`Current task: ${clip(m.currentTask, 80)}.`);
  if (wireLive === false) now.push('Live agents unknown: the Wire is offline.');
  else if (id) {
    const busy = workingAgents(agents).filter((a) => mine(a.project));
    now.push(busy.length
      ? `Working now: ${busy.map((a) => `${agentName(a)} (${STATE_WORDS[a.state] ?? a.state}${a.demo ? ', demo' : ''})`).join(', ')}.`
      : 'The Wire shows no agent of this project working now.');
  }
  out.now = now.length ? now : ['No current state is recorded.'];

  // 3. blocked?
  const blockers = projectBlockers(feed);
  const waits = clearanceWaits(agents);
  const ownWaits = waits.filter((w) => mine(w.project));
  const stuck = [
    ...ownWaits.map((w) => `${w.who} is waiting for Clearance.`),
    ...blockers.items.map((b) => `${b.id}: ${b.text}`),
  ];
  if (m?.status === 'BLOCKED' && !blockers.items.some((b) => b.id === m.id)) stuck.push(`${m.id} has status BLOCKED.`);
  const stale = !!feed && feed.state !== 'ok';
  if (stuck.length) out.blocked = answered('yes', `Yes, ${plural(stuck.length, 'thing')} holding work${stale ? ' (as last read)' : ''}.`, stuck);
  else if (!blockers.known || stale) out.blocked = answered('unknown', 'Unknown: the Dossier could not be read just now.');
  else if (wireLive === false) out.blocked = answered('unknown', 'No blocker is recorded in the Dossier. Waiting Clearance is unknown while the Wire is offline.');
  else out.blocked = answered('no', 'No: no blocker is recorded and no agent is waiting for Clearance.');

  // 4. decision needed?
  const ownIssues = arr(issues).filter((i) => i.status === 'open' && mine(i.project));
  const decide = [
    ...ownWaits.map((w) => `Clearance: ${w.who}${w.note ? `, ${w.note}` : ''}`),
    ...blockers.items.filter((b) => b.boss).map((b) => `${b.id} names you: ${b.text}`),
    ...ownIssues.map((i) => `Open issue #${i.n} from ${i.from}: ${clip(i.title, 160)}`),
  ];
  const others = waits.length - ownWaits.length + arr(issues).filter((i) => i.status === 'open' && !mine(i.project)).length
    + allBlockers(feed).items.filter((b) => b.boss && b.project !== id).length;
  const elsewhere = others ? ` ${plural(others, 'item')} outside this project: see Action required.` : '';
  if (decide.length) out.decision = answered('yes', `Yes, ${plural(decide.length, 'item')} may need you.${elsewhere}`, decide);
  else if (wireLive === false || !blockers.known || stale) out.decision = answered('unknown', `Unknown: not everything could be read.${elsewhere}`);
  else out.decision = answered('no', `Nothing found for this project: no Clearance request, open issue or blocker that names you.${elsewhere}`);

  // 5. next
  const next = detail ? openEntries(detail.sections?.['Next action']) : openEntries(head?.nextAction);
  out.next = next.length ? next.map((t) => clip(t, 400)) : [m ? (CLOSED.includes(m.status) ? `${m.id} is ${word(m.status)}; no next action is recorded.` : 'No next action is written down in the mission file.') : 'No next action is recorded.'];
  return out;
}

/** Everything the Command screen shows, from one set of inputs. */
export function buildReport({ wireLive = true, feed = null, agents = [], cards = [], issues = [], log = [] } = {}) {
  const blockers = projectBlockers(feed);
  const every = allBlockers(feed);
  const actions = actionItems({ agents, issues, blockers: every });
  return {
    inbox: inboxItems({ actions, blockers: every, feed, cards }),
    notices: notices({ wireLive, feed }),
    briefing: buildBriefing({ wireLive, feed, agents, cards, issues }),
    counts: statusCounts(feed),
    working: wireLive === false ? null : workingAgents(agents).length,
    blockers: { known: blockers.known, items: blockers.items, elsewhere: blockersElsewhere(feed) },
    actions,
    actionsKnown: wireLive !== false && !!feed && feed.state === 'ok' && blockers.known && every.known,
    events: importantEvents({ log, cards, activity: feed?.overview?.activity }),
  };
}

/** The label of the closed technical activity disclosure. The ticker keeps the latest 50 lines only, and says so. */
export function techLabel(n) {
  if (n >= LOG_CAP) return `Technical activity (latest ${LOG_CAP} events)`;
  return `Technical activity (${plural(Math.max(0, n | 0), 'event')})`;
}
