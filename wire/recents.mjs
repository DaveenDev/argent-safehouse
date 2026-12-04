// Recent Claude sessions: session id, folder and last-active time only.
// The folder comes from the `cwd` field of a session line, never from the
// (lossy) encoded directory name. No other line content is kept.
import * as nodeFs from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEAD_BYTES = 64 * 1024;

export function isSessionId(s) {
  return typeof s === 'string' && ID_RE.test(s);
}

function readCwd(fs, file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = fs.readSync(fd, buf, 0, HEAD_BYTES, 0);
    for (const line of buf.toString('utf8', 0, n).split('\n')) {
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
      if (obj && typeof obj.cwd === 'string' && obj.cwd) return obj.cwd;
    }
  } catch {
    return null;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
  return null;
}

function isDir(fs, p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

const SCAN_MAX = 400;   // distinctFolders: session files opened at most, so a long history never makes this slow

/** distinctFolders: one entry per folder (the newest session), { folder, lastActive } only, no session id. Case-insensitive
 *  on Windows. Scans past `limit` session files (many sessions share a folder) up to SCAN_MAX files. */
export function listRecentSessions({ root = join(homedir(), '.claude', 'projects'), limit = 20, now = Date.now(), fs = nodeFs, distinctFolders = false, platform = process.platform } = {}) {
  const max = Number.isInteger(limit) && limit > 0 ? limit : 20;   // anything else (NaN, 0, negative, a string) falls back to 20
  const found = [];
  let dirs;
  try { dirs = fs.readdirSync(root); } catch { return []; }
  for (const d of dirs) {
    const dp = join(root, d);
    let files;
    try { files = fs.readdirSync(dp); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      const sessionId = f.slice(0, -6);
      if (!isSessionId(sessionId)) continue;
      const file = join(dp, f);
      let lastActive;
      try { lastActive = fs.statSync(file).mtimeMs; } catch { continue; }
      if (lastActive > now) lastActive = now;
      found.push({ sessionId, file, lastActive });
    }
  }
  found.sort((x, y) => (y.lastActive - x.lastActive) || (x.sessionId < y.sessionId ? -1 : x.sessionId > y.sessionId ? 1 : 0));   // equal times: stable by id
  const out = [];
  const seen = new Set();
  const keyOf = (p) => (platform === 'win32' ? p.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase() : p.replace(/\/+$/, '') || p);
  let scanned = 0;
  for (const c of found) {
    if (out.length >= max) break;
    if (distinctFolders && ++scanned > SCAN_MAX) break;
    const folder = readCwd(fs, c.file);
    if (!folder || !isDir(fs, folder)) continue;
    if (distinctFolders) {
      const k = keyOf(folder);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ folder, lastActive: c.lastActive });
    } else out.push({ sessionId: c.sessionId, folder, lastActive: c.lastActive });
  }
  return out;
}
