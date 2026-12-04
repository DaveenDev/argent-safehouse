// Pure helpers for the Command Center consoles (no I/O, no dependencies).
import { randomBytes } from 'node:crypto';

const STRIP = new Set(['ARGENT_BOSS_TOKEN', 'ARGENT_TOKEN', 'ARGENT_CONSOLE', 'ARGENT_RELAY', 'CLAUDECODE']);
const stripKey = (k) => { const u = k.toUpperCase(); return STRIP.has(u) || u.startsWith('CLAUDE_CODE_'); };

/** Env for a spawned console: no boss or hook token, no parent Claude session vars; tagged with its id. */
export function sanitizeEnv(env, consoleId) {
  const out = {};
  for (const [k, v] of Object.entries(env ?? {})) if (!stripKey(k)) out[k] = v;
  out.ARGENT_CONSOLE_ID = consoleId;
  return out;
}

/** Bounded output buffer (sizes count UTF-16 chars, not bytes): drops oldest whole chunks; an oversize chunk keeps its tail. */
export class Scrollback {
  constructor(maxBytes = 262144) { this.max = maxBytes; this.chunks = []; this.size = 0; }
  push(chunk) {
    if (typeof chunk !== 'string' || !chunk) return;
    if (chunk.length > this.max) chunk = chunk.slice(-this.max);
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.size > this.max && this.chunks.length > 1) this.size -= this.chunks.shift().length;
  }
  text() { return this.chunks.join(''); }
}

/** One-time, short-lived tickets that map to a tab. */
export class Tickets {
  constructor(ttlMs = 30000, now = Date.now) { this.ttl = ttlMs; this.now = now; this.map = new Map(); }
  issue(tab) {
    const t = this.now();
    for (const [k, v] of this.map) if (v.exp <= t) this.map.delete(k);
    const id = randomBytes(16).toString('hex');
    this.map.set(id, { tab, exp: t + this.ttl });
    return id;
  }
  consume(ticket) {
    const v = this.map.get(ticket);
    if (!v) return null;
    this.map.delete(ticket);
    return v.exp > this.now() ? v.tab : null;
  }
}

/** Pick how to launch Claude from `where claude` output. */
export function resolveClaude(whereOutput, comspec = 'cmd.exe') {
  const lines = String(whereOutput ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const exe = lines.find((l) => /claude\.exe$/i.test(l));
  if (exe) return { file: exe, args: [] };
  const cmd = lines.find((l) => /claude\.cmd$/i.test(l));
  return cmd ? { file: comspec, args: ['/d', '/c', cmd] } : null;
}

/**
 * A plain, fix-it reason for a node-pty that did not load (the error from import('node-pty')).
 * appDir: the Argent folder, where the npm command must run. Shown in the console bar and printed at Wire start.
 */
export function ptyReason(err, { appDir = '', nodeVersion = '' } = {}) {
  const msg = String(err?.message ?? err ?? '');
  const at = appDir ? ` in ${String(appDir).replace(/[\\/]+$/, '')}` : '';
  if (err?.code === 'ERR_MODULE_NOT_FOUND' || err?.code === 'MODULE_NOT_FOUND' || /Cannot find (package|module) ['"]?node-pty['"]?/i.test(msg)) {
    return `node-pty is not installed. Run "npm install node-pty"${at}, then restart the Wire.`;
  }
  if (/NODE_MODULE_VERSION|compiled against a different Node|invalid ELF|not a valid Win32 application|\.node['"]?\b/i.test(msg)) {
    return `node-pty is installed but was built for another Node version${nodeVersion ? ` (this is ${nodeVersion})` : ''}. Run "npm rebuild node-pty"${at}, then restart the Wire.`;
  }
  return `node-pty did not load (${msg.split('\n')[0].slice(0, 160)}). Run "npm install node-pty"${at}, then restart the Wire.`;
}

/** True when a Wire event is a permission prompt notification. */
export function isPermissionNote(ev) {
  return ev?.perm === true || /needs your permission|permission to use/i.test(String(ev?.note ?? ''));
}

/** Tracks which sessions are blocked on a permission prompt (tool name remembered when known). */
export class AwaitTracker {
  constructor() { this.map = new Map(); }
  onEvent(ev) {
    if (!ev || typeof ev.session !== 'string') return;
    const s = ev.session;
    if (ev.event === 'Notification') {
      if (isPermissionNote(ev)) this.map.set(s, /permission to use (\S+)/i.exec(String(ev.note ?? ''))?.[1] ?? null);
      return;
    }
    if (!this.map.has(s)) return;
    if (['UserPromptSubmit', 'Stop', 'SessionEnd'].includes(ev.event)) this.map.delete(s);
    else if (ev.event === 'PostToolUse' || ev.event === 'PostToolUseFailure') {
      const tool = this.map.get(s);
      if (tool === null || tool === ev.tool) this.map.delete(s);
    }
  }
  waiting(session) { return this.map.has(session); }
}
