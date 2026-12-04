// The Node helper of the Tauri shell (ARG-085, R1). The Rust side (src-tauri/src/main.rs) is a thin window, tray and
// dialog layer; every decision about the Wire, the payload copy and setup stays in the Electron app's tested modules,
// which this file calls unchanged (desktop/shell-core.mjs, payload.mjs, setup.mjs, wire-control.mjs, bin/launch.mjs).
// Nothing here imports Electron or Tauri.
//
// Run: node helper.mjs <command> --port <n> --root <appRoot> [options] [args]
// Each command prints its result as "key<TAB>value" lines (see encode) and exits; `watch` keeps running and prints one
// block per Clearance notification, blocks separated by an empty line, until its stdin closes (the app quit).
// The Wire it starts is detached (bin/launch.mjs startWire), so it outlives this helper and the app (design rule 11).
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { probe, startWire } from '../bin/launch.mjs';
import { SseParser, ClearanceNotifier, backoffMs, terminalCommand, accountNotice } from '../desktop/shell-core.mjs';
import { syncPayload, describeRefusal } from '../desktop/payload.mjs';
import { hooksInstalled, runInstaller } from '../desktop/setup.mjs';
import { stopWire, describeStop, freshStart, restartNow, recoverFromPage, keptNotice } from '../desktop/wire-control.mjs';

/** One value per line: backslash, CR, LF and TAB are escaped so a value never breaks the line format. */
export const escapeValue = (v) => String(v).replace(/\\/g, '\\\\').replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t');

/** { a: 1, b: 'x' } -> "a\t1\nb\tx\n". null and undefined are left out. */
export function encode(obj) {
  let out = '';
  for (const [k, v] of Object.entries(obj ?? {})) if (v !== undefined && v !== null) out += `${k}\t${escapeValue(v)}\n`;
  return out;
}

/** The inverse of encode (the Rust side has its own copy; the tests keep the two formats in step). */
export function decode(text) {
  const out = {};
  for (const line of String(text).split('\n')) {
    const i = line.indexOf('\t');
    if (i <= 0) continue;
    out[line.slice(0, i)] = line.slice(i + 1).replace(/\\(.)/g, (_m, c) => ({ n: '\n', r: '\r', t: '\t' }[c] ?? c));
  }
  return out;
}

const VALUE_FLAGS = new Set(['port', 'root', 'wire-node', 'home', 'src', 'runtime-src', 'seed', 'version']);
const BOOL_FLAGS = new Set(['dry', 'changed']);

/** argv after the script -> { command, port, root, wireNode, ..., args } or { error }. Port and root are required. */
export function parseArgs(argv) {
  const o = { args: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    if (a.startsWith('--')) {
      const name = a.slice(2);
      if (BOOL_FLAGS.has(name)) { o[name] = true; continue; }
      if (!VALUE_FLAGS.has(name) || i + 1 >= argv.length) return { error: `bad option ${a}` };
      o[name] = String(argv[++i]);
    } else if (!o.command) o.command = a;
    else o.args.push(a);
  }
  if (!o.command) return { error: 'no command' };
  const port = Number(o.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^\d+$/.test(o.port ?? '')) return { error: 'bad port' };
  if (!o.root) return { error: 'no root' };
  return { command: o.command, port, root: o.root, wireNode: o['wire-node'], home: o.home, src: o.src, runtimeSrc: o['runtime-src'],
    seed: o.seed, version: o.version, dry: !!o.dry, changed: !!o.changed, args: o.args };
}

/** Plain words for a failed restart, as the Electron tray says them (desktop/main.mjs restartWire). */
export const restartDetail = (error) => (error === 'node-missing' || error === 'start-failed'
  ? 'The Wire did not start. Its log is in the logs folder of Argent.' : String(error ?? ''));

/**
 * Run one command. deps are injectable for tests. Resolves a plain object (encode() prints it).
 */
