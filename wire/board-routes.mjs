// Wire routes for the Ops Room Mission Board: projects, boards and missions under dossier/projects. Same guards as /work and
// /todo: Host check (in server.mjs), boss token, same-origin proof on GET, Origin + JSON + body cap + rate limit on POST.
// The hook token opens nothing here. Writes go through the libraries bin/board.mjs and bin/mission.mjs use, hold the same
// lock file (never blocking the Wire), re-read the file inside the lock and need the rev (hash of the bytes) the page saw.
//   GET  /projects                                  one row per project folder
//   GET  /projects/<id>                             project.md fields, board counts, blockers, activity
//   GET  /projects/<id>/board                       the board
//   GET  /projects/<id>/missions                    its missions
//   POST /projects/<id>/board                       {rev, verb, ...}  (VERBS below)
//   GET  /missions/<M-NNN>?project=P                one mission; also /tasks and /checkpoint
//   POST /missions/<M-NNN>/checkpoint?project=P     {rev, ...CHECKPOINT_FIELDS}
// (POST /projects/connect is not handled here: server.mjs answers it first. "connect" is a reserved project id.)
// No path ever comes from a request: a project id must name a real folder of the projects root, and no file reached from
// it may be a link or resolve anywhere else. Board and mission text is only data.
import { readFileSync, readdirSync, lstatSync, realpathSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { parseBoard, serializeBoard } from '../bin/board-lib.mjs';
import { applyVerb, UsageError } from '../bin/board-verbs.mjs';
import { parseMission, serializeMission, checkpoint, printable, assertHeading, assignSlugs, isSlug, MISSION_ID_RE, CLOSED, TEXT_MAX } from '../bin/mission-lib.mjs';
import { FileLockError, lockPath, withLockAsync, writeSafelyAsync } from '../bin/file-lock.mjs';

export const BOARD_BODY = 8 * 1024;       // bytes accepted by a POST
export const BOARD_RATE = 60;             // POSTs per minute
// How much one request may read: parsing runs on the Wire's only thread. A larger file is neither read nor written.
export const BOARD_FILE_MAX = 512 * 1024;           // board.md
export const FILE_MAX = 256 * 1024;                 // a mission file, project.md
export const MISSIONS_MAX = 200;                    // missions read per request (the newest numbers win) ...
export const MISSIONS_BYTES = 2 * 1024 * 1024;      // ... and the bytes they may add up to
export const BOARDS_BYTES = 4 * 1024 * 1024;        // all the boards GET /projects counts
// The time to parse grows with the number of lines more than with the bytes, so lines are bounded too.
export const BOARD_LINES_MAX = 20_000;
export const FILE_LINES_MAX = 10_000;
export const MISSIONS_LINES = 40_000;               // all the missions of one request
export const BOARDS_LINES = 60_000;                 // all the boards GET /projects counts
const WARNINGS_MAX = 200, SECTIONS_MAX = 100, BLOCKERS_MAX = 200;
const PROJECTS_MAX = 100;
const LINK_SCAN_MAX = 20_000;             // entries looked at to find every name of a hard-linked file; more: refused
const LOCK_WAIT_MS = 1000;                // how long a POST waits for another writer (without blocking)
const STRING_MAX = 4000, LIST_MAX = 1000, ACTIVITY_MAX = 30;

const PROJECT_ID_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9_-])?$/;
const DEVICE_RE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const ITEM_ID_RE = /^[A-Za-z][A-Za-z0-9]{0,30}-\d{3,12}$/;
const MISSION_FILE_RE = /^(M-\d{3,9})\.md$/;
const LOG_LINE_RE = new RegExp(`^(\\d{4}-\\d{2}-\\d{2}(?:T[0-9:.]+(?:Z|[+-][0-9:]+)?)?)\\s+[${String.fromCharCode(0x2014, 0x2013)}-]\\s+(?!\\s)(.*)$`);   // (?!\s): linear on a line that cannot match

/** Where the projects live. ARGENT_PROJECTS_DIR moves it for tests only (ignored unless ARGENT_TEST=1). */
export const projectsRoot = (env, appDir) => (env.ARGENT_TEST === '1' && env.ARGENT_PROJECTS_DIR
  ? resolve(env.ARGENT_PROJECTS_DIR) : join(appDir, 'dossier', 'projects'));

