// One poller of the Wire's Dossier read routes (wire/board-routes.mjs) for every view that reports on projects and
// missions. It only reads. It pauses while the page is hidden, never runs two reads at once, and keeps loading, offline
// and error states: after a failed read the last data stays, marked by `state`, so a view can say it may be out of date.
// Nothing is stored: the Dossier files are the source of truth.
import { pickBriefingProject, pickMission } from './report-state.js';

export const FEED_MS = 10_000;
export const DETAILS_MAX = 12;
const CLOSED = ['COMPLETED', 'ABANDONED'];

export const emptySnapshot = () => ({
  state: 'loading', message: '', readAt: null, projects: null, missions: {}, missionErrors: {},
  listWarnings: [], missionNotes: {},     // what the Wire says it skipped: about the project list, and per project's missions
  projectId: null, why: null, overview: null, missionId: null, mission: null,
  overviews: {},                          // overviews of the other projects whose board has blocked items
  details: null, detailsSkipped: 0,       // open mission files, read only while a view asks (wanted().details): task owners
});

/**
 * `client` is mission-board-state.js createBoardClient(). `wanted()` returns { pick, tabName }: the boss's chosen project
 * and the selected Chat tab's folder name. The other options are for tests.
 */
export function createDossierFeed({
  client, wanted = () => ({}), interval = FEED_MS,
  setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (t) => clearTimeout(t),
  isHidden = () => !!globalThis.document?.hidden, now = () => Date.now(),
} = {}) {
  let snap = emptySnapshot();
  let started = false, timer = null, running = null, again = false, epoch = 0;
  const subs = new Set();
  const publish = (next) => {
    snap = next;
    for (const cb of subs) { try { cb(snap); } catch (e) { console.warn('dossier feed listener failed:', e); } }
  };
  const failed = (res) => publish({ ...snap, state: res.kind === 'unreachable' ? 'offline' : 'error', message: res.message || 'The Dossier could not be read.' });

  async function read(ep) {
    const pr = await client.projects();
    if (ep !== epoch) return;
    if (!pr.ok) { failed(pr); return; }
    const projects = Array.isArray(pr.data.projects) ? pr.data.projects : [];
    const listWarnings = Array.isArray(pr.data.warnings) ? pr.data.warnings : [];
    const missions = {}, missionErrors = {}, missionNotes = {};
    for (const p of projects) {
      if (!(p.missionCount > 0)) { missions[p.id] = []; continue; }
      const res = await client.missions(p.id);
      if (ep !== epoch) return;
      if (res.ok) {
        missions[p.id] = Array.isArray(res.data.missions) ? res.data.missions : [];
        const unreadable = res.data.unreadable ?? [], warnings = res.data.warnings ?? [];
        if (unreadable.length) missionErrors[p.id] = `unreadable: ${unreadable.join(', ')}`;
        if (unreadable.length || warnings.length) missionNotes[p.id] = { unreadable, warnings };
      } else if (res.kind === 'unreachable') { failed(res); return; }
      else {
        missionErrors[p.id] = res.message;
        if (snap.missions[p.id]) missions[p.id] = snap.missions[p.id];
      }
    }

    const asked = wanted();
    const choice = pickBriefingProject({ projects, missions, ...asked });
    let overview = null, mission = null, problem = '';
    const missionId = choice.id ? pickMission(missions[choice.id]) : null;
    if (choice.id) {
      const o = await client.overview(choice.id);
      if (ep !== epoch) return;
      if (o.ok) overview = o.data;
      else if (o.kind === 'unreachable') { failed(o); return; }
      else problem = o.message;
    }
    if (choice.id && missionId) {
      const d = await client.mission(choice.id, missionId);
      if (ep !== epoch) return;
      if (d.ok) mission = d.data;
      else if (d.kind === 'unreachable') { failed(d); return; }
      else problem = d.message;
    }
    // a board blocker of another project is only in its overview (what waits on the boss may be there)
    const overviews = {};
    for (const p of projects) {
      if (p.id === choice.id || !(p.counts?.BLOCKED > 0)) continue;
      const o = await client.overview(p.id);
      if (ep !== epoch) return;
      if (o.ok) overviews[p.id] = o.data;
      else if (o.kind === 'unreachable') { failed(o); return; }
      else problem = o.message;
    }
    let details = null, detailsSkipped = 0;
    if (asked.details) {
      const open = projects.flatMap((p) => (missions[p.id] ?? []).filter((m) => !CLOSED.includes(m.status)).map((m) => ({ project: p.id, id: m.id, updated: String(m.updated ?? '') })))
        .sort((a, b) => b.updated.localeCompare(a.updated));
      detailsSkipped = Math.max(0, open.length - DETAILS_MAX);
      details = [];
      for (const m of open.slice(0, DETAILS_MAX)) {
        const d = await client.mission(m.project, m.id);
        if (ep !== epoch) return;
        if (d.ok) details.push(d.data);
        else if (d.kind === 'unreachable') { failed(d); return; }
        else detailsSkipped++;
      }
    }
    publish({
      state: problem ? 'error' : 'ok', message: problem, readAt: now(), projects, missions, missionErrors, listWarnings, missionNotes,
      projectId: choice.id, why: choice.why, overview, missionId, mission, overviews, details, detailsSkipped,
    });
  }

  function schedule() {
    clearTimer(timer);
    timer = started && !isHidden() ? setTimer(() => { refresh(); }, interval) : null;
  }

  /** Read now. A call during a read asks for one more read after it; both callers get the same promise. */
  function refresh() {
    if (running) { again = true; return running; }
    clearTimer(timer); timer = null;
    const ep = epoch;
    running = (async () => {
      try {
        do {
          again = false;
          await read(ep);
        } while (again && ep === epoch);
      } catch (e) {
        console.warn('dossier feed read failed:', e);
        if (ep === epoch) failed({ kind: 'error', message: 'The Dossier could not be read.' });
      } finally {
        running = null;
        if (ep === epoch) schedule();
      }
    })();
    return running;
  }

  return {
    snapshot: () => snap,
    subscribe(cb) { subs.add(cb); return () => subs.delete(cb); },
    refresh,
    start() { if (started) return running ?? Promise.resolve(); started = true; return isHidden() ? Promise.resolve() : refresh(); },
    stop() { started = false; epoch++; clearTimer(timer); timer = null; },
    /** Call on visibilitychange: a hidden page stops polling, a visible one reads at once. */
    visibility() {
      if (!started) return;
      if (isHidden()) { clearTimer(timer); timer = null; } else refresh();
    },
  };
}
