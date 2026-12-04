#!/usr/bin/env node
// argent: run in any folder. Makes sure the Wire is up, records the folder as a project,
// starts that folder's Handler and opens the Ops Room with the folder selected.
//   argent            this folder          argent <path>   that folder          argent --help
//   argent doctor     check this machine's setup (changes nothing)
// On a machine that is not set up yet it shows the setup check and, in a terminal, offers to run the installer.
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { homedir } from 'node:os';
import { probe, startWire, openBrowser } from './launch.mjs';
import { runChecks, format, ready, hooksInstalled } from './doctor.mjs';
import { normalizeFolder } from '../wire/folder-dialog.mjs';
import { run as boardRun } from './board.mjs';
import { run as missionRun, runResume } from './mission.mjs';
import { run as intelligenceRun } from './intelligence.mjs';
import { run as exportRun } from './argent-export.mjs';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const HELP = `argent: open a folder in the Argent Safehouse Ops Room

Usage:
  argent              use the current folder
  argent here         same as above
  argent <path>       use that folder
  argent doctor       check this machine's setup (changes nothing)
  argent board ...    manage the project's Mission Board (argent board help)
  argent mission ...  create, checkpoint and resume missions (argent mission help)
  argent resume       print the resume brief of the one active, interrupted or verifying mission (no ID)
  argent intelligence progress, blocked, overdue and velocity numbers (argent intelligence help)
  argent export      copy the project's definition, board and open missions into a repo's .argent/ (argent export --help)
  argent import      apply a cloud session's checkpoint.md from a repo's .argent/ (argent import --help)
  argent --no-open    do everything except open the browser
  argent --help       this text

It starts the Wire if it is down, adds the folder as a project, starts its Handler
and opens the Ops Room with that project selected. On a machine that is not set up yet
it shows what is missing and offers to run the installer. Exit code 0 is ok, 1 is a problem.`;

/** The hook token, the same way wire/replay.mjs reads it: ARGENT_TOKEN, else <app>/.argent-token. */
export function readToken(env = process.env, tokenFile = join(APP, '.argent-token')) {
  if (env.ARGENT_TOKEN) return env.ARGENT_TOKEN;
  try { return existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() : ''; } catch { return ''; }
}

/** Ask a yes/no question in the terminal. Anything but y / yes is no. */
export async function askYesNo(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return /^y(es)?$/i.test((await rl.question(question)).trim()); } finally { rl.close(); }
}

/** Run bin/install.mjs in this terminal (its own output and prompts). Resolves true when it finished cleanly. */
export function runInstaller() {
  const r = spawnSync(process.execPath, [join(APP, 'bin', 'install.mjs')], { stdio: 'inherit' });   // fixed arguments, no user input
  return r.status === 0;
}

/**
 * No hook token: Argent is not set up here. Show the setup check, then (in a terminal only) offer the installer.
 * Returns the token after a good install, or '' (the caller exits 1).
 */
async function firstRun({ env, tokenFile, doctorImpl, askImpl, installImpl, interactive, out, err }) {
  err('No hook token found: Argent is not set up on this machine yet.');
  const results = await doctorImpl();
  out(format(results));
  const blocking = results.filter((x) => x.level === 'fail' && (x.id === 'node' || x.id === 'claude'));
  if (blocking.length) { err('Fix the items marked ✗ above first, then run argent again.'); return ''; }
  if (!interactive) { err(`Run the installer first: npm run install-hooks (in ${APP}), or set ARGENT_TOKEN.`); return ''; }
  out(`\nThe installer adds Argent's hooks, operatives and Standing Orders to ~/.claude (it backs up what it changes first).
To see exactly what it would change without changing anything: node "${join(APP, 'bin', 'install.mjs')}" --dry-run`);
  if (!(await askImpl('Run the installer now? [y/N] '))) { err('Nothing was changed. When you are ready: npm run install-hooks'); return ''; }
  if (!(await installImpl())) { err('The installer did not finish. Its messages above say why; nothing after the failed step was changed.'); return ''; }
  const token = readToken(env, tokenFile);
  if (!token) { err('The installer finished but no hook token was found. Run argent doctor to see what is missing.'); return ''; }
  out('Set up. Restart any Claude Code session that was already running so it picks up the hooks.\n');
  return token;
}

