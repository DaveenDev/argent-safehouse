#!/usr/bin/env node
// Missions from the command line: argent mission <verb> ... (or node bin/mission.mjs <verb> ...).
//   new <title> [flags] | checkpoint <id> [flags] | status [<id>] | resume <id> [--owner T] | handoff <id> | help
// A mission is one file, dossier/projects/<project>/missions/M-NNN.md. Every change goes through bin/mission-lib.mjs.
// Project: --dir <project folder>, else --project <name> (dossier/projects/<name>, any case), else the project whose
// folder name matches the current folder's name (spaces, dashes and underscores alike).
// Safe write: a new mission never overwrites a file. A change holds a lock file (.M-NNN.md.lock) from read to write,
// is refused when the file changed in between (a hand edit), and goes through a temp file and a rename. A file that
// is not UTF-8 is never read or rewritten. board.md is only read, never written.
// Exit codes: 0 ok, 1 usage or mission error, 2 project or mission not found.
import { readFileSync, writeFileSync, statSync, existsSync, readdirSync, mkdirSync, realpathSync } from 'node:fs';
import { resolve, dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBoard } from './board-lib.mjs';
import {
  newMission, parseMission, serializeMission, checkpoint, resumePacket, printable, assertHeading, MISSION_ID_RE,
  MISSION_STATUSES, TASK_STATUSES, CLOSED, RECORD_NOTICE, SLUG_RE, assignSlugs, slugFromTitle, uniqueSlug,
} from './mission-lib.mjs';
import { handoffPacket } from './mission-handoff.mjs';
import { withLock, writeSafely, unchangedContent } from './file-lock.mjs';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EM = String.fromCharCode(0x2014);

export const HELP = `argent mission: missions that survive a session end (dossier/projects/<project>/missions/M-NNN.md)

Usage: argent mission <verb> [...] [--project <name> | --dir <project folder>]
  new <title>                 create a mission. Flags (those marked + may be repeated):
      --items ID,ID   --objective T   --scope+ T   --constraint+ T   --accept+ T   --depends+ T
      --agent+ NAME   --task+ T       --clearance+ T   --phase T     --owner T     --next T
      --provider T    --environment T   (where it runs, e.g. claude / local, optional)
  checkpoint <id>             record progress:
      --status S      --task+ T-n=STATE   --add-task+ T   --current T-n|none   --phase T   --owner T
      --provider T    --environment T
      --done+ T       --remaining+ T (replaces the list)   --clear-remaining   --file-touched+ PATH   --evidence+ T
      --dnr+ T (do not repeat)   --blocker+ T   --clear-blockers   --next T   --note T
  status [<id>]               list the missions, or one mission in short
  resume <id>                 print everything needed to carry on (changes nothing)
  resume <id> --owner T       the same, and take the mission over: records the owner, PLANNED or INTERRUPTED become ACTIVE
  handoff <id>                print a self-contained packet (rules and mission record) for another session or agent;
                              changes nothing and sends nothing. Secret-looking text is masked
  help                        this text
Also: argent resume [--project <name> | --dir <project folder>]  prints the resume brief of the one ACTIVE,
  INTERRUPTED or VERIFYING mission, with no ID and no change. Several: lists them, exit 1. None: says so, exit 2.

Every <id> may be the mission's slug instead (a readable name made from its title, shown as M-NNN (slug); it never changes).
Mission states: ${MISSION_STATUSES.join(', ')}
Task states: ${TASK_STATUSES.join(', ')}
A value that starts with -- is written as --flag=value. A folder named mission opens with: argent ./mission
Exit code 0 is ok, 1 a usage or mission error, 2 project or mission not found.`;

const ONE = ['project', 'dir'];
const MANY = new Set(['scope', 'constraint', 'accept', 'depends', 'agent', 'task', 'clearance', 'add-task', 'done', 'remaining', 'file-touched', 'evidence', 'dnr', 'blocker']);
const VERB_FLAGS = {
  new: ['items', 'objective', 'scope', 'constraint', 'accept', 'depends', 'agent', 'task', 'clearance', 'phase', 'owner', 'next', 'provider', 'environment'],
  checkpoint: ['status', 'task', 'add-task', 'current', 'phase', 'owner', 'provider', 'environment', 'done', 'remaining', 'clear-remaining', 'file-touched', 'evidence', 'dnr', 'blocker', 'clear-blockers', 'next', 'note'],
  status: [],
  resume: ['owner'],
  handoff: [],
};
const SWITCHES = new Set(['clear-blockers', 'clear-remaining']);

