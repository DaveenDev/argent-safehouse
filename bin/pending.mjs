#!/usr/bin/env node
// Pending-work scan: unmerged branches, dirty Covers, stashes, open items from state.md and
// board.md, and unpushed commits. Read-only (git runs with --no-optional-locks, so it never takes
// index.lock away from another session); local only (no network); never fails loudly (always exit 0).
//   node bin/pending.mjs [repo-path] [--json]
// Also imported by hooks/pending.mjs (scan, render).
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBoard } from './board-lib.mjs';

const MAX_LINES = 40, MAX_STATE = 10, MAX_BOARD = 10, MAX_BRANCHES = 60, MIN_LEFT_MS = 100;
const MAX_BOARD_BYTES = 256 * 1024;
// The scan is a PostToolUse hook with a 10 s timeout (settings.json). On this repo (11 worktrees) a full scan takes
// 2.5 to 3.5 s on a quiet machine, so 4 s often ran out; 7 s leaves room for node start and the write.
export const DEFAULT_BUDGET_MS = 7000;
const OPEN_STATUSES = ['IN_PROGRESS', 'BLOCKED', 'READY'];   // report order; board order inside each

const MAX_CALL_CAP_MS = 60000;
/** The per-command cap, scaled by ARGENT_PENDING_BUDGET_MS only when that is a finite number above the default; at most 60 s. */
export function scaledCap(cap, envValue) {
  const env = Number(envValue);
  if (!Number.isFinite(env) || env <= DEFAULT_BUDGET_MS) return cap;
  return Math.min(cap * (env / DEFAULT_BUDGET_MS), MAX_CALL_CAP_MS);
}

/**
 * One time budget shared by every command of a scan (all worktrees included).
 * run(cwd, args) returns trimmed stdout, or null on any failure or when the budget is spent.
 * left() tells callers whether to keep going.
 */
function budget(totalMs, now = Date.now) {
  const end = now() + totalMs;
  const left = () => end - now();
  // The per-command caps scale with ARGENT_PENDING_BUDGET_MS when it is set above the default (tests on a loaded
  // machine); unset, they are unchanged.
  const envValue = process.env.ARGENT_PENDING_BUDGET_MS;
  const run = (cwd, args, cap = 3000) => {
    const t = left();
    if (t < MIN_LEFT_MS) return null;
    try {
      return execFileSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8', timeout: Math.round(Math.min(scaledCap(cap, envValue), t)), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 4 << 20 }).trim();
    } catch { return null; }
  };
  return { run, left, spent: () => left() < MIN_LEFT_MS };
}

const clip = (s, n) => {
  s = String(s ?? '').replace(/[\u0000-\u001F\u007F-\u009F]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Bullet lines under "## Next steps" and "## Open questions..." in state.md. */
export function openItems(text) {
  const out = [];
  let on = false;
  for (const line of String(text).split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(line)) on = /^#{1,6}\s+(next steps|open questions)/i.test(line);
    else if (on && /^\s*[-*]\s+\S/.test(line)) out.push(clip(line.replace(/^\s*[-*]\s+/, ''), 110));
  }
  return out;
}

/** The board-lib.mjs parse warnings that mean an item line was left out. A test ties this wording to the parser. */
export const UNREAD_ITEM_WARNING = /looks like an item but has no valid ID|comes before any phase heading/;

/**
 * Reads a file of at most `max` bytes from one open handle, so the size checked is the size read: a file that grows
 * after the check is cut at max + 1 bytes and refused, never read whole. { text } or { note } (why it was not read).
 */
export function readBounded(path, max) {
  let fd;
  try {
    fd = openSync(path, 'r');
    if (!fstatSync(fd).isFile()) return { note: 'is not a regular file' };
    const buf = Buffer.alloc(max + 1);
    let n = 0, got;
    while (n < buf.length && (got = readSync(fd, buf, n, buf.length - n, null)) > 0) n += got;
    return n > max ? { note: `is over ${max / 1024} KB` } : { text: buf.toString('utf8', 0, n) };
  } catch { return { note: 'could not be read' }; } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* ignore */ } }
}

