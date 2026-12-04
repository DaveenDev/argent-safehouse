// First-run setup for the packaged app: run the real installer (bin/install.mjs) from the synced copy, with the hooks
// pointed at the Node the app ships (ARGENT_NODE), so Claude Code needs no Node of its own.
// The installer is the same one the CLI uses. It backs up ~/.claude/settings.json and CLAUDE.md before it changes them.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { existsSync, readFileSync } from 'node:fs';

/** Marker the installer puts in every hook command it adds (see MARK in bin/install.mjs). */
const HOOK_MARK = '/argent-safehouse/hooks/';

/** Are Argent's hooks in <claudeHome>/.claude/settings.json? Same test as bin/doctor.mjs. */
export function hooksInstalled(claudeHome = homedir()) {
  try {
    const s = JSON.parse(readFileSync(join(claudeHome, '.claude', 'settings.json'), 'utf8'));
    return Object.values(s?.hooks ?? {}).flat().flatMap((g) => g?.hooks ?? []).some((h) => String(h?.command ?? '').includes(HOOK_MARK));
  } catch { return false; }
}

/** The command that runs the installer. dry: show what it would change, write nothing. */
export function installerCommand({ home, nodePath, dry = false, env = process.env }) {
  return {
    file: nodePath,
    args: [join(home, 'bin', 'install.mjs'), '--no-link', ...(dry ? ['--dry-run'] : [])],
    env: { ...env, ARGENT_NODE: nodePath },
  };
}

/** Run it and collect the output. Resolves { ok, output }. spawn is injectable for tests. */
export function runInstaller(opts, spawn = spawnSync) {
  const c = installerCommand(opts);
  if (!existsSync(c.args[0])) return { ok: false, output: `The installer is missing: ${c.args[0]}` };
  const r = spawn(c.file, c.args, { env: c.env, encoding: 'utf8', windowsHide: true, timeout: 60_000 });   // fixed argv, no user input
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() || (r.error ? String(r.error.message) : '');
  return { ok: r.status === 0, output };
}