// verb -> the body fields it needs and may take (besides rev and verb), and the arguments applyVerb gets
const VERBS = {
  'add-phase': { need: ['name'], may: [], args: (b) => [b.name] },
  add: { need: ['phase', 'title'], may: ['priority', 'depends', 'note', 'status'], args: (b) => [String(b.phase), b.title] },
  edit: { need: ['id', 'title'], may: [], args: (b) => [b.id, b.title] },
  move: { need: ['id'], may: ['phase', 'index'], args: (b) => [b.id] },
  status: { need: ['id', 'status'], may: [], args: (b) => [b.id, b.status] },
  done: { need: ['id'], may: ['evidence'], args: (b) => [b.id] },
  reopen: { need: ['id'], may: ['reason'], args: (b) => [b.id] },
  priority: { need: ['id', 'priority'], may: [], args: (b) => [b.id, b.priority] },
  note: { need: ['id', 'text'], may: [], args: (b) => [b.id, b.text] },
  'follow-up': { need: ['id', 'title'], may: ['priority'], args: (b) => [b.id, b.title] },
};
const NUMBERS = { phase: 0, index: 1 };   // whole-number fields and their smallest value; every other verb field is text
const CHECKPOINT_TEXT = ['status', 'owner', 'next', 'note', 'blocker', 'evidence'];
const CHECKPOINT_FIELDS = ['rev', ...CHECKPOINT_TEXT, 'clearBlockers', 'tasks'];

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const invalid = (message) => new ApiError(400, 'invalid', message);
const notFound = (message) => new ApiError(404, 'not found', message);
const stale = () => new ApiError(409, 'stale', 'the file changed since it was read; reload and try again');

/** Runs a library call; the Errors the libraries throw on purpose become a 4xx. Anything else stays a 500. */
function library(fn) {
  try { return fn(); } catch (e) {
    if (e instanceof UsageError) throw invalid(e.message);
    if (e?.constructor !== Error || e.code) throw e;
    if (e.message.startsWith('cannot be COMPLETED')) throw new ApiError(409, 'conflict', e.message);   // it may quote file lines
    if (/^no (item|Phase|task) /.test(e.message)) throw notFound(e.message);
    if (/must |is not an ID|longer than|look like|nothing to record/.test(e.message)) throw invalid(e.message);
    throw new ApiError(409, 'conflict', e.message);
  }
}

/** Text without control or direction characters, on one line, bounded; through arrays and objects. */
function outbound(value) {
  if (typeof value === 'string') return printable(value.slice(0, STRING_MAX).replace(/[\t\r\n]+/g, ' '));
  if (Array.isArray(value)) return value.slice(0, LIST_MAX).map(outbound);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [outbound(k), outbound(v)]));
  return value;
}

const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const revOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
const isId = (id) => PROJECT_ID_RE.test(id) && !id.includes('..') && !DEVICE_RE.test(id);