/** Open items of a board.md text as { items, unread }: items { id, status, title } (clipped: board text is data), and
 *  the count of lines that look like items but could not be read (no valid ID, or before any phase heading). */
function openBoardItems(text) {
  const board = parseBoard(text);
  const all = board.phases.flatMap((p) => p.items);
  const unread = board.warnings.filter((w) => UNREAD_ITEM_WARNING.test(w)).length;
  return { unread, items: OPEN_STATUSES.flatMap((s) => all.filter((i) => i.status === s))
    .map((i) => ({ id: clip(i.id, 20), status: clip(i.status, 12), title: clip(i.title, 90) })) };
}

/** Collects the pending work for a repo. Returns { repo, main, ...sections }, or null when not a git repo. */
export function scan(start = process.cwd(), { budgetMs = Number(process.env.ARGENT_PENDING_BUDGET_MS) || DEFAULT_BUDGET_MS, clock = Date.now } = {}) {   // the env override is for tests on a slow or loaded machine
  const b = budget(budgetMs, clock);
  const cwd = resolve(start);
  const top = b.run(cwd, ['rev-parse', '--show-toplevel']);
  if (!top) return null;
  const g = (...a) => b.run(cwd, a);
  const exists = (n) => g('rev-parse', '--verify', '--quiet', `refs/heads/${n}`) !== null;
  const main = ['master', 'main'].find(exists) ?? null;
  const current = g('branch', '--show-current') || '';
  const r = { repo: basename(top), main, branches: [], worktrees: [], stashes: [], items: [], board: [], notes: [], unpushed: null, skipped: 0 };

  if (main) {
    const rows = (g('for-each-ref', '--format=%(refname:short)\t%(contents:subject)', 'refs/heads') ?? '').split('\n').filter(Boolean).slice(0, MAX_BRANCHES);
    for (const row of rows) {
      const [name, subject = ''] = row.split('\t');
      if (name === main) continue;
      if (b.spent()) { r.skipped++; continue; }
      const lr = (g('rev-list', '--left-right', '--count', `${main}...${name}`) ?? '').split(/\s+/).map(Number);
      if (lr.length === 2 && lr[1] > 0) r.branches.push({ name, ahead: lr[1], behind: lr[0], subject: clip(subject, 60) });
    }
  }

  let block = {};
  for (const line of [...(g('worktree', 'list', '--porcelain') ?? '').split('\n'), '']) {
    if (line.startsWith('worktree ')) block = { path: line.slice(9).trim() };
    else if (line.startsWith('branch ')) block.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
    else if (line.trim() === 'detached') block.branch = '(detached)';
    else if (line.trim() === '' && block.path) {
      if (existsSync(block.path)) {
        if (b.spent()) r.skipped++;
        else {
          const st = b.run(block.path, ['status', '--porcelain'], 2000);
          const n = st ? st.split('\n').filter(Boolean).length : 0;
          if (n) r.worktrees.push({ name: basename(block.path), branch: block.branch ?? '?', changed: n });
        }
      }
      block = {};
    }
  }

  r.stashes = (g('stash', 'list', '--format=%gs') ?? '').split('\n').filter(Boolean).map((s) => clip(s, 80));

  if (current && g('rev-parse', '--abbrev-ref', `${current}@{upstream}`)) {
    const n = Number(g('rev-list', '--count', `${current}@{upstream}..HEAD`));
    if (n > 0) r.unpushed = { branch: current, count: n };
  }

  // state.md and board.md: the project's own dossier first, then the one in ~/argent-safehouse. Covers live beside
  // the main repo. The first folder holding either file wins and both are read from it, never one from each.
  const common = g('rev-parse', '--git-common-dir');   // may be relative (older git)
  const mainRoot = common ? dirname(resolve(top, common)) : top;
  const name = slug(basename(mainRoot));
  const home = process.env.ARGENT_HOME || homedir();
  for (const dir of [mainRoot, top, join(home, 'argent-safehouse')]) {
    const state = join(dir, 'dossier', 'projects', name, 'state.md');
    const board = join(dir, 'dossier', 'projects', name, 'board.md');
    if (!existsSync(state) && !existsSync(board)) continue;
    try { r.items = openItems(readFileSync(state, 'utf8')); } catch { /* missing or unreadable: skip */ }
    if (existsSync(board)) {   // a board that is absent is not a loss; one that is there but not read is named in the report
      const got = readBounded(board, MAX_BOARD_BYTES);
      if (got.note) r.notes.push(`board.md ${got.note}: its open items are not listed.`);
      else {
        try {
          const { items, unread } = openBoardItems(got.text);
          r.board = items;
          if (unread) r.notes.push(`board.md: ${unread === 1 ? '1 line looks like an item' : `${unread} lines look like items`} but could not be read (no valid ID, or before a phase heading).`);
        } catch { r.notes.push('board.md could not be parsed: its open items are not listed.'); }
      }
    }
    break;
  }

  if (b.spent()) r.skipped ||= 1;   // budget gone before the end: stashes or upstream may be missing too
  return r;
}

