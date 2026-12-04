// Folder validation for the Wire. (The native folder dialog that used to live here is gone:
// folders now come from the recent-folders list or from the `argent` command.)
import { statSync } from 'node:fs';
import { win32, posix } from 'node:path';

const MAX_PATH = 1024;
const isDirReal = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** A usable project folder: absolute, not UNC, an existing directory, at most 1024 chars. Else null.
 *  Returns the resolved path, so C:\x\. and C:\y\..\x are one project. */
export function normalizeFolder(p, isDir = isDirReal, platform = process.platform) {
  if (typeof p !== 'string' || !p || p.length > MAX_PATH) return null;
  if (/^[\\/]{2}/.test(p) || !(platform === 'win32' ? win32 : posix).isAbsolute(p) || !isDir(p)) return null;
  if (platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(p)) return null;   // rejects root-relative \foo
  return (platform === 'win32' ? win32 : posix).resolve(p);
}