/** deps: root (projects folder), appDir, checks { originOk, sameOrigin, bossOk }, readJson(req, max), send(res, code, obj). */
export function createBoardRoutes({ root, appDir, checks, readJson, send, rate = BOARD_RATE, bodyMax = BOARD_BODY, lockWaitMs = LOCK_WAIT_MS, now = Date.now, linkScanMax = LINK_SCAN_MAX, onWalk }) {
  let hits = [];
  // One scan state per request (and kept across its awaits): nothing outlives the request, so no stale answer can be reused.
  const requestScan = new AsyncLocalStorage();

  // ---- no disk path in an error or a warning ----

  const real = (p) => { try { return realpathSync.native(p); } catch { return p; } };
  const spellings = [[root, '<projects>'], [appDir, '<app>']].flatMap(([folder, name]) => [String(folder), resolve(String(folder)), real(String(folder))]
    .map((p) => p.replace(/[\\/]+$/, ''))
    .flatMap((p) => [p, p.replace(/\\/g, '/'), p.replace(/\//g, '\\'), p.replace(/[\\/]/g, '\\\\')])
    .filter((p) => p.length > 2)
    .map((p) => [p, name]))
    .sort((a, b) => b[0].length - a[0].length)
    .map(([p, name]) => [new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), name]);
  const scrub = (s) => spellings.reduce((t, [re, name]) => t.replace(re, name), String(s));
  const longest = spellings.reduce((n, [re]) => Math.max(n, re.source.length), 0);
  /** scrub() for a text of any length: only what can be shown is searched, and a path cut in half at the end is dropped. */
  const scrubShort = (s) => {
    if (s.length <= STRING_MAX + 2 * longest) return scrub(s);
    const cleaned = scrub(s.slice(0, STRING_MAX + 2 * longest));
    return cleaned.slice(0, Math.max(0, cleaned.length - longest));
  };
  const more = (n, what) => `${n} more ${what} not shown`;
  const shownWarnings = (list) => [...list.slice(0, WARNINGS_MAX).map(scrubShort), ...(list.length > WARNINGS_MAX ? [more(list.length - WARNINGS_MAX, 'warnings are')] : [])];
  /** { warnings } when there are any, so an answer with nothing to report keeps its usual shape. */
  const withWarnings = (list) => (list.length ? { warnings: shownWarnings(list) } : {});

  // ---- files: only inside <projects>/<id>, never through a link ----

  /**
   * True when every name of this hard-linked file (its link count) lives inside the projects root: the file is then a real
   * dossier file that has more than one name there. A name outside the root, or a tree too large to count (fail closed),
   * makes it false: that is the case the check exists for, a file from elsewhere linked into the dossier.
   * Looks only at real files and real folders (lstat, no link followed), and only when a file has nlink > 1.
   */
  function namesAllInside(path, stats) {
    const scan = requestScan.getStore();
    if (!scan) return false;                             // outside a request: no budget to spend, so refuse
    if (!scan.names) walkRoot(scan);                   // the root is walked at most once per request, on the first hard link
    if (scan.over) return false;                         // the budget ran out: refused, never skipped
    let target;
    try { target = lstatSync(path, { bigint: true }); } catch { return false; }
    const found = scan.names.get(`${target.dev}:${target.ino}`) ?? 0;
    if (!target.ino || found < Number(target.nlink)) return false;   // no usable identity, or a name outside the root
    // a name added since the walk: the count is read again and must still be the one that was checked (narrows the race, does not close it)
    try { return lstatSync(path, { bigint: true }).nlink === target.nlink && Number(target.nlink) === stats.nlink; } catch { return false; }
  }

  /** Counts, per file identity, the names of files with nlink > 1 inside the root. Spends scan.left entries; at zero it sets scan.over. */
  function walkRoot(scan) {
    scan.names = new Map();
    scan.walks++;
    onWalk?.();
    const stack = [root];
    while (stack.length) {
      let list;
      try { list = readdirSync(stack.pop(), { withFileTypes: true }); } catch { continue; }
      for (const d of list) {
        if (--scan.left < 0) { scan.over = true; return; }
        const p = join(d.parentPath ?? d.path, d.name);
        if (d.isDirectory()) { stack.push(p); continue; }
        if (!d.isFile()) continue;
        let s;
        try { s = lstatSync(p, { bigint: true }); } catch { continue; }
        if (!s.isFile() || s.nlink < 2n) continue;
        const key = `${s.dev}:${s.ino}`;
        scan.names.set(key, (scan.names.get(key) ?? 0) + 1);
      }
    }
  }

  /** The real path of root/<parts>, null when it is not there; throws when any step is a link (symbolic, junction, or a hard-linked file with a name outside the projects root) or leads elsewhere. */
  function inside(base, parts) {
    let path = base;
    let stats = null;
    for (const part of parts) {
      path = join(path, part);
      try {
        stats = lstatSync(path);
        // a hard link has no other tell than its count: the same file also has a name somewhere else
        if (stats.isSymbolicLink() || (stats.isFile() && stats.nlink > 1 && !namesAllInside(path, stats)) || !samePath(realpathSync.native(path), path)) throw new ApiError(409, 'conflict', `${part} cannot be used: it is a link`);
      } catch (e) {
        if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
        throw e;
      }
    }
    return { path, stats };
  }

  const entries = () => {
    try { return readdirSync(root, { withFileTypes: true }); } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
  };
  const isProjectEntry = (d) => d.isDirectory() && !d.isSymbolicLink() && isId(d.name) && d.name.toLowerCase() !== 'connect';

  /** The folder of a project id that is exactly the name of a real folder in the projects root. */
  function projectDir(id) {
    if (!isId(id)) throw invalid('that is not a project id');
    if (id.toLowerCase() === 'connect') throw invalid('that project id is reserved');
    if (!entries().some((d) => d.name === id && isProjectEntry(d))) throw notFound('no such project');
    const base = realpathSync.native(root);
    const dir = join(base, id);
    if (!samePath(realpathSync.native(dir), dir)) throw notFound('no such project');
    return dir;
  }
  const projectIds = () => entries().filter(isProjectEntry).map((d) => d.name).sort().slice(0, PROJECTS_MAX);

  const maxBytes = (name) => (name === 'board.md' ? BOARD_FILE_MAX : FILE_MAX);
  const maxLines = (name) => (name === 'board.md' ? BOARD_LINES_MAX : FILE_LINES_MAX);
  /** The number of lines in a text, counted no further than one past max. */
  const lineCount = (text, max) => {
    const ends = /\r\n|\n|\r/g;
    let n = 0;
    while (n <= max && ends.exec(text)) n++;
    return n;
  };

  /** { path, text, rev, lines } of a file in a project, null when it is missing; throws when it may not or cannot be read. */
  function readDoc(dir, parts) {
    const name = parts.at(-1);
    const unreadable = (why) => new ApiError(409, 'conflict', `${name} cannot be read: ${why}`);
    const tooLarge = () => unreadable(`it is over ${maxBytes(name) / 1024} KB`);
    const hit = inside(dir, parts);
    if (!hit) return null;
    if (!hit.stats.isFile()) throw unreadable('it is not a file');
    if (hit.stats.size > maxBytes(name)) throw tooLarge();
    let bytes;
    try { bytes = readFileSync(hit.path); } catch { throw unreadable('it is in use or access is denied'); }
    if (bytes.length > maxBytes(name)) throw tooLarge();
    let text = null;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { /* reported below */ }
    if (text === null || bytes.includes(0)) throw unreadable('it is not UTF-8 text');
    const lines = lineCount(text, maxLines(name));
    if (lines > maxLines(name)) throw unreadable(`it has over ${maxLines(name)} lines`);
    return { path: hit.path, text, rev: revOf(bytes), lines };
  }
  const present = (dir, parts) => { try { return !!inside(dir, parts)?.stats.isFile(); } catch { return false; } };

  /** The mission ids of a project, lowest number first. A missions folder that is a link counts as no folder. */
  function missionIds(dir) {
    try {
      const folder = inside(dir, ['missions']);
      if (!folder?.stats.isDirectory()) return [];
      return readdirSync(folder.path).map((f) => MISSION_FILE_RE.exec(f)?.[1]).filter(Boolean).sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
    } catch { return []; }
  }

  /** The size of a plain file in a project, 0 when it is missing or may not be read at all. */
  const sizeOf = (dir, parts) => { try { const hit = inside(dir, parts); return hit?.stats.isFile() ? hit.stats.size : 0; } catch { return 0; } };

  /**
   * The newest missions that fit the limits of one request, lowest number first. Every mission left out is named in
   * unreadable, and a warning says when a limit (rather than the file itself) was why.
   */
  function readMissions(dir) {
    const read = [], unreadable = [];
    const ids = missionIds(dir);
    let spent = 0, lines = 0, count = 0, overCount = 0, overBudget = 0;
    for (const id of ids.reverse()) {
      if (count >= MISSIONS_MAX) { overCount++; unreadable.push(id); continue; }
      const parts = ['missions', `${id}.md`];
      const size = sizeOf(dir, parts);
      if (size <= FILE_MAX) {                             // a larger one is refused unread, so it costs nothing
        if (spent + size > MISSIONS_BYTES) { overBudget++; unreadable.push(id); continue; }
        spent += size;
      }
      count++;
      try {
        const doc = readDoc(dir, parts);
        if (!doc) continue;
        if (lines + doc.lines > MISSIONS_LINES) { overBudget++; unreadable.push(id); continue; }
        lines += doc.lines;
        read.push({ id, mission: parseMission(doc.text) });
      } catch { unreadable.push(id); }
    }
    const warnings = [];
    if (overCount) warnings.push(`${overCount} older mission files were not read: one request reads at most ${MISSIONS_MAX}`);
    if (overBudget) warnings.push(`${overBudget} mission files were not read: one request reads at most ${MISSIONS_BYTES / 1024} KB and ${MISSIONS_LINES} lines of missions`);
    return { read: read.reverse(), unreadable: unreadable.reverse(), warnings };
  }

  /** { board } (null when there is none to read), and { problem } when there is a file but it was not read. */
  function loadBoard(dir, linesLeft = Infinity) {
    try {
      const doc = readDoc(dir, ['board.md']);
      if (doc && doc.lines > linesLeft) return { board: null, overBudget: true };
      return { board: doc ? parseBoard(doc.text) : null, lines: doc?.lines ?? 0 };
    } catch (e) {
      return { board: null, problem: e instanceof ApiError ? e.message : 'board.md cannot be read' };
    }
  }

  // ---- views ----

  const allItems = (board) => board?.phases.flatMap((p) => p.items) ?? [];
  const countsOf = (board) => {
    const counts = new Map();
    for (const it of allItems(board)) counts.set(it.status, (counts.get(it.status) ?? 0) + 1);
    return Object.fromEntries(counts);
  };
  const currentPhaseOf = (board) => {
    const p = board?.phases.find((ph) => ph.items.some((it) => it.status !== 'DONE' && it.status !== 'CANCELLED'));
    return p ? { number: p.number, name: p.name } : null;
  };

  function boardView(rev, board, extra = []) {
    const cut = [];
    if (board.phases.length > LIST_MAX) cut.push(more(board.phases.length - LIST_MAX, 'phases are'));
    const phases = board.phases.slice(0, LIST_MAX).map((p) => {
      const { items } = p;
      if (items.length > LIST_MAX) cut.push(more(items.length - LIST_MAX, `items of Phase ${p.number} are`));
      return {
        number: p.number,
        name: p.name,
        items: items.slice(0, LIST_MAX).map(({ id, title, status, priority, checked, depends_on, mission, parent, notes }) => ({ id, title, status, priority, checked, depends_on, mission, parent, notes })),
      };
    });
    return { rev, title: board.title, phases, warnings: [...cut.slice(0, 20), ...shownWarnings([...board.warnings, ...extra])] };
  }

  /** The few fields of project.md the page shows; each a plain string or null. */
  function projectFacts(text) {
    const lines = String(text ?? '').replace(/^﻿/, '').split(/\r\n|\n|\r/);
    const header = (name) => lines.map((l) => (l.startsWith(`**${name}:**`) ? l.slice(name.length + 5).trim() : '')).find(Boolean) ?? null;
    const section = (name) => {
      const from = lines.findIndex((l) => /^##\s/.test(l) && l.slice(2).trim().toLowerCase() === name.toLowerCase());
      if (from < 0) return null;
      const rest = lines.slice(from + 1);
      const to = rest.findIndex((l) => /^##?\s/.test(l));
      return rest.slice(0, to < 0 ? rest.length : to).map((l) => l.trim()).filter(Boolean).join(' ') || null;
    };
    return { status: header('Status'), updated: header('Updated'), purpose: section('Purpose'), currentPhase: section('Current phase'), currentMission: section('Current mission') };
  }

  const progressOf = (m) => ({ done: m.tasks.filter((t) => t.status === 'DONE' || t.status === 'VERIFIED').length, total: m.tasks.length });
  const head = (m, name) => m.header(name) || null;
  /** The slug of a mission, as the CLI shows it (assignSlugs over the missions read); '' when it is not a valid slug. */
  const slugIn = (slugs, id) => { const s = slugs.get(id); return isSlug(s) ? s : ''; };
  /** The slugs for one mission: assignSlugs over the missions one request may read, plus this one when it is older than them. */
  function slugsFor(dir, id, mission) {
    const { read } = readMissions(dir);
    return assignSlugs(read.some((r) => r.id === id) ? read : [...read, { id, mission }]);
  }
  const missionHead = (id, m, slug) => ({
    id, slug, title: m.title, status: m.status, owner: head(m, 'Owner'), currentTask: head(m, 'Current task'),
    boardItems: m.header('Board items').split(/[,\s]+/).filter(Boolean), updated: head(m, 'Updated'), progress: progressOf(m),
  });
  const tasksOf = (m) => m.tasks.map((t) => ({ id: t.id, title: t.title, status: t.status, owner: t.owner, depends_on: t.dependsOn }));

  function missionView(project, id, rev, m, slug) {
    const sections = new Map();                           // two sections of one name become one list
    for (const s of m.sections) {
      if (!sections.has(s.name)) sections.set(s.name, []);
      const lines = sections.get(s.name);
      for (const l of s.body) {
        const text = l.raw.replace(/^﻿/, '');
        if (text.trim()) lines.push(text);
      }
    }
    const cut = [];
    if (sections.size > SECTIONS_MAX) cut.push(more(sections.size - SECTIONS_MAX, 'sections are'));
    const shown = [...sections].slice(0, SECTIONS_MAX).map(([name, lines]) => {
      if (lines.length > LIST_MAX) cut.push(more(lines.length - LIST_MAX, `lines of "${name.slice(0, 80)}" are`));
      return [name, name === 'Checkpoint log' ? lines.slice(-LIST_MAX) : lines.slice(0, LIST_MAX)];   // the log keeps the newest
    });
    const tasks = tasksOf(m);
    if (tasks.length > LIST_MAX) cut.push(more(tasks.length - LIST_MAX, 'tasks are'));
    return {
      rev, project, ...missionHead(id, m, slug), currentPhase: head(m, 'Current phase'), tasks,
      sections: Object.fromEntries(shown), warnings: [...cut, ...shownWarnings(m.warnings)],
    };
  }

  function listProjects() {
    const warnings = [];
    const all = entries().filter(isProjectEntry).length;
    if (all > PROJECTS_MAX) warnings.push(more(all - PROJECTS_MAX, 'projects are'));
    let spent = 0, lines = 0;
    const projects = projectIds().map((id) => {
      try {
        const dir = projectDir(id);
        const size = sizeOf(dir, ['board.md']);
        let loaded = { board: null, overBudget: size <= BOARD_FILE_MAX && spent + size > BOARDS_BYTES };
        if (!loaded.overBudget) {
          if (size <= BOARD_FILE_MAX) spent += size;
          loaded = loadBoard(dir, BOARDS_LINES - lines);
          lines += loaded.lines ?? 0;
        }
        if (loaded.overBudget) warnings.push(`${id}: board not counted: one request reads at most ${BOARDS_BYTES / 1024} KB and ${BOARDS_LINES} lines of boards`);
        if (loaded.problem) warnings.push(`${id}: ${loaded.problem}`);
        return { id, hasBoard: present(dir, ['board.md']), hasProject: present(dir, ['project.md']), missionCount: missionIds(dir).length, counts: countsOf(loaded.board), currentPhase: currentPhaseOf(loaded.board) };
      } catch {
        warnings.push(`${id}: the project could not be read`);
        return { id, hasBoard: false, hasProject: false, missionCount: 0, counts: {}, currentPhase: null };
      }
    });
    return { projects, ...withWarnings(warnings) };
  }

  function overview(id) {
    const dir = projectDir(id);
    const { board, problem } = loadBoard(dir);
    const { read, unreadable, warnings } = readMissions(dir);
    if (problem) warnings.push(problem);
    let facts = '';
    try { facts = readDoc(dir, ['project.md'])?.text ?? ''; } catch (e) { warnings.push(e instanceof ApiError ? e.message : 'project.md cannot be read'); }
    const blockers = allItems(board).filter((it) => it.status === 'BLOCKED').map((it) => ({ source: 'board', id: it.id, title: it.title, text: it.notes ?? '' }));
    const activity = [];
    for (const { id: mid, mission } of read) {
      if (!CLOSED.includes(mission.status)) {
        for (const text of mission.entries('Blockers')) blockers.push({ source: 'mission', id: mid, title: mission.title, text });
      }
      for (const entry of mission.entries('Checkpoint log').slice(-ACTIVITY_MAX)) {
        const hit = LOG_LINE_RE.exec(entry);
        if (hit) activity.push({ at: hit[1], mission: mid, text: hit[2] });
      }
    }
    activity.reverse().sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));   // reversed first: on a tie the later line is newer
    if (blockers.length > BLOCKERS_MAX) warnings.push(more(blockers.length - BLOCKERS_MAX, 'blockers are'));
    return {
      id, project: projectFacts(facts), counts: countsOf(board), currentPhase: currentPhaseOf(board),
      blockers: blockers.slice(0, BLOCKERS_MAX), activity: activity.slice(0, ACTIVITY_MAX),
      ...(unreadable.length ? { unreadable } : {}), ...withWarnings(warnings),
    };
  }

  function showBoard(id) {
    const doc = readDoc(projectDir(id), ['board.md']);
    if (!doc) throw notFound('this project has no board.md');
    return boardView(doc.rev, parseBoard(doc.text));
  }

  function listMissions(id) {
    const { read, unreadable, warnings } = readMissions(projectDir(id));
    const slugs = assignSlugs(read);
    return {
      missions: read.map(({ id: mid, mission }) => ({ ...missionHead(mid, mission, slugIn(slugs, mid)), blockers: mission.entries('Blockers'), nextAction: mission.entries('Next action') })),
      unreadable, ...withWarnings(warnings),
    };
  }

  /** The project a mission request means: ?project=P, else the only project that has that mission. */
  function missionProject(mid, query) {
    if (!MISSION_ID_RE.test(mid) || !MISSION_FILE_RE.test(`${mid}.md`)) throw invalid('that is not a mission id (M-NNN)');
    const given = query.getAll('project');
    if (given.length > 1) throw invalid('give one project');
    if (given.length) return given[0];
    const owners = projectIds().filter((p) => { try { return present(projectDir(p), ['missions', `${mid}.md`]); } catch { return false; } });
    if (!owners.length) throw notFound('no such mission');
    if (owners.length > 1) throw new ApiError(409, 'ambiguous', `${mid} is in more than one project (${owners.join(', ')}); add ?project=`);
    return owners[0];
  }

  function loadMission(project, mid) {
    const dir = projectDir(project);
    const doc = readDoc(dir, ['missions', `${mid}.md`]);
    if (!doc) throw notFound('no such mission');
    return { dir, doc, mission: parseMission(doc.text) };
  }

  function showMission(mid, part, query) {
    const project = missionProject(mid, query);
    const { dir, doc, mission } = loadMission(project, mid);
    if (part === 'tasks') return { rev: doc.rev, tasks: tasksOf(mission) };
    if (part === 'checkpoint') {
      return {
        rev: doc.rev, lastCheckpoint: mission.entries('Last checkpoint'), nextAction: mission.entries('Next action'),
        blockers: mission.entries('Blockers'), log: mission.entries('Checkpoint log').slice(-LIST_MAX),
      };
    }
    return missionView(project, mid, doc.rev, mission, slugIn(slugsFor(dir, mid, mission), mid));
  }

  // ---- writes ----

  function textField(value, name) {
    if (typeof value !== 'string' || !value.trim()) throw invalid(`${name} must be a non-empty string`);
    if (value.length > TEXT_MAX) throw invalid(`${name} is longer than ${TEXT_MAX} characters`);
    if (/[\t\r\n]/.test(value) || printable(value) !== value || !value.isWellFormed()) throw invalid(`${name} must be one line without control characters`);
    return value;
  }

  const onlyKeys = (body, allowed) => {
    const stray = Object.keys(body).find((k) => !allowed.includes(k));
    if (stray !== undefined) throw invalid(`unknown field "${stray.slice(0, 40)}"`);
  };
  const needRev = (body) => { if (typeof body.rev !== 'string' || !body.rev) throw invalid('rev is required: the rev of the file you read'); };

  /** The verb request, checked: { verb, args, flags }. */
  function boardChange(body) {
    const { verb } = body;
    if (typeof verb !== 'string' || !Object.hasOwn(VERBS, verb)) throw invalid(`verb must be one of ${Object.keys(VERBS).join(', ')}`);
    const { need, may, args } = VERBS[verb];
    onlyKeys(body, ['rev', 'verb', ...need, ...may]);
    needRev(body);
    const flags = {};
    for (const name of [...need, ...may]) {
      const value = body[name];
      if (value === undefined) {
        if (need.includes(name)) throw invalid(`${name} is required for ${verb}`);
        continue;
      }
      if (Object.hasOwn(NUMBERS, name)) {
        if (!Number.isInteger(value) || value < NUMBERS[name] || value > 1e6) throw invalid(`${name} must be a whole number of at least ${NUMBERS[name]}`);
      } else textField(value, name);
      if (may.includes(name)) flags[name] = String(value);
    }
    if (need.includes('id') && !ITEM_ID_RE.test(body.id)) throw invalid('id is not an item ID (PFX-NNN)');
    if (verb === 'move' && flags.phase === undefined && flags.index === undefined) throw invalid('move needs phase or index');
    return { verb, args: args(body), flags };
  }

  function checkpointChange(body) {
    onlyKeys(body, CHECKPOINT_FIELDS);
    needRev(body);
    for (const name of CHECKPOINT_TEXT) if (body[name] !== undefined) textField(body[name], name);
    if (body.clearBlockers !== undefined && typeof body.clearBlockers !== 'boolean') throw invalid('clearBlockers must be true or false');
    if (body.tasks !== undefined && (!Array.isArray(body.tasks) || body.tasks.length > 50)) throw invalid('tasks must be a list of at most 50 "T-n=STATUS" changes');
    for (const spec of body.tasks ?? []) textField(spec, 'tasks');
    const list = (v) => (v === undefined ? undefined : [v]);
    return {
      status: body.status, owner: body.owner, next: body.next, note: body.note, blockers: list(body.blocker),
      clearBlockers: body.clearBlockers, tasks: body.tasks, evidence: list(body.evidence),
    };
  }

  /**
   * Read, check the rev, change and write one file of a project, holding its lock. change(text) returns the new text.
   * The file and its folder are checked again inside the lock, and before every try of the write.
   */
  async function rewrite(project, parts, rev, change) {
    const name = parts.at(-1);
    const missing = () => notFound(`${name} is not there`);
    const before = readDoc(projectDir(project), parts);
    if (!before) throw missing();
    // Creating a file follows a dangling link on Windows, so a link at the lock's name is refused first.
    try { inside(projectDir(project), [...parts.slice(0, -1), basename(lockPath(before.path))]); } catch (e) {
      if (e instanceof ApiError) throw e;                  // anything else (a lock being removed) is the lock's business
    }
    return withLockAsync(before.path, lockWaitMs, async () => {
      const held = readDoc(projectDir(project), parts);
      if (!held) throw missing();
      if (held.rev !== rev) throw stale();
      const next = change(held.text);
      const bytes = Buffer.from(next, 'utf8');
      if (bytes.length > maxBytes(name) || lineCount(next, maxLines(name)) > maxLines(name)) {
        throw new ApiError(409, 'conflict', `${name} would become too large (over ${maxBytes(name) / 1024} KB or ${maxLines(name)} lines)`);
      }
      const unchanged = () => { if (readDoc(projectDir(project), parts)?.rev !== held.rev) throw stale(); };
      await writeSafelyAsync(held.path, next, { unchanged });
      return { text: next, rev: revOf(bytes) };
    }, { writer: 'change' });
  }

  async function postBoard(project, body) {
    const { verb, args, flags } = boardChange(body);
    let said, opWarnings;
    const written = await rewrite(project, ['board.md'], body.rev, (text) => library(() => {
      const board = parseBoard(text);
      said = applyVerb(board, verb, args, flags)[0];   // later lines are hints for the command line
      opWarnings = board.opWarnings;
      return serializeBoard(board);
    }));
    return { ...boardView(written.rev, parseBoard(written.text), opWarnings), message: said };
  }

  async function postCheckpoint(mid, query, body) {
    const project = missionProject(mid, query);
    const change = checkpointChange(body);
    const written = await rewrite(project, ['missions', `${mid}.md`], body.rev, (text) => library(() => {
      const mission = parseMission(text);
      assertHeading(mission, mid);
      return serializeMission(checkpoint(mission, change, { now: new Date(now()) }));
    }));
    const after = parseMission(written.text);
    return missionView(project, mid, written.rev, after, slugIn(slugsFor(projectDir(project), mid, after), mid));
  }

  // ---- routing ----

  /** { get, post } for a decoded path, or null when there is no such route. */
  function route([kind, a, b, ...more], query) {
    if (more.length) return null;
    if (kind === 'projects') {
      if (a === undefined) return { get: () => listProjects() };
      if (b === undefined) return { get: () => overview(a) };
      if (b === 'board') return { get: () => showBoard(a), post: (body) => postBoard(a, body) };
      if (b === 'missions') return { get: () => listMissions(a) };
    }
    if (kind === 'missions' && a !== undefined) {
      if (b === undefined || b === 'tasks') return { get: () => showMission(a, b, query) };
      if (b === 'checkpoint') return { get: () => showMission(a, b, query), post: (body) => postCheckpoint(a, query, body) };
    }
    return null;
  }

  /** One path segment, decoded; throws on anything that could mean another place on disk. */
  function segment(raw) {
    let s = null;
    try { s = decodeURIComponent(raw); } catch { /* reported below */ }
    if (s === null || /[\\/:]/.test(s) || /[. ]$/.test(s) || DEVICE_RE.test(s) || /[\t\r\n]/.test(s) || printable(s) !== s) throw invalid('bad path');
    return s;
  }

  const reply = (res, status, body) => send(res, status, outbound(body));
  const refuse = (res, status, error, message) => reply(res, status, { error, message });

  function fail(res, err) {
    if (err instanceof ApiError) return refuse(res, err.status, err.code, scrubShort(err.message));
    if (err instanceof FileLockError) {                   // its own message names disk paths: never sent
      if (err.code === 'busy') return refuse(res, 409, 'busy', 'another change is being written; try again. If this stays, a leftover .lock file may need deleting');
      if (err.code === 'changed') return fail(res, stale());
      return refuse(res, 409, 'conflict', 'the file or its folder is read-only or in use');
    }
    if (process.env.ARGENT_DEBUG === '1') console.error('board route failed:', err);
    return send(res, 500, { error: 'internal' });
  }

  const handle = (req, res, path) => requestScan.run({ names: null, left: linkScanMax, over: false, walks: 0 }, () => handleRequest(req, res, path));

  async function handleRequest(req, res, path) {
    try {
      const isGet = req.method === 'GET';
      if (!isGet && req.method !== 'POST') return refuse(res, 405, 'method', 'only GET and POST');
      if (isGet ? !checks.sameOrigin(req) : !checks.originOk(req)) return refuse(res, 403, 'origin', 'only the Ops Room page may call this');
      if (!checks.bossOk(req)) return refuse(res, 401, 'boss token', 'the boss token is missing or wrong');
      const parts = path.split('/').slice(1).map(segment);
      const mark = req.url.indexOf('?');
      const found = parts.includes('') ? null : route(parts, new URLSearchParams(mark < 0 ? '' : req.url.slice(mark + 1)));
      if (!found) return refuse(res, 404, 'not found', 'no such route');
      if (isGet) return reply(res, 200, found.get());
      if (!found.post) return refuse(res, 405, 'method', 'this route is read-only');

      if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] ?? ''))) return refuse(res, 415, 'json only', 'send application/json');
      const t = now();
      hits = hits.filter((x) => t - x < 60_000);
      if (hits.length >= rate) return refuse(res, 429, 'slow down', 'too many changes in a minute');
      hits.push(t);
      const body = await readJson(req, bodyMax);
      if (body.tooBig) return refuse(res, 413, 'too big', `the body is over ${bodyMax} bytes`);
      const m = body.json;
      if (!m || typeof m !== 'object' || Array.isArray(m)) return refuse(res, 400, 'bad json', 'send a JSON object');
      return reply(res, 200, await found.post(m));
    } catch (err) {
      return fail(res, err);
    }
  }

  return { handle };
}
