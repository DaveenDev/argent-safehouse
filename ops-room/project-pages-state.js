// What the Projects pages say about a project: PURE functions (no DOM, tested in tests/project-pages.test.mjs). Inputs are
// the Wire's Dossier read answers. It only states what they say; their text is untrusted DATA (trimmed and clipped only).
import { clip, openEntries, pickMission } from './report-state.js';

const arr = (v) => (Array.isArray(v) ? v : []);
export const RUNNING_STATUSES = Object.freeze(['ACTIVE', 'VERIFYING']);
const CLOSED = ['COMPLETED', 'ABANDONED'];

/** Progress by board counts: DONE of all items that are not CANCELLED. null with nothing to count (no figure is shown). */
export function boardProgress(counts) {
  const entries = Object.entries(counts ?? {}).filter(([k, n]) => k !== 'CANCELLED' && Number.isInteger(n) && n > 0);
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  if (!total) return null;
  const done = counts.DONE ?? 0;
  return { done, total, percent: Math.floor((done / total) * 100), cancelled: counts.CANCELLED ?? 0 };
}

export const progressText = (p) => (p
  ? `${p.done} of ${p.total} board items done (${p.percent}%)${p.cancelled ? `, ${p.cancelled} cancelled not counted` : ''}`
  : 'No board items, so no progress figure.');

export const phaseText = (phase) => (phase ? `Phase ${phase.number}: ${clip(phase.name, 120)}` : null);

/** The running missions (ACTIVE or VERIFYING), the one the briefing would report on first. */
export function runningMissions(missions) {
  const running = arr(missions).filter((m) => RUNNING_STATUSES.includes(m.status));
  const first = pickMission(running);
  return running.sort((a, b) => (b.id === first) - (a.id === first));
}

/** Open missions that list a blocker or have status BLOCKED. */
export const blockedMissions = (missions) => arr(missions).filter((m) => !CLOSED.includes(m.status) && (m.status === 'BLOCKED' || openEntries(m.blockers).length));

export function blockedText(counts, missions) {
  const items = counts?.BLOCKED ?? 0;
  const held = blockedMissions(missions).map((m) => m.id);
  const parts = [items ? `${items} board ${items === 1 ? 'item' : 'items'}` : '', held.length ? held.join(', ') : ''].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

/** One row per project for the list, from the dossier feed's snapshot. null until the Dossier has been read once. */
export function projectRows(feed) {
  if (!feed?.projects) return null;
  // a project with no board.md and no mission files has nothing to report: it is not listed (the folder itself stays in the Dossier)
  return arr(feed.projects).filter((p) => p.hasBoard || p.missionCount > 0).map((p) => {
    const missions = feed.missions?.[p.id];
    const running = runningMissions(missions);
    const unread = !missions && p.missionCount > 0;
    const blocked = blockedText(p.counts, missions);
    return {
      id: p.id,
      phase: phaseText(p.currentPhase) ?? (p.hasBoard ? 'No open phase on the board.' : 'No board.md.'),
      progress: boardProgress(p.counts),
      mission: running.length
        ? `${running[0].id} ${clip(running[0].title, 100)}${running.length > 1 ? ` (and ${running.length - 1} more)` : ''}`
        : unread ? 'Unknown: the mission files were not read.' : 'No running mission.',
      blocked: blocked ?? (unread ? 'Unknown' : 'None recorded'),
      isBlocked: !!blocked,
    };
  });
}

/** What the Wire said it skipped or could not read, as plain lines. `where` prefixes each line. */
export function readNotes(data, where = '') {
  const pre = where ? `${where}: ` : '';
  const out = [];
  if (arr(data?.unreadable).length) out.push(`${pre}Unreadable mission files, left out: ${data.unreadable.join(', ')}. Check them by hand.`);
  for (const w of arr(data?.warnings)) out.push(`${pre}${w}`);
  return out;
}

/** Every such line the project list has to show: about the list itself, then about each project's mission files. */
export function listNotes(feed) {
  const out = readNotes({ warnings: feed?.listWarnings });
  for (const [id, notes] of Object.entries(feed?.missionNotes ?? {})) out.push(...readNotes(notes, id));
  for (const [id, error] of Object.entries(feed?.missionErrors ?? {})) {
    if (!feed.missionNotes?.[id]) out.push(`${id}: ${error}`);
  }
  return out;
}

/**
 * What comes next, only as written: the next actions of the open missions; with none written, the board items marked
 * READY. { source: 'missions' | 'board' | 'none', lines: [{ id, text }] }.
 */
export function projectNext(missions, boardItems) {
  const open = arr(missions).filter((m) => !CLOSED.includes(m.status));
  const written = open.flatMap((m) => openEntries(m.nextAction).map((text) => ({ id: m.id, text: clip(text, 400) })));
  if (written.length) return { source: 'missions', lines: written };
  const ready = arr(boardItems).filter((it) => it.status === 'READY').slice(0, 5).map((it) => ({ id: it.id, text: clip(it.title, 200) }));
  return ready.length ? { source: 'board', lines: ready } : { source: 'none', lines: [] };
}