/** Returns the exit code. Everything outside the process is injected so it can be tested. */
export async function run(argv, {
  cwd = process.cwd(), env = process.env, tokenFile, home = env.ARGENT_HOME || homedir(),
  probeImpl = probe, startWireImpl = startWire, openImpl = openBrowser, fetchImpl = fetch,
  doctorImpl = () => runChecks({ env, home }), askImpl = askYesNo, installImpl = runInstaller,
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  out = (s) => console.log(s), err = (s) => console.error(s),
} = {}) {
  if (argv[0] === 'board') return boardRun(argv.slice(1), { cwd, out, err });   // a folder really named board: argent ./board
  if (argv[0] === 'mission') return missionRun(argv.slice(1), { cwd, out, err });   // same: argent ./mission
  if (argv[0] === 'resume') return runResume(argv.slice(1), { cwd, out, err });   // a folder really named resume: argent ./resume
  if (argv[0] === 'intelligence') return intelligenceRun(argv.slice(1), { cwd, out, err });   // same: argent ./intelligence
  if (argv[0] === 'export' || argv[0] === 'import') return exportRun(argv[0], argv.slice(1), { cwd, out, err });   // a folder really named export: argent ./export
  const flags = argv.filter((a) => a.startsWith('-'));
  const rest = argv.filter((a) => !a.startsWith('-'));
  if (flags.includes('--help') || flags.includes('-h')) { out(HELP); return 0; }
  const unknown = flags.find((f) => f !== '--no-open');
  if (unknown) { err(`Unknown option ${unknown}. Try argent --help.`); return 1; }
  if (rest.length > 1) { err('Give one folder at most. Try argent --help.'); return 1; }
  if (rest[0] === 'doctor') {                       // a folder really named doctor: argent ./doctor
    const results = await doctorImpl();
    out(`Argent Safehouse setup check\n  app: ${APP}\n\n${format(results)}`);
    return ready(results) ? 0 : 1;
  }

  const target = rest.length === 0 || rest[0] === 'here' ? cwd : resolve(cwd, rest[0]);
  const folder = normalizeFolder(target);
  if (!folder) { err(`${target} is not a usable folder (it must be an existing local directory).`); return 1; }

  const port = Number(env.ARGENT_PORT) || 7717;
  let token = readToken(env, tokenFile);
  if (!token) {
    token = await firstRun({ env, tokenFile, doctorImpl, askImpl, installImpl, interactive, out, err });
    if (!token) return 1;
  } else if (!hooksInstalled(home).ok) {
    out("Note: Argent's hooks are not in ~/.claude/settings.json, so Claude Code sessions will not show up in the Ops Room. Run argent doctor to see what to fix.");
  }

  if (await probeImpl(port)) out(`The Wire is up on port ${port}.`);
  else {
    out('The Wire is down; starting it...');
    const w = await startWireImpl({ port });
    if (!w.ok) { err(`The Wire did not start. See ${w.logPath}`); return 1; }
    out('The Wire is up.');
  }

  let res;
  try {
    res = await fetchImpl(`http://127.0.0.1:${port}/projects/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Argent-Token': token },
      body: JSON.stringify({ path: folder }),
      signal: AbortSignal.timeout(15000),
    });
  } catch { err(`The Wire is not reachable on port ${port}.`); return 1; }
  let body = {};
  try { body = await res.json(); } catch { /* no body */ }
  if (res.status === 401) { err('The Wire refused the token (401). Is .argent-token the one the Wire uses?'); return 1; }
  if (!res.ok || !body.ok || typeof body.tab?.id !== 'string') { err(`The Wire refused: ${body.error ?? `HTTP ${res.status}`}`); return 1; }
  if (!/^[\w-]{1,40}$/.test(body.tab.id)) { err('The Wire answered with an unusable project id.'); return 1; }

  out(`${body.started ? 'Started the Handler for' : 'The Handler is already running for'} ${folder}`);
  const url = `http://127.0.0.1:${port}/?project=${encodeURIComponent(body.tab.id)}`;
  if (flags.includes('--no-open')) out(`Open ${url}`);
  else out((await openImpl(url)) === false ? `Could not open a browser. Open ${url}` : `Opened ${url}`);
  return 0;
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };   // npm link makes a symlink on POSIX
if (process.argv[1] && isMain()) {
  run(process.argv.slice(2)).then((code) => process.exit(code));
}
