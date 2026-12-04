#!/usr/bin/env node
// The Mission Board from the command line: argent board <verb> ... (or node bin/board.mjs <verb> ...).
// Every change goes through bin/board-lib.mjs (parse -> operation -> serialize), never a hand edit of lines.
//   show [--phase N] [--status S] | add-phase <name> | add <phase> <title> [--priority P] [--depends ID,ID]
//   [--parent ID] [--status S] [--note T] | edit <id> <title> | move <id> [--phase N] [--index I] | status <id> <S>
//   done <id> [--evidence T] | reopen <id> [--reason T] | priority <id> <P> | note <id> <text>
//   follow-up <id> <title> [--priority P] | help
// Board: --file <path>, else --project <name> (dossier/projects/<name>/board.md, any case), else the project whose
// folder name matches the current folder's name (spaces, dashes and underscores alike).
// Safe write (bin/file-lock.mjs): a change holds the lock file .board.md.lock from read to write, is refused when
// board.md changed in between (a hand edit), and goes through a temp file in the same folder and a rename.
// Exit codes: 0 ok, 1 usage or board error, 2 board not found.
import { readFileSync, statSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBoard, serializeBoard } from './board-lib.mjs';
import { applyVerb, needInt, UsageError } from './board-verbs.mjs';
import { withLock, writeSafely, unchangedContent } from './file-lock.mjs';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EM = String.fromCharCode(0x2014);

export const HELP = `argent board: manage a project's Mission Board (dossier/projects/<project>/board.md)

Usage: argent board <verb> [...] [--project <name> | --file <path>]
  show [--phase N] [--status S]          list phases and items, then any warnings
  add-phase <name>                       add the next phase
  add <phase> <title> [--priority P] [--depends ID,ID] [--parent ID] [--status S] [--note TEXT]
  edit <id> <title>                      change an item's title
  move <id> [--phase N] [--index I]      move an item (I counts from 1; default: end of the phase)
  status <id> <STATUS>                   BACKLOG, READY, IN_PROGRESS, BLOCKED, DONE, CANCELLED
  done <id> [--evidence TEXT]            mark DONE, evidence goes into the notes
  reopen <id> [--reason TEXT]            back to READY
  priority <id> <P>                      low, normal, high, urgent
  note <id> <text>                       append to the item's notes
  follow-up <id> <title> [--priority P]  new item with parent: <id> (the old item stays as it is)
  help                                   this text

Without --project or --file, the project is the one whose folder name matches the current folder.
Text that starts with -- goes after a -- separator, flags before it: argent board note ARG-001 -- --force was used
-h and --help mean help only before the verb. To open a folder named board, use: argent ./board
Exit code 0 is ok, 1 a usage or board error, 2 board not found.`;

const VALUE_FLAGS = new Set(['project', 'file', 'phase', 'status', 'priority', 'depends', 'parent', 'note', 'index', 'evidence', 'reason']);

class NotFound extends Error {}

/** --key value or --key=value; "--" ends the flags. -h/--help count only before the verb. Positionals come back in order. */
export function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (!pos.length && (a === '-h' || a === '--help')) { flags.help = true; continue; }
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('=');
    const k = eq < 0 ? a.slice(2) : a.slice(2, eq);
    if (!VALUE_FLAGS.has(k)) throw new UsageError(`unknown option --${k}. Try argent board help`);
    const v = eq < 0 ? argv[++i] : a.slice(eq + 1);
    if (v === undefined) throw new UsageError(`--${k} needs a value`);
    flags[k] = v;
  }
  return { pos, flags };
}

const norm = (s) => s.toLowerCase().replace(/[\s_-]+/g, '-');

/** The board.md path for the --file / --project / current-folder rules. Throws UsageError or NotFound. */
export function resolveBoard({ flags, cwd, appRoot }) {
  if (flags.file) return resolve(cwd, flags.file);
  const projects = join(appRoot, 'dossier', 'projects');
  const folders = existsSync(projects) ? readdirSync(projects, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];
  const withBoard = () => folders.filter((f) => existsSync(join(projects, f, 'board.md')));
  let name;
  if (flags.project !== undefined) {
    const p = flags.project;
    if (!p.trim() || /[\\/]/.test(p) || p.includes('..')) throw new UsageError(`"${p}" is not a project name (no path separators or ..)`);
    name = folders.find((f) => f.toLowerCase() === p.toLowerCase());
    if (!name) throw new NotFound(`no project "${p}" in ${projects}. Projects with a board: ${withBoard().join(', ') || 'none'}`);
  } else {
    const here = norm(basename(cwd));
    name = folders.find((f) => norm(f) === here);
    if (!name) throw new NotFound(`no dossier project matches this folder (${basename(cwd)}). Use --project <name>. Projects with a board: ${withBoard().join(', ') || 'none'}`);
  }
  const file = join(projects, name, 'board.md');
  if (!existsSync(file)) throw new NotFound(`project ${name} has no board.md (${file})`);
  return file;
}

