#!/usr/bin/env node
// Project intelligence from the command line: argent intelligence [--project NAME] [--json] (or node bin/intelligence.mjs).
// Read-only: it reads board.md and missions/M-NNN.md of one project, passes them to bin/intelligence-lib.mjs and prints
// the result. It writes nothing and stores nothing. Reads are bounded (file sizes, number of mission files) and only
// regular files named M-NNN.md are read (no symlinks, no other names). A mission file that cannot be read is skipped
// and named in a warning; a board that cannot be read is an error.
// Project: --project <name> (dossier/projects/<name>, any case), else the project whose folder name matches the current folder.
// Exit codes: 0 ok, 1 usage or board error, 2 project or board not found.
import { readFileSync, lstatSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBoard } from './board-lib.mjs';
import { resolveProject, UsageError, NotFound } from './mission.mjs';
import { parseMission, MISSION_ID_RE } from './mission-lib.mjs';
import { intelligence } from './intelligence-lib.mjs';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EM = String.fromCharCode(0x2014);
export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_MISSIONS = 500;

export const HELP = `argent intelligence: numbers derived from a project's board and missions (read-only)

Usage: argent intelligence [--project <name>] [--json]
  Progress per phase and overall, blocked work, overdue work, abandoned missions, recurring blockers,
  active agents, mission history and items done per week. Computed on each run from
  dossier/projects/<project>/board.md and missions/M-NNN.md; nothing is stored or written.
  --json    print the raw result instead of the report

Without --project, the project is the one whose folder name matches the current folder.
Exit code 0 is ok, 1 a usage or board error, 2 project or board not found.`;


function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help' || a === 'help') flags.help = true;
    else if (a === '--json') flags.json = true;
    else if (a === '--project' || a.startsWith('--project=')) {
      const v = a === '--project' ? argv[++i] : a.slice('--project='.length);
      if (v === undefined) throw new UsageError('--project needs a value');
      if ('project' in flags) throw new UsageError('--project was given twice');
      flags.project = v;
    } else throw new UsageError(`unknown argument "${a}". Try argent intelligence help`);
  }
  return flags;
}

/** Text of a regular UTF-8 file within the size limit; throws Error with a plain reason otherwise. */
function readBounded(file) {
  const info = lstatSync(file);
  if (!info.isFile()) throw new Error('not a regular file');
  if (info.size > MAX_FILE_BYTES) throw new Error(`larger than ${MAX_FILE_BYTES / 1024} KB`);
  const bytes = readFileSync(file);
  if (bytes.includes(0)) throw new Error('not UTF-8 text');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('not UTF-8 text'); }
}

/** { board, missions, warnings } for a project folder. Board problems throw; mission problems become warnings. */
export function loadProject(dir) {
  const boardFile = join(dir, 'board.md');
  if (!existsSync(boardFile)) throw new NotFound(`project ${basename(dir)} has no board.md (${boardFile})`);
  let board;
  try { board = parseBoard(readBounded(boardFile)); } catch (e) { throw new Error(`board.md: ${e.message}`); }
  const warnings = [];
  const folder = join(dir, 'missions');
  let names = [];
  try {
    // lstat, not stat: a symlink or junction named missions is not followed.
    let info = null;
    try { info = lstatSync(folder); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e; }
    if (info && !info.isDirectory()) warnings.push('missions is a link or not a folder: skipped');
    else if (info) names = readdirSync(folder).filter((f) => MISSION_ID_RE.test(f.replace(/\.md$/, '')) && f.endsWith('.md')).sort();
  } catch (e) { warnings.push(`missions folder not readable: ${e.message}`); }
  if (names.length > MAX_MISSIONS) { warnings.push(`${names.length} mission files: only the first ${MAX_MISSIONS} were read`); names = names.slice(0, MAX_MISSIONS); }
  const missions = [];
  for (const f of names) {
    try { missions.push(parseMission(readBounded(join(folder, f)))); } catch (e) { warnings.push(`${f} skipped: ${e.message}`); }
  }
  return { board, missions, warnings: [...board.warnings.map((w) => `board: ${w}`), ...warnings] };
}

const day = (iso) => (iso ? iso.slice(0, 10) : 'unknown');