export class UsageError extends Error {}
export class NotFound extends Error {}

/** --key value or --key=value; "--" ends the flags. Repeatable flags come back as arrays. */
export function parseArgs(argv) {
  const pos = [], flags = {};
  const known = new Set([...ONE, ...Object.values(VERB_FLAGS).flat()]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (!pos.length && (a === '-h' || a === '--help')) { flags.help = true; continue; }
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('=');
    const k = eq < 0 ? a.slice(2) : a.slice(2, eq);
    if (!known.has(k)) throw new UsageError(`unknown option --${k}. Try argent mission help`);
    if (SWITCHES.has(k)) {
      if (eq >= 0) throw new UsageError(`--${k} takes no value`);
      flags[k] = true;
      continue;
    }
    const v = eq < 0 ? argv[++i] : a.slice(eq + 1);
    if (v === undefined || (eq < 0 && v.startsWith('--'))) throw new UsageError(`--${k} needs a value (a value starting with -- is written --${k}=value)`);
    // --task and --depends and friends repeat; any other flag given twice would silently lose one value.
    if (MANY.has(k)) (flags[k] ??= []).push(v);
    else if (k in flags) throw new UsageError(`--${k} was given twice`);
    else flags[k] = v;
  }
  return { pos, flags };
}

const norm = (s) => s.toLowerCase().replace(/[\s_-]+/g, '-');

/** The project folder for the --dir / --project / current-folder rules. Throws UsageError or NotFound. */
export function resolveProject({ flags, cwd, appRoot }) {
  if (flags.dir !== undefined) {
    if (!flags.dir.trim()) throw new UsageError('--dir needs a folder (it was empty)');
    const dir = resolve(cwd, flags.dir);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new NotFound(`no folder ${dir}`);
    return dir;
  }
  const projects = join(appRoot, 'dossier', 'projects');
  const folders = existsSync(projects) ? readdirSync(projects, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];
  let name;
  if (flags.project !== undefined) {
    const p = flags.project;
    if (!p.trim() || /[\\/]/.test(p) || p.includes('..')) throw new UsageError(`"${p}" is not a project name (no path separators or ..)`);
    name = folders.find((f) => f.toLowerCase() === p.toLowerCase());
    if (!name) throw new NotFound(`no project "${p}" in ${projects}. Projects: ${folders.join(', ') || 'none'}`);
  } else {
    const here = norm(basename(cwd));
    name = folders.find((f) => norm(f) === here);
    if (!name) throw new NotFound(`no dossier project matches this folder (${basename(cwd)}). Use --project <name>. Projects: ${folders.join(', ') || 'none'}`);
  }
  return join(projects, name);
}

/** A mission is named by its ID (M-NNN) or its slug (lowercase words and dashes); anything else is a usage error. */
function checkRef(ref, usage) {
  if (!ref) throw new UsageError(`usage: argent mission ${usage}`);
  const upper = ref.toUpperCase();
  // M-1 looks like an ID but is not one: a usage error, never looked up as a slug (slugs never look like IDs).
  if (!MISSION_ID_RE.test(upper) && (/^M-\d+$/.test(upper) || !SLUG_RE.test(ref.toLowerCase()))) throw new UsageError(`"${ref}" is not a mission ID (M-NNN) or a slug (lowercase words joined by dashes)`);
  return upper;
}

function missionPath(dir, ref, usage) {
  const upper = checkRef(ref, usage);
  if (MISSION_ID_RE.test(upper)) return join(dir, 'missions', `${upper}.md`);
  const hit = [...slugsOf(dir)].find(([, slug]) => slug === ref.toLowerCase());
  if (!hit) throw new NotFound(`no mission with the slug "${ref}" in ${join(dir, 'missions')}. Try argent mission status`);
  return join(dir, 'missions', `${hit[0]}.md`);
}

/** Map(ID to slug) of every readable mission file: the written slug, else one derived from the title (nothing is written). */
function slugsOf(dir) {
  const entries = [];
  for (const f of missionFiles(dir)) {
    try { entries.push({ id: f.slice(0, -3), mission: load(join(dir, 'missions', f)).mission }); } catch { /* unreadable: no slug; status names it */ }
  }
  return assignSlugs(entries);
}

