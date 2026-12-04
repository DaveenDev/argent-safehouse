#!/usr/bin/env node
// Installs Argent Safehouse into Claude Code at the user level (~/.claude).
//   node bin/install.mjs             install / update (idempotent)
//   node bin/install.mjs --dry-run   show what would change, write nothing
//   node bin/install.mjs --uninstall remove our hooks, status line, env and Standing Orders block
//   --force                          overwrite existing operative files in ~/.claude/agents
//   --no-link                        do not run `npm link` (the argent command)
//
// What it does:
//  1. Links ~/argent-safehouse -> this folder (a junction on Windows), so hook commands and
//     CLAUDE.md @imports get a path with no spaces.
//  2. Creates .argent-token (shared secret between relay.sh and the Wire) if missing.
//  3. Merges env, permissions, hooks and (only if you have none) a statusLine into ~/.claude/settings.json (backup first).
//  4. Copies the operatives in agents/ to ~/.claude/agents/ (never overwrites unless --force).
//  5. Adds the Standing Orders block to ~/.claude/CLAUDE.md between markers.
//  6. Runs npm link so the `argent` command is on PATH (skip with --no-link).
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, symlinkSync, realpathSync, readdirSync, lstatSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const args = new Set(process.argv.slice(2));
const DRY = args.has('--dry-run'), UNINSTALL = args.has('--uninstall'), FORCE = args.has('--force');

const APP = resolve(fileURLToPath(new URL('..', import.meta.url)));
// ARGENT_HOME / ARGENT_TOKEN_FILE exist so tests can install into a throwaway folder.
const HOME = process.env.ARGENT_HOME || homedir();
const TOKEN_FILE = process.env.ARGENT_TOKEN_FILE || join(APP, '.argent-token');
const LINK = join(HOME, 'argent-safehouse');
const LINK_POSIX = LINK.replace(/\\/g, '/');
const CLAUDE = join(HOME, '.claude');
const SETTINGS = join(CLAUDE, 'settings.json');
const CLAUDE_MD = join(CLAUDE, 'CLAUDE.md');
const AGENTS = join(CLAUDE, 'agents');
const MARK = '/argent-safehouse/hooks/';
// ARGENT_NODE: the Node binary the hooks run on. Unset (the default) it is whatever `node` is on PATH. The desktop app
// sets it to the Node it ships, so Claude Code needs no Node of its own. The path goes in as typed when it has no
// spaces (that works in bash, cmd and PowerShell alike); with spaces it is quoted, which bash and cmd accept.
const NODE_BIN = (process.env.ARGENT_NODE ?? '').replace(/\\/g, '/');
if (/["`$\r\n]/.test(NODE_BIN)) { console.error('✗ ARGENT_NODE has a quote, backtick or $ in it, which a shell would expand inside the hook command. Use a path without them.'); process.exit(1); }
const NODE = !NODE_BIN ? 'node' : /[\s'&|;<>()]/.test(NODE_BIN) ? `"${NODE_BIN}"` : NODE_BIN;
const BEGIN = '<!-- argent-safehouse:begin (managed by bin/install.mjs) -->';
const END = '<!-- argent-safehouse:end -->';

// On Windows a bare `bash` can resolve to WSL (System32\bash.exe), so use the Node relay there.
const RELAY = platform() === 'win32'
  ? `${NODE} "${LINK_POSIX}/hooks/relay.mjs"`
  : `bash "${LINK_POSIX}/hooks/relay.sh"`;
// Status line: feeds the Accounts panel its 5 h / weekly numbers. Only set when the user has no statusLine of their own.
const STATUSLINE = `${NODE} "${LINK_POSIX}/hooks/statusline.mjs"`;
const GUARD =`${NODE} "${LINK_POSIX}/hooks/clearance.mjs"`;
const RELAY_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Notification',
  'SubagentStart', 'SubagentStop', 'Stop', 'PreCompact', 'SessionEnd'];
// Boss inbox: hands Ops Room messages to a session. Blocking on purpose (it returns context), but
// fails silent (a stopped Wire never holds the agent up). The timeout is generous on purpose: under
// load, Node start-up alone took 2.5-12 s, and Claude Code discards output from a hook it kills.
const INBOX_TIMEOUT_S = 15;
const INBOX = `${NODE} "${LINK_POSIX}/hooks/inbox.mjs"`;
const INBOX_EVENTS = ['UserPromptSubmit', 'Stop'];   // not PostToolUse: delivery at the next prompt or end of turn is enough
// Pending-work scan: after a git commit / merge, lists unfinished branches, dirty Covers and open items.
// Claude Code's hook `if` field (permission-rule syntax) keeps Node from starting on other Bash
// commands; the script filters the command again as a second guard and fails silent (~5 s cap).
// `if` takes one rule, so each subcommand gets its own handler; -C/-c forms are caught by the wildcard.
const PENDING_TIMEOUT_S = 10;
const PENDING = `${NODE} "${LINK_POSIX}/hooks/pending.mjs"`;
const PENDING_IF = ['Bash(git *commit*)', 'Bash(git *merge*)'];
// Work Registry hook (hooks/work.mjs): briefing, branch-change note and auto checkpoints. Separate from the Clearance
// guard, fail-soft (always exit 0). SessionEnd gets an explicit 5 s timeout (the default is 1.5 s); StopFailure is the
// safety net for a usage-limit stop. Claude Code withholds hooks until the folder is trusted.
const WORK = `${NODE} "${LINK_POSIX}/hooks/work.mjs"`;
const WORK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'PreCompact', 'SessionEnd', 'StopFailure'];
const WORK_TIMEOUT_S = 5;
const WORK_SESSIONEND_TIMEOUT_S = 5;
const PERMS = {
  deny: ['Read(./.env)', 'Read(./.env.*)', 'Read(./secrets/**)', 'Bash(git push --force:*)'],
  ask: ['Bash(git push:*)', 'Bash(npm publish:*)', 'Bash(git merge:*)'],
};

const log = (s) => console.log(s);
const act = (what, fn) => { log(`${DRY ? '[dry-run] would ' : ''}${what}`); if (!DRY) fn(); };

// ── 1. link ──────────────────────────────────────────────────────────────
function link() {
  if (resolve(APP).toLowerCase() === resolve(LINK).toLowerCase()) return log('✓ app already lives at ~/argent-safehouse');
  if (existsSync(LINK) || isLink(LINK)) {
    let target = '';
    try { target = realpathSync(LINK); } catch { /* dangling */ }
    if (target && resolve(target).toLowerCase() === resolve(APP).toLowerCase()) return log(`✓ ${LINK} -> ${APP}`);
    console.error(`✗ ${LINK} exists and is not a link to this folder. Move it away and re-run.`);
    process.exit(1);
  }
  act(`link ${LINK} -> ${APP}`, () => symlinkSync(APP, LINK, platform() === 'win32' ? 'junction' : 'dir'));
}
function isLink(p) { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } }

