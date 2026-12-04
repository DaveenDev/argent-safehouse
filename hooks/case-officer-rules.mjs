// What the Case Officer may write (used by case-officer-guard.mjs, the PreToolUse hook).
// Allowed: dossier/projects/<project>/missions/M-NNN.md in a project that has a board.md, and status-only edits to
// that board.md (READY -> IN_PROGRESS or BLOCKED, IN_PROGRESS -> BLOCKED, or adding a "mission: M-NNN" line to an item).
// A mission file's content is checked too: no task or history line removed, no ABANDONED, COMPLETED only when the CLI's
// completion checks pass, a closed mission left as it is. Text that cannot be parsed or read is denied.
import { readFileSync, realpathSync, lstatSync, existsSync } from 'node:fs';
import { resolve, relative, dirname, basename, join, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMission, completionFailures, missingHistory, CLOSED } from '../bin/mission-lib.mjs';

export const DOSSIER = join(dirname(fileURLToPath(import.meta.url)), '..', 'dossier');
// A project folder name cannot end in a dot or a space (Windows would treat those specially).
const TARGET_RE = /^projects\/([A-Za-z0-9_](?:[A-Za-z0-9._ -]*[A-Za-z0-9_-])?)\/(missions\/M-\d{3,}\.md|board\.md)$/;
const MOVES = new Set(['READY>IN_PROGRESS', 'READY>BLOCKED', 'IN_PROGRESS>BLOCKED']);
const STATUS_RE = /^ {2}status: (READY|IN_PROGRESS|BLOCKED)$/;
const MISSION_LINE_RE = /^ {2}mission: M-\d{3,}$/;
const ITEM_RE = /^- \[[ xX]\] /;
const META_RE = /^(?: {2}|\t)\s*\S/;

/** The real path of a file that may not exist yet: links are followed on the deepest part that does exist. */
function real(path) {
  let at = path;
  const rest = [];
  for (;;) {
    let found = null;
    try { found = lstatSync(at); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (found) return join(realpathSync.native(at), ...rest);   // a dangling link throws here, so it is blocked
    if (dirname(at) === at) return path;
    rest.unshift(basename(at));
    at = dirname(at);
  }
}

const linesOf = (text) => text.replace(/\r?\n$/, '').split(/\r?\n/);

/** null when `next` differs from `old` only in the allowed status moves and added mission lines. */
export function boardChange(old, next) {
  const before = linesOf(old);
  const after = linesOf(next);
  const added = [];
  let j = 0;
  for (let i = 0; i < after.length; i++) {
    if (j < before.length && after[i] === before[j]) { j++; continue; }
    const was = STATUS_RE.exec(before[j] ?? '');
    const now = STATUS_RE.exec(after[i]);
    if (was && now && MOVES.has(`${was[1]}>${now[1]}`)) { j++; continue; }
    if (MISSION_LINE_RE.test(after[i])) { added.push(i); continue; }
    return `board.md line ${i + 1}: only status moves (${[...MOVES].join(', ')}) and a new "  mission: M-NNN" line are allowed.`;
  }
  if (j !== before.length) return 'board.md: lines were removed.';
  for (const at of added) {
    let start = at - 1;
    while (start >= 0 && !ITEM_RE.test(after[start]) && META_RE.test(after[start])) start--;
    if (start < 0 || !ITEM_RE.test(after[start])) return `board.md line ${at + 1}: a mission line must sit under a board item.`;
    let count = 0;
    // board-lib keeps indented lines after a blank line inside the item, so the count goes past blanks.
    for (let i = start + 1; i < after.length && (META_RE.test(after[i]) || !after[i].trim()); i++) if (/^\s+mission\s*:/.test(after[i])) count++;
    if (count !== 1) return `board.md line ${at + 1}: the item already has a mission line.`;
  }
  return null;
}

/** null when the mission text `old` (null for a new file) may be replaced by `next`. `file` is the mission file's ID ("M-008"): the heading must name it. */
export function missionChange(old, next, file = null) {
  const after = parseMission(next);
  if (old !== null) {
    const before = parseMission(old);
    if (!before.id || !before.status) return 'the mission file on disk has no readable heading or Status line; it must be fixed by hand.';
    if (CLOSED.includes(before.status)) {
      return linesOf(old).join('\n') === linesOf(next).join('\n') ? null : `the mission is ${before.status}: a closed mission is not reopened or altered.`;
    }
    const gone = missingHistory(before.kept, after);
    if (gone) return `${gone} is missing: tasks and history lines are never removed or rewritten.`;
  }
  if (!after.id || !after.status) return 'the new mission text needs a "# M-NNN" heading and a Status line that names a mission state.';
  if (after.status === 'ABANDONED') return "ABANDONED is the Handler's or the boss's decision.";
  const why = after.status === 'COMPLETED' ? completionFailures(after) : [];
  if (why.length) return `the mission cannot be COMPLETED: ${why.join('; ')}.`;
  if (file !== null && after.id !== file) return `the heading says ${after.id} but the file is ${file}.md: the heading ID must match the file name.`;
  return null;
}

/** The text of the mission file now, or null when there is none. Throws on anything it cannot read as UTF-8 text. */
function current(file) {
  let bytes;
  try { bytes = readFileSync(file); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  if (bytes.includes(0)) throw new Error('it is not UTF-8 text');
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

/** null when the Case Officer may do this write, otherwise the reason it may not. */
export function checkWrite({ tool, filePath, content, cwd = process.cwd(), dossier = DOSSIER }) {
  if (tool !== 'Write') return `the Case Officer writes files with Write only, not ${tool}.`;
  if (typeof filePath !== 'string' || !filePath || typeof content !== 'string') return 'the write has no file path or content.';
  const target = real(resolve(cwd, filePath));
  const rel = relative(real(resolve(dossier)), target);
  const posix = rel.split(sep).join('/');
  const hit = !isAbsolute(rel) && TARGET_RE.exec(posix);
  if (!hit) return `the Case Officer may write only mission files and board status under dossier/projects/, not ${filePath}.`;
  if (hit[2] !== 'board.md') {
    if (!existsSync(join(resolve(dossier), 'projects', hit[1], 'board.md'))) return `project "${hit[1]}" has no board.md, so it takes no mission files.`;
    let was;
    try { was = current(target); } catch (e) { return `the mission file on disk cannot be read (${e.message}).`; }
    return missionChange(was, content, basename(hit[2], '.md'));
  }
  let old;
  try { old = readFileSync(target, 'utf8'); } catch { return 'the Case Officer does not create board.md.'; }
  return boardChange(old, content);
}