function load(file) {
  let bytes;
  try { bytes = readFileSync(file); } catch (e) {
    if (e.code === 'ENOENT') throw new NotFound(`mission not found: ${file}`);
    throw e;
  }
  // Decoding anything else as UTF-8 and writing it back would damage it. UTF-16 without a BOM shows up as NUL bytes.
  let text = null;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { /* reported below */ }
  if (text === null || bytes.includes(0)) throw new Error(`${basename(file)} is not UTF-8 text; save it as UTF-8, then run this again`);
  return { text, mission: parseMission(text) };
}

const missionFiles = (dir) => {
  const folder = join(dir, 'missions');
  return existsSync(folder) ? readdirSync(folder).filter((f) => /^M-\d{3,}\.md$/.test(f)) : [];
};

function readBoard(dir) {
  try { return parseBoard(readFileSync(join(dir, 'board.md'), 'utf8')); } catch { return null; }
}

/** One past the highest mission number among the mission files and the board's mission: lines, so none is reused. */
function nextNumber(dir, board) {
  const names = [...missionFiles(dir), ...(board?.phases ?? []).flatMap((p) => p.items).map((it) => it.mission ?? '')];
  let max = 0;
  for (const n of names) for (const hit of n.matchAll(/\bM-(\d{3,9})\b/g)) max = Math.max(max, Number(hit[1]));
  return max + 1;
}

function create(dir, title, flags, now) {
  const board = readBoard(dir);
  const items = (flags.items ?? '').split(/[,\s]+/).filter(Boolean).map((x) => x.toUpperCase());
  const known = new Set((board?.phases ?? []).flatMap((p) => p.items).map((it) => it.id));
  const warnings = items.filter((id) => !known.has(id)).map((id) => `${id} is not on the board`);
  const fields = {
    title, project: basename(dir), boardItems: items, owner: flags.owner, phase: flags.phase, objective: flags.objective,
    scope: flags.scope, constraints: flags.constraint, acceptance: flags.accept, dependencies: flags.depends,
    agents: flags.agent, clearance: flags.clearance, tasks: flags.task, next: flags.next, provider: flags.provider,
    environment: flags.environment, now,
  };
  for (let n = nextNumber(dir, board), tries = 0; ; n++, tries++) {
    const id = `M-${String(n).padStart(3, '0')}`;
    const slug = uniqueSlug(slugFromTitle(title), new Set(slugsOf(dir).values()));   // read again on a retry: another session may have added one
    const text = newMission({ ...fields, id, slug });
    mkdirSync(join(dir, 'missions'), { recursive: true });
    const file = join(dir, 'missions', `${id}.md`);
    try {
      writeFileSync(file, text, { flag: 'wx' });   // never overwrites; another session may have just taken this number
    } catch (e) {
      if (e.code === 'EEXIST' && tries < 20) continue;
      throw e;
    }
    const said = [`created ${id} (${slug}) ${EM} ${title.trim()}`, `  ${file}`];
    if (items.length) said.push(`add "  mission: ${id}" under ${items.join(', ')} on the board`);
    return { said, warnings };
  }
}

function summary(m, slug) {
  const lines = [...RECORD_NOTICE, '', `${m.id}${slug ? ` (${slug})` : ''} ${EM} ${m.title}  (${m.status ?? 'unknown status'})`];
  for (const h of ['Board items', 'Owner', 'Provider', 'Environment', 'Current phase', 'Current task', 'Updated']) if (m.header(h)) lines.push(`  ${h}: ${m.header(h)}`);
  if (m.tasks.length) lines.push('  Tasks:', ...m.tasks.map((t) => `    ${t.id} ${t.status}  ${t.title}`));
  for (const name of ['Blockers', 'Next action', 'Last checkpoint']) {
    const e = m.entries(name);
    if (e.length) lines.push(`  ${name}:`, ...e.map((x) => `    ${x}`));
  }
  if (m.warnings.length) lines.push('  warnings:', ...m.warnings.map((w) => `    ${w}`));
  return lines.join('\n');
}

function list(dir) {
  const files = missionFiles(dir).sort((a, b) => Number(a.slice(2, -3)) - Number(b.slice(2, -3)));
  if (!files.length) return `no missions in ${join(dir, 'missions')}`;
  const slugs = slugsOf(dir);
  return files.map((f) => {
    let m;
    try { m = load(join(dir, 'missions', f)).mission; } catch (e) { return `${f.slice(0, -3)}  unreadable: ${e.message}`; }
    const task = m.header('Current task');
    return `${f.slice(0, -3)} (${slugs.get(f.slice(0, -3))})  ${m.status ?? '?'}  ${m.title}${task ? `  [${task}]` : ''}${m.header('Board items') ? `  (${m.header('Board items')})` : ''}`;
  }).join('\n');
}

