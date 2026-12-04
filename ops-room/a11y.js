// Small pure helpers for readable text and accessible summaries (no DOM, so Node tests import them):
//   targetSummary / toolLine  the roster and Kanban show a short phrase instead of a raw shell command
//   stageSummary              one-line text for the canvases ("5 agents: 2 working, 1 needs Clearance")
//   newLogEntries             which Wire lines are new since the last render (the ticker adds lines instead of rebuilding)
//   nextFocusIndex            the Tab wrap rule shared by the dialogs

const SHELL = new Set(['Bash', 'PowerShell', 'BashOutput']);
const PATH_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'NotebookRead']);
const TERMINAL_STATES = new Set(['terminal', 'testing']);

const clip = (s, max) => (s.length > max ? `${s.slice(0, Math.max(1, max - 1)).trimEnd()}…` : s);
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const baseName = (p) => String(p ?? '').replace(/^["']|["']$/g, '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';

// `cd "some dir" && `, `cd dir; `, `pushd dir && ` at the start of a command
const CD_PREFIX = /^\s*(?:cd|pushd|Set-Location)\s+(?:"[^"]*"|'[^']*'|[^\s&;|]+)\s*(?:&&|\|\||;)\s*/i;
const CD_ONLY = /^\s*(?:cd|pushd|Set-Location)\s+\S/i;
// absolute or home paths: keep only the last segment ("E:/a/b/c.js", "~/x/y.sh", "/usr/lib/z")
const QUOTED_PATH = /(["'])(?:(?:[A-Za-z]:|~)?[\\/])[^"']*[\\/]([^"'\\/]+)\1/g;
const BARE_PATH = /(?<![\w.:/~-])(?:[A-Za-z]:|~)?[\\/](?:[^\s"'|&;<>\\/]+[\\/])+([^\s"'|&;<>\\/]+)/g;

/** A shell command, readable: first useful line, no leading cd chain, long paths cut to their file name, at most `max` characters. '' when nothing is left. */
export function shortCommand(cmd, max = 60) {
  const lines = String(cmd ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let s = '';
  for (const line of lines) {
    let l = line;
    while (CD_PREFIX.test(l)) l = l.replace(CD_PREFIX, '');
    if (!l || CD_ONLY.test(l)) continue;      // only a cd, or a cd cut off mid-path by the Wire's length limit
    s = l; break;
  }
  s = squash(s.replace(QUOTED_PATH, '$2').replace(BARE_PATH, '$1'));
  return clip(s, max);
}

/** What a tool is acting on, in a few words. `state` (the Ops state) helps when the tool name is not known. Full text belongs in a title tooltip. */
export function targetSummary({ tool = '', target = '', state = '' } = {}, max = 60) {
  const t = String(target ?? '').trim();
  if (!t) return '';
  if (SHELL.has(tool) || TERMINAL_STATES.has(state)) return shortCommand(t, max) || 'shell command';
  if (PATH_TOOLS.has(tool) || (!tool && state === 'typing')) return clip(baseName(t) || squash(t), max);
  return clip(squash(t.split(/\r?\n/)[0]), max);
}

/** "Edit main.js", "Bash: sed -n 1,40p main.js", "Used mcp tool" style line for the last tool an agent used. '' when unknown. */
export function toolLine(last, max = 60) {
  if (!last?.tool) return '';
  const name = last.tool.startsWith('mcp__') ? last.tool.split('__').slice(1).join(' › ') : last.tool;
  const sum = targetSummary(last, Math.max(10, max - name.length - 2));
  if (!sum) return name;
  return SHELL.has(last.tool) ? `${name}: ${sum}` : `${name} ${sum}`;
}

// ───────────── session ids and Handler rows ─────────────

/** A session id in a few characters: first 8 of a uuid, "demo·s1" for demo sessions. The full id belongs in a tooltip / copy. */
export function shortId(id, n = 8) {
  const s = String(id ?? '').replace(/^demo:\w+:/, 'demo·');
  return s.length > n ? s.slice(0, n) : s;
}

/** What a Wire log line says, without shell noise: "ran `cd x && npm test`" -> "ran npm test". */
function logPhrase(l) {
  const text = String(l?.text ?? '');
  const m = /^ran `([\s\S]*)`$/.exec(text);
  return m ? `ran ${shortCommand(m[1], 40) || 'a command'}` : text;
}

/** The Handler's current work in a few words: its latest Task description, else its latest Wire line. '' when nothing is known. */
export function handlerActivity(entId, log, max = 40) {
  const mine = (log ?? []).filter((l) => l.ent === entId);
  for (const l of mine) {
    const m = l.kind === 'task' ? /^briefed [^:]+: (.+)$/.exec(l.text) : null;
    if (m) return clip(squash(m[1]), max);
  }
  const last = mine.find((l) => l.kind !== 'start') ?? mine[0];
  return last ? clip(squash(logPhrase(last)), max) : '';
}

/**
 * When several sessions share a project every Handler row reads the same. For those sessions: a primary text (what the
 * Handler is doing) and the short session id as secondary. Sessions with a unique project get no entry (the row stays as it was).
 * `teams` is ops.roster(): [{ session, handler }], `log` the Wire ticker (newest first).
 */
export function handlerLabels(teams, log) {
  const count = new Map();
  for (const { session } of teams) count.set(session.project ?? '', (count.get(session.project ?? '') ?? 0) + 1);
  const out = new Map();
  for (const { session, handler } of teams) {
    if (count.get(session.project ?? '') < 2) continue;
    const secondary = shortId(session.id);
    out.set(session.id, { primary: handlerActivity(handler.id, log) || `session ${secondary}`, secondary });
  }
  return out;
}

// ───────────── canvas text summary ─────────────

const WORKING = new Set(['arriving', 'briefed', 'reading', 'typing', 'terminal', 'testing', 'vault', 'briefing', 'shredding', 'working']);
const VIEW = {
  '2d': 'Ops Room floor, 2D view',
  '3d': 'Ops Room floor, 3D view',
  hd3d: 'Ops Room floor, HD-3D view',
  tactical: 'Tactical Operations Room',
};

/** "5 agents: 2 working, 1 needs Clearance, 2 idle". Agents that are leaving do not count. */
export function agentCounts(ents) {
  const c = { total: 0, working: 0, clearance: 0, idle: 0 };
  for (const e of ents ?? []) {
    if (!e || e.leaving) continue;
    c.total++;
    if (e.state === 'clearance') c.clearance++;
    else if (!e.away && WORKING.has(e.state)) c.working++;
    else c.idle++;
  }
  return c;
}

export function stageSummary(ents, view = '2d') {
  const c = agentCounts(ents);
  const where = VIEW[view] ?? VIEW['2d'];
  if (!c.total) return `${where}. No agents on duty.`;
  const parts = [
    c.working && `${c.working} working`,
    c.clearance && `${c.clearance} ${c.clearance === 1 ? 'needs' : 'need'} Clearance`,
    c.idle && `${c.idle} idle`,
  ].filter(Boolean);
  return `${where}. ${c.total} ${c.total === 1 ? 'agent' : 'agents'}: ${parts.join(', ')}.`;
}

// ───────────── Wire ticker ─────────────

/**
 * The Wire lines (newest first) that are newer than `prevTop`, newest first. null when `prevTop` is not in the log any more
 * (the log was reset or replayed): the caller then rebuilds the list quietly.
 */
export function newLogEntries(log, prevTop) {
  if (!prevTop) return log.length ? null : [];
  const i = log.indexOf(prevTop);
  return i < 0 ? null : log.slice(0, i);
}

/** What the ticker should do for the current log: nothing, add lines at the top, or (log reset / replayed) rebuild. */
export function planTicker(log, prevTop) {
  if (log[0] === prevTop) return { mode: 'none', added: [] };
  const added = newLogEntries(log, prevTop);
  return added ? { mode: 'add', added } : { mode: 'rebuild', added: null };
}

/**
 * Whether the ticker's live region may announce. It stays off while the list is (re)filled and comes back on a moment
 * after the refill is on screen. mute() -> off now; rendered() -> true once per mute: the caller starts the timer; arm() -> on.
 */
export class LiveGate {
  constructor() { this.live = false; this.quiet = true; }
  mute() { this.live = false; this.quiet = true; }
  rendered() { if (!this.quiet) return false; this.quiet = false; return true; }
  arm() { if (!this.quiet) this.live = true; return this.live; }
}

// ───────────── roster ─────────────

/** The roster list is only replaced when its markup (clocks aside) changed; otherwise just the clocks move. */
export function rosterPlan(html, lastHtml) { return html === lastHtml ? 'clocks' : 'rebuild'; }

// ───────────── dialogs ─────────────

/** Where Tab should go inside a dialog with `count` focusable items and focus on `index` (-1: outside). null: let the browser move on. */
export function nextFocusIndex(count, index, shift) {
  if (count <= 0) return null;
  if (index < 0) return shift ? count - 1 : 0;
  if (shift && index === 0) return count - 1;
  if (!shift && index === count - 1) return 0;
  return null;
}