/** Throws unless the file still has the mtime and size it had when read. */
export function assertUnchanged(file, before) {
  let now;
  try { now = statSync(file); } catch { now = null; }
  if (!now || now.mtimeMs !== before.mtimeMs || now.size !== before.size) throw new Error('board.md changed while editing, run again');
}

/**
 * Checks the file is unchanged, writes a temp file next to it, renames it over the board. before is the text that was
 * read, or the file's stats from then. io lets tests fail a step.
 */
export function writeBoardSafely(file, text, before, io = {}) {
  const unchanged = typeof before === 'string' ? unchangedContent(file, before) : () => assertUnchanged(file, before);
  writeSafely(file, text, { unchanged, io, inUse: 'board.md is read-only or in use' });
}

function show(board, flags) {
  const lines = [];
  if (board.title) lines.push(board.title);
  let phases = board.phases;
  if (flags.phase !== undefined) {
    const n = needInt(flags.phase, '--phase', 0);
    phases = phases.filter((p) => p.number === n);
    if (!phases.length) throw new Error(`no Phase ${n} on this board`);
  }
  const want = flags.status?.toUpperCase();
  for (const p of phases) {
    const items = p.items.filter((it) => !want || it.status === want);
    if (want && !items.length) continue;
    lines.push('', `Phase ${p.number} ${EM} ${p.name}`);
    for (const it of items) lines.push(`  [${it.checked ? 'x' : ' '}] ${it.id} ${EM} ${it.title}  (${[it.status, it.priority].filter(Boolean).join(', ')})`);
    if (!items.length) lines.push('  (no items)');
  }
  if (board.warnings.length) lines.push('', 'warnings:', ...board.warnings.map((w) => `  ${w}`));
  return lines;
}

const VERBS = new Set(['show', 'add-phase', 'add', 'edit', 'move', 'status', 'done', 'reopen', 'priority', 'note', 'follow-up']);

/**
 * Runs one board command and returns the exit code. Output goes through out/err (one call per block of lines).
 * beforeWrite(file) runs between reading and writing (tests use it to simulate a concurrent edit); io goes to writeBoardSafely.
 */
export function run(argv, {
  cwd = process.cwd(), appRoot = APP, beforeWrite = () => {}, io, lockWaitMs = 5000,
  out = (s) => console.log(s), err = (s) => console.error(s),
} = {}) {
  try {
    const { pos, flags } = parseArgs(argv);
    const [verb, ...args] = pos;
    if (verb === 'help' || flags.help) { out(HELP); return 0; }
    if (!verb) throw new UsageError('usage: argent board <verb> ... Try argent board help');
    if (!VERBS.has(verb)) throw new UsageError(`unknown verb "${verb}". Try argent board help`);
    const file = resolveBoard({ flags, cwd, appRoot });
    const read = () => {
      try { return readFileSync(file, 'utf8'); } catch { throw new NotFound(`board not found: ${file}`); }
    };
    const first = read();   // a missing board is reported before any lock is made
    if (verb === 'show') { out(show(parseBoard(first), flags).join('\n')); return 0; }
    const { board, said } = withLock(file, lockWaitMs, () => {
      const text = read();
      const held = parseBoard(text);
      const lines = applyVerb(held, verb, args, flags);
      const next = serializeBoard(held);
      beforeWrite(file);
      writeBoardSafely(file, next, text, io);
      return { board: held, said: lines };
    }, { writer: 'change' });
    out(said.join('\n'));
    const warnings = [...board.warnings, ...board.opWarnings];
    if (warnings.length) err(warnings.map((w) => `warning: ${w}`).join('\n'));
    return 0;
  } catch (e) {
    err(e.message);
    return e instanceof NotFound ? 2 : 1;
  }
}

const isMain = () => { try { return resolve(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } };
if (process.argv[1] && isMain()) process.exitCode = run(process.argv.slice(2));
