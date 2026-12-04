// The packaged desktop app keeps a copy of Argent's code at ~/argent-safehouse, the path Claude Code already points at
// (the hooks run from ~/argent-safehouse/hooks, the Standing Orders import ~/argent-safehouse/dossier/...). To the Wire,
// the hooks and the installer it then looks exactly like a checkout, so none of them needed to change.
//
// This module keeps that copy in step with the app. The rules it never breaks:
//  - it only ever writes CODE_DIRS, CODE_FILES and runtime/. Everything else in the folder is the user's data
//    (dossier/, logs/, .argent-token, handler-todo.json, ...) and is never overwritten, moved or deleted.
//  - it refuses a folder that is a git checkout, a link to somewhere else, or something it did not create.
import { existsSync, lstatSync, readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync, rmSync, renameSync, realpathSync, rmdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

/** Folders of code that are replaced as a whole on an update (stale files in them are removed). */
export const CODE_DIRS = ['bin', 'hooks', 'wire', 'ops-room', 'agents', 'node_modules'];
export const CODE_FILES = ['standing-orders.md', 'package.json', 'LICENSE'];
export const MARKER = '.argent-payload.json';
export const runtimeName = (platform = process.platform) => (platform === 'win32' ? 'node.exe' : 'node');

const isDir = (p) => { try { return lstatSync(p).isDirectory(); } catch { return false; } };

/** Every regular file under dir, as posix paths relative to it. Links are skipped (a payload has none that matter). */
export function listFiles(dir) {
  const out = [];
  const walk = (rel) => {
    let entries;
    try { entries = readdirSync(join(dir, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r); else if (e.isFile()) out.push(r);
    }
  };
  walk('');
  return out;
}

/** Is it safe to write the copy into home? -> { ok: true } | { ok: false, reason: 'link' | 'checkout' | 'foreign', detail } */
export function checkHome(home) {
  let st;
  try { st = lstatSync(home); } catch { return { ok: true }; }                                   // does not exist yet
  if (st.isSymbolicLink()) {
    let detail = '';
    try { detail = realpathSync(home); } catch { /* dangling */ }
    return { ok: false, reason: 'link', detail };                                                // a dev checkout is linked here
  }
  if (!st.isDirectory()) return { ok: false, reason: 'foreign', detail: 'it is a file' };
  if (existsSync(join(home, '.git'))) return { ok: false, reason: 'checkout', detail: home };
  if (existsSync(join(home, MARKER))) return { ok: true };
  if (readdirSync(home).length === 0) return { ok: true };
  return { ok: false, reason: 'foreign', detail: 'it has files Argent did not put there' };
}

/** Text for the dialog when checkHome says no. */
export function describeRefusal(r, home) {
  if (r.reason === 'link') return `${home} is a link${r.detail ? ` to ${r.detail}` : ''}: you are running Argent from a source checkout. The desktop app does not overwrite that. Use "npm run desktop" in the checkout, or remove the link first.`;
  if (r.reason === 'checkout') return `${home} is a git checkout. The desktop app does not overwrite a source checkout. Use "npm run desktop" there instead.`;
  return `${home} already exists and was not created by the Argent desktop app (${r.detail}). Move or rename it, then start Argent again.`;
}

export function readMarker(home) {
  try { return JSON.parse(readFileSync(join(home, MARKER), 'utf8')); } catch { return null; }
}

/** Copy one file. A failure is recorded as critical: the copy at home is then not complete and is retried next start. */
function copyOne(from, to, warnings, critical = true) {
  try { mkdirSync(dirname(to), { recursive: true }); copyFileSync(from, to); return true; }
  catch (e) { warnings.push({ file: to, error: e.code ?? e.message, critical }); return false; }
}

/** Remove empty folders under dir, deepest first. Best effort. */
function pruneEmpty(dir) {
  for (const e of (() => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } })()) {
    if (e.isDirectory()) { pruneEmpty(join(dir, e.name)); try { rmdirSync(join(dir, e.name)); } catch { /* not empty */ } }
  }
}

/**
 * Put the runtime node in place. A running node.exe cannot be overwritten on Windows, but it can be renamed, so: copy
 * beside it, move the old one aside, move the new one in.
 */
export function installRuntime(from, to, warnings = []) {
  try {
    mkdirSync(dirname(to), { recursive: true });
    const next = `${to}.new`;
    copyFileSync(from, next);
    if (existsSync(to)) { try { rmSync(`${to}.old`, { force: true }); renameSync(to, `${to}.old`); } catch { rmSync(next, { force: true }); throw Object.assign(new Error('in use'), { code: 'EBUSY' }); } }
    renameSync(next, to);
    try { rmSync(`${to}.old`, { force: true }); } catch { /* still running: removed next time */ }
    return true;
  } catch (e) { warnings.push({ file: to, error: e.code ?? e.message, critical: false }); return false; }   // the old runtime keeps working
}

/**
 * Bring the copy at home up to date with the app's payload.
 * src: the payload root (bin/, hooks/, wire/, ...). runtimeSrc: the node binary to ship. seedDir: holds dossier/ templates.
 * Returns { ok: true, changed, copied, removed, seeded, warnings } or { ok: false, reason, detail }.
 */
export function syncPayload({ src, home, version, runtimeSrc, seedDir, platform = process.platform, force = false }) {
  const check = checkHome(home);
  if (!check.ok) return check;
  const runtime = join(home, 'runtime', runtimeName(platform));
  const marker = readMarker(home);
  const upToDate = marker?.version === version && CODE_DIRS.every((d) => !isDir(join(src, d)) || isDir(join(home, d))) && (!runtimeSrc || existsSync(runtime));
  if (upToDate && !force) return { ok: true, changed: false, copied: 0, removed: 0, seeded: [], warnings: [] };

  const warnings = [];
  let copied = 0, removed = 0;
  mkdirSync(home, { recursive: true });
  for (const d of CODE_DIRS) {
    if (!isDir(join(src, d))) continue;
    const want = new Set(listFiles(join(src, d)));
    for (const f of want) if (copyOne(join(src, d, f), join(home, d, f), warnings)) copied++;
    for (const f of listFiles(join(home, d))) {
      if (want.has(f)) continue;
      try { rmSync(join(home, d, f), { force: true }); removed++; } catch (e) { warnings.push({ file: join(home, d, f), error: e.code ?? e.message, critical: false }); }
    }
    pruneEmpty(join(home, d));
  }
  for (const f of CODE_FILES) if (existsSync(join(src, f)) && copyOne(join(src, f), join(home, f), warnings)) copied++;
  if (runtimeSrc && existsSync(runtimeSrc) && installRuntime(runtimeSrc, runtime, warnings)) copied++;

  // Seed the dossier: templates only for files that are not there yet, never an overwrite.
  const seeded = [];
  mkdirSync(join(home, 'dossier', 'projects'), { recursive: true });
  const seedRoot = seedDir ? join(seedDir, 'dossier') : '';
  if (seedRoot && isDir(seedRoot)) {
    for (const f of listFiles(seedRoot)) {
      const to = join(home, 'dossier', f);
      if (!existsSync(to) && copyOne(join(seedRoot, f), to, warnings, false)) seeded.push(f);
    }
  }

  // Written last: a half-finished sync is retried on the next start.
  if (!warnings.some((w) => w.critical)) {
    writeFileSync(join(home, MARKER), JSON.stringify({ version, syncedAt: new Date().toISOString() }, null, 2) + '\n');
  }
  return { ok: true, changed: true, copied, removed, seeded, warnings };
}