const empty = (r) => !r.branches.length && !r.worktrees.length && !r.stashes.length && !r.items.length && !r.board?.length && !r.notes?.length && !r.unpushed && !r.skipped;

/** Plain-text report, capped at 40 lines: when too long, the longest sections lose rows first, so none disappears. */
export function render(r) {
  if (!r || empty(r)) return 'No pending work found.';
  const sections = [];
  const section = (title, rows, cap = Infinity) => {
    if (rows.length) sections.push({ title, rows, shown: Math.min(rows.length, cap) });
  };
  section(`Unmerged branches (vs ${r.main})`, r.branches.map((b) => `${b.name}  +${b.ahead}/-${b.behind}  "${b.subject}"`), 12);
  section('Covers with uncommitted changes', r.worktrees.map((w) => `${w.name} [${w.branch}]  ${w.changed} file${w.changed === 1 ? '' : 's'}`), 8);
  section('Stashes', r.stashes, 5);
  if (r.unpushed) section('Unpushed commits', [`${r.unpushed.branch}: ${r.unpushed.count}`]);
  section('Open items in state.md', r.items, MAX_STATE);
  section('Open items in board.md', (r.board ?? []).map((i) => `${i.id}  ${i.status}  ${i.title}`), MAX_BOARD);
  const notes = (r.notes ?? []).map((n) => clip(n, 160));
  const room = MAX_LINES - (r.skipped ? 1 : 0) - notes.length;
  const height = () => sections.reduce((n, s) => n + 1 + s.shown + (s.rows.length > s.shown ? 1 : 0), 0);
  while (height() > room) sections.reduce((a, s) => (s.shown > a.shown ? s : a)).shown--;
  const L = sections.flatMap(({ title, rows, shown }) => [`${title}:`, ...rows.slice(0, shown).map((x) => `  ${x}`),
    ...(rows.length > shown ? [`  ... and ${rows.length - shown} more`] : [])]);
  L.push(...notes);
  if (r.skipped) L.push('Scan stopped early (time budget): some branches, Covers or stashes were not checked.');
  return L.join('\n');
}

const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const direct = Boolean(process.argv[1]) && real(process.argv[1]).toLowerCase() === real(fileURLToPath(import.meta.url)).toLowerCase();
if (direct) {
  try {
    const argv = process.argv.slice(2);
    const json = argv.includes('--json');
    const r = scan(argv.find((a) => !a.startsWith('--')) ?? process.cwd());
    console.log(json ? JSON.stringify(r ?? { error: 'not a git repository' }, null, 2) : r ? render(r) : 'Not a git repository.');
  } catch { /* never fail loudly */ }
  process.exit(0);
}