/** A packet leaves this machine's rules behind, so the file it is made from must not be a link to some other file. */
function refuseLinks(dir, file) {
  if (!existsSync(file)) return;   // load() reports it
  if (realpathSync(file) !== join(realpathSync(dir), 'missions', basename(file))) {
    throw new Error(`${basename(file)} or the missions folder is a link; a handoff is only made from a real file in the project folder`);
  }
}

/** The packet for one open mission. The command it gives the receiver names the project, never a path on this machine. */
function handoff(dir, file, flags) {
  refuseLinks(dir, file);
  const { mission } = load(file);
  if (!mission.id) throw new Error(`${basename(file)} is not a mission file (no "# M-NNN ${EM} title" heading); fix it by hand first`);
  assertHeading(mission, basename(file, '.md'));
  if (CLOSED.includes(mission.status)) throw new Error(`${mission.id} is ${mission.status}; there is nothing to hand off. New work is a new mission`);
  const name = basename(dir);
  const where = flags.dir === undefined && /^[\w .-]+$/.test(name) ? `--project "${name}"` : '--dir "<project folder>"';
  return { mission, ...handoffPacket(mission, { where, slug: slugsOf(dir).get(basename(file, '.md')) }) };
}

const changeFrom = (flags) => ({
  status: flags.status, tasks: flags.task, addTasks: flags['add-task'], current: flags.current, phase: flags.phase,
  owner: flags.owner, provider: flags.provider, environment: flags.environment, done: flags.done, remaining: flags.remaining, clearRemaining: flags['clear-remaining'], files: flags['file-touched'], evidence: flags.evidence,
  dnr: flags.dnr, blockers: flags.blocker, clearBlockers: flags['clear-blockers'], next: flags.next, note: flags.note,
});

/**
 * Runs one mission command and returns the exit code. beforeWrite(file) runs between reading and writing (tests use
 * it to simulate a concurrent edit); io replaces the write steps; now() gives the time.
 */
export function run(argv, {
  cwd = process.cwd(), appRoot = APP, beforeWrite = () => {}, io, now = () => new Date(), lockWaitMs = 5000,
  out = (s) => console.log(s), err = (s) => console.error(s),
} = {}) {
  const say = (s) => out(printable(s));
  const warn = (list_) => { if (list_.length) err(printable(list_.map((w) => `warning: ${w}`).join('\n'))); };
  try {
    const { pos, flags } = parseArgs(argv);
    const [verb, ...args] = pos;
    if (verb === 'help' || flags.help) { out(HELP); return 0; }
    if (!Object.hasOwn(VERB_FLAGS, verb ?? '')) throw new UsageError(`${verb ? `unknown verb "${verb}"` : 'usage: argent mission <verb> ...'}. Try argent mission help`);
    const stray = Object.keys(flags).find((f) => !ONE.includes(f) && !VERB_FLAGS[verb].includes(f));
    if (stray) throw new UsageError(`--${stray} does not go with ${verb}. Try argent mission help`);

    if (verb === 'new') {
      if (!args.length) throw new UsageError('usage: argent mission new <title> [flags]');
      const r = create(resolveProject({ flags, cwd, appRoot }), args.join(' '), flags, now());
      say(r.said.join('\n'));
      warn(r.warnings);
      return 0;
    }
    if (args.length > 1) throw new UsageError(`${verb} takes one mission ID, not "${args.join(' ')}"`);
    if (verb === 'status' && !args.length) { say(list(resolveProject({ flags, cwd, appRoot }))); return 0; }
    if (args.length) checkRef(args[0], `${verb} <id>`);   // a bad ID is a usage error before anything is looked up
    const dir = resolveProject({ flags, cwd, appRoot });
    const file = missionPath(dir, args[0], `${verb} <id>`);
    if (verb === 'handoff') {
      const { text, masked, mission } = handoff(dir, file, flags);
      out(text);   // already printable
      if (masked) warn(['secret-looking text was masked in the packet; take it out of the mission file, and read the packet before you pass it on']);
      // The owner is not named here: it is mission text, and only the packet's copy is masked.
      if (mission.status === 'ACTIVE') warn([`${mission.id} is still ACTIVE. Checkpoint it and stop the session that holds it before another one takes over`]);
      return 0;
    }
    const first = load(file);   // a missing or unreadable file is reported before any lock is made
    const slug = slugsOf(dir).get(basename(file, '.md'));
    if (verb === 'status') { say(summary(first.mission, slug)); return 0; }
    if (verb === 'resume' && flags.owner === undefined) { say(resumePacket(first.mission, { slug })); return 0; }

    const { next, previous } = withLock(file, lockWaitMs, () => {
      const { text, mission } = load(file);
      assertHeading(mission, basename(file, '.md'));
      let change = changeFrom(flags);
      if (verb === 'resume') {
        if (CLOSED.includes(mission.status)) throw new Error(`${mission.id} is ${mission.status}; it cannot be taken over. New work is a new mission`);
        change = { owner: flags.owner, note: `resumed by ${flags.owner}` };
        if (mission.status === 'PLANNED' || mission.status === 'INTERRUPTED') change.status = 'ACTIVE';
      }
      const result = checkpoint(mission, change, { now: now() });
      beforeWrite(file);
      writeSafely(file, serializeMission(result), { unchanged: unchangedContent(file, text), io, inUse: 'the mission file is read-only or in use' });
      return { next: result, previous: mission };
    });
    if (verb === 'resume') {
      say(resumePacket(next, { slug }));
      const holder = previous.header('Owner');
      if (previous.status === 'ACTIVE' && holder && holder !== next.header('Owner')) {
        warn([`${next.id} was ACTIVE under ${holder}. Make sure that session is not still running before you work on it`]);
      }
    } else {
      say(`checkpoint recorded on ${next.id} (${next.status})`);
      warn(next.warnings);
    }
    return 0;
  } catch (e) {
    err(printable(e.message));
    return e instanceof NotFound ? 2 : 1;
  }
}