/** The report as lines of text. */
export function format(r, warnings = []) {
  const L = [];
  const pc = (p) => `${p.done}/${p.counted} done (${p.percent}%)` + (p.total !== p.counted ? `, ${p.total - p.counted} cancelled` : '');
  const open = (p) => Object.entries(p.byStatus).filter(([s]) => s !== 'DONE' && s !== 'CANCELLED').map(([s, n]) => `${n} ${s}`).join(', ');
  L.push(`Project intelligence (${r.generatedAt})`, '', 'Progress');
  L.push(`  overall: ${pc(r.progress.project)}${open(r.progress.project) ? `  [${open(r.progress.project)}]` : ''}`);
  for (const p of r.progress.phases) L.push(`  Phase ${p.number} ${EM} ${p.name}: ${pc(p)}${open(p) ? `  [${open(p)}]` : ''}`);

  L.push('', 'Blocked');
  for (const it of r.blocked.items) L.push(`  item ${it.id} ${EM} ${it.title}${it.reason ? `: ${it.reason}` : ''}`);
  for (const m of r.blocked.missions) L.push(`  mission ${m.id} ${EM} ${m.title}${m.reasons.length ? `: ${m.reasons.join('; ')}` : ''}`);
  if (!r.blocked.items.length && !r.blocked.missions.length) L.push('  (none)');

  L.push('', `Overdue (open items idle more than ${r.overdue.thresholdDays} days)`);
  for (const it of r.overdue.items) L.push(`  ${it.id} ${EM} ${it.title} (${it.status}, last activity ${day(it.lastActivity)}, ${it.idleDays} days)`);
  if (!r.overdue.items.length) L.push('  (none)');
  L.push(`  age unknown (no dated mission): ${r.overdue.unknownAge.length}${r.overdue.unknownAge.length ? ` (${r.overdue.unknownAge.join(', ')})` : ''}`);

  L.push('', `Abandoned missions (marked, or idle more than ${r.abandoned.thresholdDays} days)`);
  for (const m of r.abandoned.missions) L.push(`  ${m.id} ${EM} ${m.title} (${m.reason}${m.idleDays === null ? '' : `, ${m.idleDays} days`})`);
  if (!r.abandoned.missions.length) L.push('  (none)');
  L.push(`  age unknown (no dated log): ${r.abandoned.unknownAge.length}${r.abandoned.unknownAge.length ? ` (${r.abandoned.unknownAge.join(', ')})` : ''}`);

  L.push('', 'Recurring blockers');
  for (const b of r.recurringBlockers) L.push(`  ${b.count}x ${b.text} (${b.holders.join(', ')})`);
  if (!r.recurringBlockers.length) L.push('  (none)');

  L.push('', 'Active agents');
  for (const a of r.activeAgents) L.push(`  ${a.agent}: ${a.missions.join(', ')}`);
  if (!r.activeAgents.length) L.push('  (none)');

  L.push('', 'Mission history');
  for (const m of r.missionHistory) L.push(`  ${m.id} ${m.status ?? '?'} ${EM} ${m.title} (${day(m.started)} to ${day(m.lastActivity)}, tasks ${m.tasksDone}/${m.tasksTotal})`);
  if (!r.missionHistory.length) L.push('  (no missions)');

  const v = r.velocity;
  L.push('', `Velocity (items done per week, last ${v.weeks.length} weeks)`);
  for (const w of v.weeks) L.push(`  week of ${w.weekStart}: ${w.done}`);
  L.push(`  in window: ${v.doneInWindow}, average ${v.perWeek} per week`);
  L.push(`  done with no date: ${v.undated} of ${v.totalDone} done items`);

  if (warnings.length) L.push('', 'warnings:', ...warnings.map((w) => `  ${w}`));
  return L;
}

/** Runs the command and returns the exit code. now is injectable for tests. */
export function run(argv, { cwd = process.cwd(), appRoot = APP, now = () => Date.now(), out = (s) => console.log(s), err = (s) => console.error(s) } = {}) {
  try {
    const flags = parseArgs(argv);
    if (flags.help) { out(HELP); return 0; }
    const dir = resolveProject({ flags: { project: flags.project }, cwd, appRoot });
    const { board, missions, warnings } = loadProject(dir);
    const report = intelligence({ board, missions, now: now() });
    if (flags.json) { out(JSON.stringify(report, null, 2)); if (warnings.length) err(warnings.map((w) => `warning: ${w}`).join('\n')); }
    else out(format(report, warnings).join('\n'));
    return 0;
  } catch (e) {
    err(e.message);
    return e instanceof NotFound ? 2 : 1;
  }
}

const isMain = () => { try { return resolve(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } };
if (process.argv[1] && isMain()) process.exitCode = run(process.argv.slice(2));
