// The logic of the desktop shell, with no Electron imports so it can be unit tested.
// desktop/main.mjs is the thin layer that wires this to windows, the tray and notifications.
import { execFileSync } from 'node:child_process';
import { isPermissionNote } from '../wire/console-core.mjs';
import { LAUNCH } from '../wire/accounts.mjs';

/** True only for the Wire's own room: http://127.0.0.1:<port>/... Nothing else is ever loaded in the window. */
export function isLocalRoom(url, port) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'http:' && u.hostname === '127.0.0.1' && Number(u.port) === Number(port) && !u.username && !u.password;
  } catch { return false; }
}

/** Links that leave the room go to the user's browser, and only https ones. Anything else is dropped. */
export function externalUrlOk(url) {
  try { return new URL(String(url)).protocol === 'https:'; } catch { return false; }
}

/** Absolute path of the system Node, or '' if there is none. Fixed argv, no user input. */
export function findNode(platform = process.platform, run = execFileSync) {
  try {
    const out = String(run(platform === 'win32' ? 'where' : 'which', ['node'], { encoding: 'utf8', windowsHide: true, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }));
    const wanted = platform === 'win32' ? /node\.exe$/i : /node$/;
    return out.split(/\r?\n/).map((l) => l.trim()).find((l) => wanted.test(l)) ?? '';
  } catch { return ''; }
}

/**
 * Incremental parser for the Wire's /stream. push(chunk) returns the events that completed.
 * Unnamed frames are hook events ({ event: 'Notification', ... }). Named frames (snapshot) are skipped on purpose:
 * a snapshot replays history, and replayed history must never raise a notification.
 */
export class SseParser {
  constructor() { this.buf = ''; }
  push(chunk) {
    this.buf += String(chunk);
    const out = [];
    let i;
    while ((i = this.buf.search(/\r?\n\r?\n/)) !== -1) {
      const frame = this.buf.slice(0, i);
      this.buf = this.buf.slice(i).replace(/^\r?\n\r?\n/, '');
      let name = '', data = '';
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith('event:')) name = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (name || !data) continue;
      try { out.push(JSON.parse(data)); } catch { /* a broken frame is not worth crashing for */ }
    }
    if (this.buf.length > 1_000_000) this.buf = '';   // never grow without bound
    return out;
  }
}

/**
 * Decides which Wire events raise a desktop notification: a session blocked on a permission prompt (Clearance).
 * The same prompt can arrive twice, so a session is only announced again after quietMs.
 */
export class ClearanceNotifier {
  constructor({ quietMs = 30_000, now = () => Date.now() } = {}) { this.quietMs = quietMs; this.now = now; this.seen = new Map(); }
  /** -> { title, body } or null */
  onEvent(ev) {
    if (!isPermissionNote(ev)) return null;
    const key = String(ev.session ?? 'unknown');
    const t = this.now();
    if (t - (this.seen.get(key) ?? -Infinity) < this.quietMs) return null;
    this.seen.set(key, t);
    if (this.seen.size > 200) for (const [k, v] of this.seen) if (t - v > this.quietMs) this.seen.delete(k);
    const tool = /permission to use (\S+)/i.exec(String(ev.note ?? ''))?.[1];
    return { title: 'Clearance needed', body: tool ? `A session is waiting for your OK to use ${tool}.` : 'A session is waiting for your OK.' };
  }
}

/** Reconnect delay for the notification stream: 2 s, doubling, capped at 30 s. */
export const backoffMs = (attempt) => Math.min(30_000, 2000 * 2 ** Math.max(0, attempt));

// ── Accounts (Claude Code / Codex login and logout) ─────────────────────
const TOOL_NAMES = Object.freeze({ claude: 'Claude Code', codex: 'Codex' });
const ACTION_WORDS = Object.freeze({ login: 'login', loginApi: 'login (API)', logout: 'logout' });

/** Is `name` on PATH? Fixed argv, no user input. */
export function hasCommand(name, platform = process.platform, run = execFileSync) {
  try { run(platform === 'win32' ? 'where' : 'which', [name], { windowsHide: true, timeout: 3000, stdio: 'ignore' }); return true; } catch { return false; }
}

/** Linux terminals, in the order they are tried. Each runs `sh -c <script>`. */
const LINUX_TERMINALS = Object.freeze([
  ['x-terminal-emulator', ['-e']], ['gnome-terminal', ['--']], ['konsole', ['-e']], ['xfce4-terminal', ['-x']], ['kitty', []], ['alacritty', ['-e']], ['xterm', ['-e']],
]);

/**
 * The command that opens a terminal window of the user's own and runs a login/logout in it. Used when the Ops Room's
 * own terminal is not available (no node-pty) or full. The command comes only from the Wire's LAUNCH table, never from
 * the page: the page can only name a tool and an action from that table.
 * -> { file, args, command, title } or { error: 'bad tool or action' | 'no terminal' }
 */
export function terminalCommand(tool, action, { platform = process.platform, has = (n) => hasCommand(n, platform) } = {}) {
  if (typeof tool !== 'string' || typeof action !== 'string' || !Object.hasOwn(LAUNCH, tool) || !Object.hasOwn(LAUNCH[tool], action)) return { error: 'bad tool or action' };
  const argv = [...LAUNCH[tool][action]];
  const command = argv.join(' ');
  const title = `Argent - ${TOOL_NAMES[tool]} ${ACTION_WORDS[action]}`;
  if (platform === 'win32') {
    // start opens a new console window; cmd /k keeps it open afterwards so the result can be read. The title is quoted by Node.
    return { file: 'cmd.exe', args: ['/d', '/c', 'start', title, 'cmd.exe', '/k', ...argv], command, title };
  }
  if (platform === 'darwin') {
    return { file: 'osascript', args: ['-e', `tell application "Terminal" to do script "${command}"`, '-e', 'tell application "Terminal" to activate'], command, title };
  }
  const script = `${command}; echo; printf 'Done. Press Enter to close this window. '; read _`;
  for (const [term, pre] of LINUX_TERMINALS) if (has(term)) return { file: term, args: [...pre, 'sh', '-c', script], command, title };
  return { error: 'no terminal' };
}

/** Desktop notification for an account event the Ops Room reports. kind: login-done | logout-done | logged-out. */
export function accountNotice(kind, tool) {
  const name = Object.hasOwn(TOOL_NAMES, tool) ? TOOL_NAMES[tool] : null;
  if (!name) return null;
  switch (kind) {
    case 'login-done': return { title: `${name}: logged in`, body: 'The login finished. Sessions you start now use it.' };
    case 'logout-done': return { title: `${name}: logged out`, body: 'The logout finished on this computer.' };
    case 'logged-out': return { title: `${name} is logged out`, body: 'New agent sessions cannot start until you log in again. Click to open Accounts.' };
    default: return null;
  }
}

/** Allows one event per key per `ms`: keeps a flapping status from filling the desktop with notifications. */
export function createGate(ms, now = () => Date.now()) {
  const last = new Map();
  return { allow(key) { const t = now(); if (t - (last.get(key) ?? -Infinity) < ms) return false; last.set(key, t); return true; } };
}