export async function run(o, deps = {}) {
  const { probeImpl = probe, startImpl = startWire, stopImpl = stopWire, spawnImpl = spawn, exists = existsSync,
    sync = syncPayload, hooks = hooksInstalled, installer = runInstaller } = deps;
  const wireNode = o.wireNode || process.execPath;
  const up = () => probeImpl(o.port);
  let logPath;
  /** startWireQuiet in desktop/main.mjs: start the Wire only if it is down. */
  const start = async () => {
    if (await up()) return { ok: true };
    if (!exists(wireNode)) return { ok: false, error: 'node-missing' };
    const r = await startImpl({ port: o.port, nodePath: wireNode, appRoot: o.root });
    if (!r.ok) logPath = r.logPath;
    return r.ok ? { ok: true } : { ok: false, error: 'start-failed' };
  };
  const stop = () => stopImpl({ appRoot: o.root, port: o.port, probeImpl });
  const canStart = () => exists(wireNode);

  switch (o.command) {
    case 'probe': return { up: await up() };
    case 'fresh': {                       // a fresh launch: restart a running Wire, start a stopped one (ARG-086)
      const r = await freshStart({ probe: up, stop, start, canStart });
      const notice = r.kept ? keptNotice({ reason: r.reason, changed: o.changed }) : null;   // ARG-087
      return { ok: r.ok, kept: !!r.kept, reason: r.reason, error: r.error, logPath, message: notice?.message, detail: notice?.detail };
    }
    case 'restart': {                     // the tray's Restart the Wire: the only request that stops a running Wire
      const r = await restartNow({ probe: up, stop, start, canStart });
      return { ok: r.ok, error: r.error, detail: r.ok ? undefined : restartDetail(r.error) };
    }
    case 'recover': {                     // the Ops Room's button: never stops a running Wire
      const r = await recoverFromPage({ probe: up, start });
      return { ok: r.ok, error: r.error };
    }
    case 'start': {                       // a failed page load: start the Wire if it is down
      const r = await start();
      return { ok: r.ok, error: r.error, logPath };
    }
    case 'stop': {
      const r = await stop();
      return { stopped: r.stopped, message: r.stopped ? 'The Wire stopped.' : 'Could not stop the Wire.',
        detail: r.stopped ? 'Agents keep working. The Ops Room stays blank until the Wire runs again (Restart the Wire).' : describeStop(r.reason) };
    }
    case 'sync': {                        // packaged only: keep ~/argent-safehouse in step with the app
      if (!o.home || !o.src || !o.version) return { ok: false, message: 'sync needs --home, --src and --version' };
      const r = sync({ src: o.src, home: o.home, version: o.version, runtimeSrc: o.runtimeSrc, seedDir: o.seed });
      if (!r.ok) return { ok: false, message: describeRefusal(r, o.home) };
      return { ok: true, changed: !!r.changed, warnings: r.warnings.length, hooks: hooks() };
    }
    case 'setup': {                       // packaged only: run bin/install.mjs from the synced copy on the shipped Node
      if (!o.home) return { ok: false, output: 'setup needs --home' };
      const r = installer({ home: o.home, nodePath: wireNode, dry: o.dry });
      return { ok: r.ok, output: String(r.output ?? '').slice(-3000) };
    }
    case 'terminal': {                    // a login/logout in a terminal window of the user's own (fixed argv, LAUNCH table)
      const c = terminalCommand(o.args[0], o.args[1]);
      if (c.error) return { ok: false, error: c.error };
      try {
        const child = spawnImpl(c.file, c.args, { detached: true, stdio: 'ignore', windowsHide: false });
        child.on?.('error', () => {});
        child.unref?.();
        return { ok: true, command: c.command };
      } catch { return { ok: false, error: 'spawn failed' }; }
    }
    case 'notice': {                      // the text of an account notification (written by the app, never the page)
      const n = accountNotice(o.args[0], o.args[1]);
      return n ? { title: n.title, body: n.body } : { none: true };
    }
    default: return { ok: false, error: `unknown command ${o.command}` };
  }
}

/**
 * The Clearance watcher (desktop/main.mjs watchClearance): read the boss token from the room page, open /stream with the
 * Wire's Origin, and call onNote({ title, body }) for each Clearance prompt. Reconnects with backoff. Returns stop().
 */
export function watchClearance({ port, onNote, req = request, notifier = new ClearanceNotifier(), backoff = backoffMs, schedule = setTimeout }) {
  let stopped = false, timer = null, streamReq = null;
  const connect = (attempt) => {
    if (stopped) return;
    const parser = new SseParser();
    let gotData = false, retried = false;
    const retry = () => {
      if (stopped || retried) return;
      retried = true;
      clearTimeout(timer);
      timer = schedule(() => connect(gotData ? 0 : attempt + 1), backoff(gotData ? 0 : attempt));
    };
    const tokenReq = req({ host: '127.0.0.1', port, path: '/', timeout: 3000 }, (page) => {
      let html = '';
      page.setEncoding('utf8');
      page.on('data', (c) => { if (html.length < 200_000) html += c; });
      page.on('end', () => openStream(/<meta name="argent-boss" content="([^"]*)"/.exec(html)?.[1] ?? ''));
      page.on('error', retry);
    });
    tokenReq.on('error', retry);
    tokenReq.on('timeout', () => tokenReq.destroy());
    tokenReq.end();
    function openStream(boss) {
      if (!boss || stopped) { retry(); return; }
      streamReq = req({ host: '127.0.0.1', port, path: '/stream', headers: { Accept: 'text/event-stream', Origin: `http://127.0.0.1:${port}`, 'X-Argent-Boss': boss } }, (res) => {
        if (res.statusCode !== 200) { res.resume(); retry(); return; }
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          gotData = true;
          for (const ev of parser.push(chunk)) { const n = notifier.onEvent(ev); if (n) onNote(n); }
        });
        res.on('end', retry);
        res.on('error', retry);
      });
      streamReq.on('error', retry);
      streamReq.end();
    }
  };
  connect(0);
  return () => { stopped = true; clearTimeout(timer); streamReq?.destroy(); };
}

async function main(argv) {
  const o = parseArgs(argv);
  if (o.error) { process.stdout.write(encode({ ok: false, error: o.error })); return 2; }
  if (o.command === 'watch') {
    const stop = watchClearance({ port: o.port, onNote: (n) => {
      try { process.stdout.write(`${encode({ title: n.title, body: n.body })}\n`); } catch { process.exit(0); }
    } });
    // The app holds our stdin; when it quits (or crashes) the pipe closes and this helper ends with it.
    process.stdin.on('end', () => { stop(); process.exit(0); });
    process.stdin.on('error', () => { stop(); process.exit(0); });
    process.stdout.on('error', () => { stop(); process.exit(0); });
    process.stdin.resume();
    return null;
  }
  try { process.stdout.write(encode(await run(o))); return 0; }
  catch (err) { process.stdout.write(encode({ ok: false, error: String(err?.message ?? err) })); return 1; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { if (code !== null) process.exitCode = code; });
}
