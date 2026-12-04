#!/usr/bin/env node
// Setup check: is this machine ready for Argent Safehouse? Read-only, it changes nothing.
//   node bin/doctor.mjs    (or: npm run doctor, argent doctor)
//   exit 0: ready (warnings allowed), 1: something required is missing
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { probe } from './launch.mjs';
import { resolveClaude, ptyReason } from '../wire/console-core.mjs';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MARK = '/argent-safehouse/hooks/';   // the marker bin/install.mjs puts in every hook command it adds
const MIN_NODE = 20;

/** `where` / `which` output for a name, '' when not found. Fixed argv, never user input. */
export function whereOf(name, platform = process.platform) {
  try { return execFileSync(platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8', windowsHide: true, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return ''; }
}

/** Are Argent's hooks in <home>/.claude/settings.json? -> { ok } | { ok: false, why } */
export function hooksInstalled(home) {
  const f = join(home, '.claude', 'settings.json');
  if (!existsSync(f)) return { ok: false, why: 'missing' };
  let s;
  try { s = JSON.parse(readFileSync(f, 'utf8')); } catch { return { ok: false, why: 'bad json', file: f }; }
  const cmds = Object.values(s?.hooks ?? {}).flat().flatMap((g) => g?.hooks ?? []).map((h) => String(h?.command ?? ''));
  return cmds.some((c) => c.includes(MARK)) ? { ok: true } : { ok: false, why: 'not installed' };
}

const same = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

/**
 * Runs every check. Everything outside the process is injected so it can be tested.
 * Each result: { id, level: 'ok' | 'fail' | 'warn' | 'info', text, fix? }. 'fail' means Argent cannot work yet.
 */
export async function runChecks({
  env = process.env, app = APP, platform = process.platform, nodeVersion = process.versions.node,
  home = env.ARGENT_HOME || homedir(), whereImpl = (n) => whereOf(n, platform),
  importPty = () => import('node-pty'), probeImpl = probe,
} = {}) {
  const r = [];
  const install = 'run the installer: npm run install-hooks (in the Argent folder)';

  const major = Number(String(nodeVersion).split('.')[0]);
  r.push(major >= MIN_NODE
    ? { id: 'node', level: 'ok', text: `Node ${nodeVersion}` }
    : { id: 'node', level: 'fail', text: `Node ${nodeVersion} is too old (Argent needs ${MIN_NODE} or newer)`, fix: `install Node ${MIN_NODE}+ from https://nodejs.org, then open a new terminal` });

  const out = String(whereImpl('claude') ?? '');
  const rc = platform === 'win32' ? resolveClaude(out) : null;   // the same .exe / .cmd rule the console uses to start it
  const claude = platform === 'win32' ? (rc ? rc.args.at(-1) ?? rc.file : undefined) : out.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  r.push(claude
    ? { id: 'claude', level: 'ok', text: `Claude Code found (${claude})` }
    : { id: 'claude', level: 'fail', text: 'Claude Code was not found on PATH', fix: 'install Claude Code and sign in, then open a new terminal' });

  // Tools the Covers, the pending-work scan and the POSIX relay shell out to. First line of where/which, '' = missing.
  const tool = (name) => String(whereImpl(name) ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  const need = (id, name, what, fix) => { const p = tool(name); r.push(p ? { id, level: 'ok', text: `${name} found (${p})` } : { id, level: 'fail', text: `${name} was not found on PATH (${what})`, fix }); };
  need('git', 'git', 'Covers, the pending-work scan and git facts need it', 'install Git from https://git-scm.com, then open a new terminal');
  if (platform !== 'win32') {   // on Windows the hooks run through Node, and a bare bash there is WSL's, so it is not checked
    need('bash', 'bash', 'bin/cover.sh needs it', 'install bash with your package manager, then open a new terminal');
    need('curl', 'curl', 'hooks/relay.sh posts events with it', 'install curl with your package manager (for example apt install curl or brew install curl), then open a new terminal');
  }

  const tokenFile = join(app, '.argent-token');
  let hasToken = Boolean(env.ARGENT_TOKEN);
  if (!hasToken) { try { hasToken = existsSync(tokenFile) && readFileSync(tokenFile, 'utf8').trim().length > 0; } catch { /* unreadable */ } }
  r.push(hasToken
    ? { id: 'token', level: 'ok', text: 'Hook token present' }
    : { id: 'token', level: 'fail', text: 'No hook token yet (Argent is not set up on this machine)', fix: install });

  const h = hooksInstalled(home);
  if (h.ok) r.push({ id: 'hooks', level: 'ok', text: 'Hooks installed in ~/.claude/settings.json' });
  else if (h.why === 'bad json') r.push({ id: 'hooks', level: 'fail', text: `${h.file} is not valid JSON`, fix: 'fix that file by hand (the installer will not touch it), then run the installer' });
  else r.push({ id: 'hooks', level: 'fail', text: 'Hooks are not installed, so Claude Code sessions will not show up', fix: install });

  const link = join(home, 'argent-safehouse');
  let target = '';
  try { target = realpathSync(link); } catch { /* missing or dangling */ }
  if (same(app, link) || (target && same(target, app))) r.push({ id: 'link', level: 'ok', text: `~/argent-safehouse points to this folder` });
  else if (target) r.push({ id: 'link', level: 'fail', text: `~/argent-safehouse points to another folder (${target})`, fix: 'move that folder or link away, then run the installer' });
  else r.push({ id: 'link', level: 'fail', text: '~/argent-safehouse is missing (the hooks run from there)', fix: install });

  try {
    const mod = await importPty();
    if (typeof (mod?.spawn ?? mod?.default?.spawn) !== 'function') throw new Error('node-pty has no spawn()');
    r.push({ id: 'pty', level: 'ok', text: 'Terminal tabs available (node-pty)' });
  } catch (e) {
    r.push({ id: 'pty', level: 'warn', text: 'Terminal tabs are off (optional; everything else works)', fix: ptyReason(e, { appDir: app, nodeVersion: `v${nodeVersion}` }) });
  }

  const port = Number(env.ARGENT_PORT) || 7717;
  r.push(await probeImpl(port)
    ? { id: 'wire', level: 'info', text: `The Wire is running on port ${port}` }
    : { id: 'wire', level: 'info', text: `The Wire is not running (argent or npm start starts it)` });
  return r;
}

const MARKS = { ok: '✓', fail: '✗', warn: '!', info: '·' };

/** Printable report. */
export function format(results) {
  const lines = results.map((x) => `  ${MARKS[x.level]} ${x.text}${x.fix ? `\n      fix: ${x.fix}` : ''}`);
  const fails = results.filter((x) => x.level === 'fail').length;
  lines.push('', fails ? `Not ready: ${fails} thing${fails === 1 ? '' : 's'} to fix (marked ✗).` : 'Ready.');
  return lines.join('\n');
}

export const ready = (results) => !results.some((x) => x.level === 'fail');

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) {
  const results = await runChecks();
  console.log(`Argent Safehouse setup check\n  app: ${APP}\n\n${format(results)}`);
  process.exit(ready(results) ? 0 : 1);
}
