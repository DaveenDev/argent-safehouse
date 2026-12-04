// Desktop launcher: start the Wire hidden if it is not answering, then open the room.
import { spawn } from 'node:child_process';
import { openSync, closeSync, mkdirSync, appendFileSync } from 'node:fs';
import { request } from 'node:http';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function probe(port, timeoutMs = 300) {
  return new Promise((done) => {
    const req = request({ host: '127.0.0.1', port, path: '/news', method: 'GET', timeout: timeoutMs }, (res) => {
      res.resume();
      done(res.statusCode === 200);
    });
    req.on('timeout', () => { req.destroy(); done(false); });
    req.on('error', () => done(false));
    req.end();
  });
}

// Only ever called with a local room URL or a log file path (the URL may carry ?project=<tab id>), never raw user input.
// Resolves true when the opener started, false when it could not (the caller then prints the URL).
export function openBrowser(target, platform = process.platform) {
  const [file, args] = platform === 'win32' ? ['cmd.exe', ['/d', '/c', 'start', '""', target]]
    : [platform === 'darwin' ? 'open' : 'xdg-open', [target]];
  return new Promise((done) => {
    let c;
    try { c = spawn(file, args, { windowsHide: true, detached: true, stdio: 'ignore' }); } catch { done(false); return; }
    c.on('error', () => done(false));
    c.on('spawn', () => { c.unref(); done(true); });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Start the Wire hidden and wait until it answers. Resolves { ok, logPath }; on failure a line is added to the log.
 * appRoot: the folder that holds wire/server.mjs and logs/. The default is this checkout; the desktop app passes its
 * synced copy at ~/argent-safehouse. nodePath: the Node binary that runs the Wire. The default is this process, right for the CLI. The desktop app passes
 * the system Node instead, because there process.execPath is the Electron binary, which would open another window.
 */
export async function startWire({
  port = Number(process.env.ARGENT_PORT) || 7717,
  nodePath = process.execPath,
  env,
  appRoot = root,
  spawnImpl = spawn,
  probeImpl = probe,
  logDir = join(appRoot, 'logs'),
  waitMs = 5000,
  pollMs = 200,
} = {}) {
  mkdirSync(logDir, { recursive: true });
  const logPath = join(logDir, `wire-${new Date().toISOString().slice(0, 10)}.log`);
  const fd = openSync(logPath, 'a');
  let child;
  try {
    child = spawnImpl(nodePath, [join(appRoot, 'wire', 'server.mjs')], {
      cwd: appRoot, detached: true, windowsHide: true, stdio: ['ignore', fd, fd], ...(env ? { env } : {}),
    });
    child.unref?.();
  } finally { closeSync(fd); }

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await sleep(pollMs);
    if (await probeImpl(port)) return { ok: true, logPath };
  }
  appendFileSync(logPath, `\n[launcher ${new Date().toISOString()}] the Wire did not answer on port ${port} within ${waitMs} ms\n`);
  return { ok: false, logPath };
}

export async function launch({
  port = Number(process.env.ARGENT_PORT) || 7717,
  openImpl = openBrowser,
  probeImpl = probe,
  ...rest
} = {}) {
  const url = `http://127.0.0.1:${port}/`;
  if (await probeImpl(port)) { openImpl(url); return 'opened'; }
  const r = await startWire({ port, probeImpl, ...rest });
  if (r.ok) { openImpl(url); return 'started'; }
  openImpl(r.logPath);
  return 'failed';
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  launch().then((r) => process.exit(r === 'failed' ? 1 : 0));
}