// ── 2. token ─────────────────────────────────────────────────────────────
function token() {
  const f = TOKEN_FILE;
  if (existsSync(f)) { log('✓ .argent-token exists'); return readFileSync(f, 'utf8').trim(); }
  const t = randomBytes(24).toString('hex');
  act('create .argent-token', () => writeFileSync(f, t + '\n', { mode: 0o600 }));
  return t;
}

// ── 3. settings.json ─────────────────────────────────────────────────────
function readSettings() {
  if (!existsSync(SETTINGS)) return {};
  try { return JSON.parse(readFileSync(SETTINGS, 'utf8')); }
  catch (e) { console.error(`✗ ${SETTINGS} is not valid JSON (${e.message}). Fix it first.`); process.exit(1); }
}

function writeSettings(s, before) {
  const out = JSON.stringify(s, null, 2) + '\n';
  if (out === before) return log('✓ settings.json already up to date');
  act(`update ${SETTINGS} (backup alongside)`, () => {
    mkdirSync(CLAUDE, { recursive: true });
    if (existsSync(SETTINGS)) copyFileSync(SETTINGS, `${SETTINGS}.argent-backup-${Date.now()}`);
    writeFileSync(SETTINGS, out);
  });
}

const isOurs = (h) => String(h.command ?? '').includes(MARK);
// Remove only our own hook entries; a group that also holds someone else's hook keeps those.
const withoutOurs = (groups) => groups
  .map((g) => ({ ...g, hooks: (g?.hooks ?? []).filter((h) => !isOurs(h)) }))
  .filter((g) => g.hooks.length);