/**
 * argent resume: no ID. Finds the one ACTIVE, INTERRUPTED or VERIFYING mission of the project and prints the same brief as
 * `argent mission resume M-NNN` (without --owner). It never writes. Several candidates: listed, exit 1. None: exit 2.
 * ACTIVE, INTERRUPTED and VERIFYING (work in flight) count; BLOCKED, PLANNED, COMPLETED and ABANDONED do not (a
 * blocked one is named in the "none" message).
 */
export function runResume(argv, {
  cwd = process.cwd(), appRoot = APP, out = (s) => console.log(s), err = (s) => console.error(s),
} = {}) {
  try {
    const { pos, flags } = parseArgs(argv);
    if (flags.help) { out(HELP); return 0; }
    const stray = Object.keys(flags).find((f) => !ONE.includes(f));
    if (stray) throw new UsageError(`--${stray} does not go with resume. Try argent mission help`);
    if (pos.length) throw new UsageError(`argent resume takes no mission ID (got "${pos.join(' ')}"); use argent mission resume <id>`);
    const dir = resolveProject({ flags, cwd, appRoot });
    const found = [], blocked = [], slugs = slugsOf(dir);
    for (const f of missionFiles(dir).sort((a, b) => Number(a.slice(2, -3)) - Number(b.slice(2, -3)))) {
      try {
        const { mission } = load(join(dir, 'missions', f));
        if (['ACTIVE', 'INTERRUPTED', 'VERIFYING'].includes(mission.status)) found.push({ f, mission, slug: slugs.get(f.slice(0, -3)) });
        else if (mission.status === 'BLOCKED') blocked.push(f.slice(0, -3));
      } catch { /* an unreadable file is not a candidate; argent mission status names it */ }
    }
    if (!found.length) {
      throw new NotFound(`no ACTIVE, INTERRUPTED or VERIFYING mission in ${join(dir, 'missions')}.${blocked.length ? ` Blocked: ${blocked.join(', ')} (resume one by ID once its blocker is solved).` : ''} Try argent mission status`);
    }
    if (found.length > 1) {
      err(printable(`${found.length} missions could be resumed; pick one with argent mission resume <id>:\n${found.map(({ f, mission: m, slug }) => `  ${f.slice(0, -3)} (${slug})  ${m.status}  ${m.title}`).join('\n')}`));
      return 1;
    }
    out(printable(resumePacket(found[0].mission, { slug: found[0].slug })));
    return 0;
  } catch (e) {
    err(printable(e.message));
    return e instanceof NotFound ? 2 : 1;
  }
}

const isMain = () => { try { return resolve(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } };
if (process.argv[1] && isMain()) process.exitCode = run(process.argv.slice(2));