// The port the hooks will use: an existing settings.json value wins, then this shell's ARGENT_PORT, then 7717.
// A value must be an integer 1..65535; anything else is ignored with a note on stderr.
function pickPort(existing) {
  for (const [v, where] of [[existing, 'settings.json env'], [process.env.ARGENT_PORT, 'ARGENT_PORT']]) {
    if (v === undefined) continue;
    const t = String(v).trim();
    if (/^\d{1,5}$/.test(t) && Number(t) >= 1 && Number(t) <= 65535) {
      const p = String(Number(t));
      const shell = String(process.env.ARGENT_PORT ?? '').trim();
      if (where === 'settings.json env' && shell && shell !== p) log(`note: your shell has ARGENT_PORT=${shell}, but settings.json already sets ${p}, and that one is kept (edit env.ARGENT_PORT in settings.json to change it).`);
      return p;
    }
    console.error(`! ${where} port "${v}" is not an integer from 1 to 65535; ignored (falling back to the next source, then 7717).`);
  }
  return '7717';
}

function installSettings(tok) {
  const raw = existsSync(SETTINGS) ? readFileSync(SETTINGS, 'utf8') : '';
  const s = readSettings();
  const port = pickPort(s.env?.ARGENT_PORT);
  s.env = { ...(s.env ?? {}), ARGENT_PORT: port, ARGENT_TOKEN: tok };
  s.permissions ??= {};
  for (const [k, rules] of Object.entries(PERMS)) {
    const cur = new Set(s.permissions[k] ?? []);
    for (const r of rules) cur.add(r);
    s.permissions[k] = [...cur];
  }
  s.hooks ??= {};
  for (const ev of RELAY_EVENTS) {
    const groups = withoutOurs(s.hooks[ev] ?? []);
    const needsMatcher = ev === 'PreToolUse' || ev === 'PostToolUse';
    // async: the agent never waits on the relay (process spawn alone is ~150-300 ms on Windows).
    groups.push({ ...(needsMatcher ? { matcher: '*' } : {}), hooks: [{ type: 'command', command: RELAY, async: true }] });
    if (INBOX_EVENTS.includes(ev)) {
      groups.push({ ...(needsMatcher ? { matcher: '*' } : {}), hooks: [{ type: 'command', command: INBOX, async: false, timeout: INBOX_TIMEOUT_S }] });
    }
    if (ev === 'PreToolUse') groups.push({ matcher: 'Bash|PowerShell|Write|Edit|MultiEdit', hooks: [{ type: 'command', command: GUARD }] });
    if (ev === 'PostToolUse') groups.push({ matcher: 'Bash', hooks: PENDING_IF.map((rule) => ({ type: 'command', command: PENDING, if: rule, timeout: PENDING_TIMEOUT_S })) });
    if (WORK_EVENTS.includes(ev)) groups.push({ hooks: [{ type: 'command', command: WORK, async: false, timeout: ev === 'SessionEnd' ? WORK_SESSIONEND_TIMEOUT_S : WORK_TIMEOUT_S }] });
    s.hooks[ev] = groups;
  }
  // StopFailure has no relay entry: only the work hook listens there.
  s.hooks.StopFailure = [...withoutOurs(s.hooks.StopFailure ?? []), { hooks: [{ type: 'command', command: WORK, async: false, timeout: WORK_TIMEOUT_S }] }];
  if (!s.statusLine || isOurs(s.statusLine)) s.statusLine = { type: 'command', command: STATUSLINE };
  else log('✓ your own statusLine is kept (the Accounts panel then has no 5 h / weekly bars for Claude Code)');
  writeSettings(s, raw);
  return port;
}

function uninstallSettings() {
  const raw = existsSync(SETTINGS) ? readFileSync(SETTINGS, 'utf8') : '';
  const s = readSettings();
  if (s.env) { delete s.env.ARGENT_PORT; delete s.env.ARGENT_TOKEN; if (!Object.keys(s.env).length) delete s.env; }
  for (const ev of Object.keys(s.hooks ?? {})) {
    s.hooks[ev] = withoutOurs(s.hooks[ev]);
    if (!s.hooks[ev].length) delete s.hooks[ev];
  }
  if (s.hooks && !Object.keys(s.hooks).length) delete s.hooks;
  if (s.statusLine && isOurs(s.statusLine)) delete s.statusLine;
  writeSettings(s, raw);
  log('  note: permission rules were left in place (they may predate the safehouse). Remove them by hand if unwanted.');
}

// ── 4. operatives ────────────────────────────────────────────────────────
function agents() {
  const src = join(APP, 'agents');
  for (const f of readdirSync(src).filter((f) => f.endsWith('.md'))) {
    const dst = join(AGENTS, f);
    if (existsSync(dst) && !FORCE) { log(`✓ agents/${f} exists (use --force to overwrite)`); continue; }
    act(`copy operative ${f} -> ${AGENTS}`, () => { mkdirSync(AGENTS, { recursive: true }); copyFileSync(join(src, f), dst); });
  }
}

// ── 5. Standing Orders ───────────────────────────────────────────────────
function standingOrders(remove = false) {
  const cur = existsSync(CLAUDE_MD) ? readFileSync(CLAUDE_MD, 'utf8') : '';
  const re = new RegExp(`\\n?${esc(BEGIN)}[\\s\\S]*?${esc(END)}\\n?`);
  let next = cur.replace(re, '\n');
  if (!remove) {
    const body = readFileSync(join(APP, 'standing-orders.md'), 'utf8').trim();
    next = `${next.trimEnd()}\n\n${BEGIN}\n${body}\n${END}\n`;
  }
  next = next.replace(/^\n+/, '');
  if (next === cur) return log('✓ CLAUDE.md already up to date');
  act(`${remove ? 'remove' : 'write'} Standing Orders block in ${CLAUDE_MD}`, () => {
    if (existsSync(CLAUDE_MD)) copyFileSync(CLAUDE_MD, `${CLAUDE_MD}.argent-backup-${Date.now()}`);
    writeFileSync(CLAUDE_MD, next);
  });
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ── 6. the `argent` command ──────────────────────────────────────────────
// `npm link` (from the app root) puts argent on PATH through npm's global shim. Skip it with --no-link.
// A custom ARGENT_HOME is a throwaway (test) install: npm link is global, so it is skipped there unless
// ARGENT_NPM_JS names a stand-in script (tests only).
function cliLink() {
  const fallback = `node "${join(APP, 'bin', 'argent.mjs')}"`;
  if (args.has('--no-link')) return log(`✓ argent command skipped (--no-link). Run it with: ${fallback}`);
  if (DRY) return log(`[dry-run] would run npm link in ${APP} to put argent on PATH`);
  const stub = process.env.ARGENT_TEST === '1' ? process.env.ARGENT_NPM_JS : undefined;   // tests only
  if (process.env.ARGENT_HOME && !stub) return log(`✓ argent command skipped (custom ARGENT_HOME). Run it with: ${fallback}`);
  log(`run npm link in ${APP} (puts argent on PATH)`);
  const r = stub
    ? spawnSync(process.execPath, [stub, 'link'], { cwd: APP, stdio: 'inherit' })
    : spawnSync('npm', ['link'], { cwd: APP, stdio: 'inherit', shell: platform() === 'win32' });   // fixed arguments, no user input
  if (r.status !== 0) log(`✗ npm link failed. The installer is otherwise done; run the command with: ${fallback}`);
  else log('✓ argent is on PATH (open a new terminal, then run argent in any folder)');
}

// ── run ──────────────────────────────────────────────────────────────────
log(`Argent Safehouse ${UNINSTALL ? 'uninstall' : 'install'}${DRY ? ' (dry run)' : ''}\n  app:    ${APP}\n  claude: ${CLAUDE}${NODE_BIN ? `\n  node:   ${NODE_BIN} (hooks run on this)` : ''}\n`);
if (UNINSTALL) {
  uninstallSettings();
  standingOrders(true);
  log(`\nLeft in place: ${LINK}, ~/.claude/agents/*.md, .argent-token, dossier/, and the global argent command (npm link). Delete them by hand if you want them gone.`);
  log(`To remove the argent command, run: npm unlink -g ${JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')).name}`);
} else {
  link();
  const tok = token();
  const port = installSettings(tok);   // the port actually written for the hooks
  agents();
  standingOrders();
  cliLink();
  // The Wire reads ARGENT_PORT from its own shell (wire/server.mjs), not from settings.json, so a custom port needs the variable at start.
  const start = port === '7717' ? '`npm start`' : `\`ARGENT_PORT=${port} npm start\` (PowerShell: \`$env:ARGENT_PORT=${port}; npm start\`)`;
  log(`\nDone. Start the Wire with ${start}, then open http://127.0.0.1:${port}.
New Claude Code sessions pick up the hooks; restart any session that is already running.`);
}
