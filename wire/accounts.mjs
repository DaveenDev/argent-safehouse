// Accounts panel backend: login status, rate limits and local token sums for Claude Code and Codex.
// Privacy: status comes only from the CLIs' own status commands (allow-listed fields). Transcripts are read for
// usage numbers only. This file never opens ~/.codex/auth.json, ~/.claude/.credentials.json, .env or anything
// credential-like, and never returns or keeps message text.
import { execFile } from 'node:child_process';
import { createReadStream, readFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const STATUS_TTL = 8_000, CMD_TIMEOUT = 5_000;
const DAY = 86_400_000, H5 = 5 * 3_600_000;
const FORCE_GAP = 1_000;              // forced refreshes within 1 s of each other share one fresh run
const MAX_LINE = 1_000_000;           // longer transcript lines are skipped unread

/** The only commands the Wire ever launches. Nothing from a request reaches an argv.
 *  login = subscription, loginApi = API credits (the user pastes the code or key into the terminal themselves). */
const fixed = (a) => Object.freeze([...a]);
export const LAUNCH = Object.freeze({
  claude: Object.freeze({
    login: fixed(['claude', 'auth', 'login', '--claudeai']),
    loginApi: fixed(['claude', 'auth', 'login', '--console']),
    logout: fixed(['claude', 'auth', 'logout']),
  }),
  codex: Object.freeze({
    login: fixed(['codex', 'login']),
    loginApi: fixed(['codex', 'login', '--with-api-key']),
    logout: fixed(['codex', 'logout']),
  }),
});
export const commandText = (tool, action) => LAUNCH[tool][action].join(' ');
export const COMMANDS = Object.fromEntries(Object.keys(LAUNCH).map((t) => [t, {
  login: commandText(t, 'login'), loginApi: commandText(t, 'loginApi'), logout: commandText(t, 'logout'),
}]));
const NAMES = { claude: 'Claude', codex: 'Codex' };
const taskTitle = (tool, action) => `${NAMES[tool]} ${action === 'logout' ? 'logout' : 'login'}${action === 'loginApi' ? ' (API)' : ''}`;

const str = (v, n = 60) => (typeof v === 'string' ? v.replace(/[\u0000-\u001F\u007F-\u009F]/g, '').slice(0, n) : undefined);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** A hint, not the address: at most 5 characters of the name and never more than half of it (rounded down), the last
 *  one included from 8 characters on. alexjohnson@example.com -> alex•••n@example.com, alice@ -> al•••@, a@ -> •••@.
 *  Counted in code points; a domain over 60 code points is cut with "…". */
export function maskEmail(e) {
  const m = /^([^@\s]+)@([^@\s]+)$/.exec(String(e ?? '').trim());
  if (!m) return undefined;
  const name = [...m[1]], dom = [...m[2]];                   // code points: never split a surrogate pair
  const show = Math.min(5, Math.floor(name.length / 2));
  const tail = name.length >= 8 ? name[name.length - 1] : '';
  const head = name.slice(0, show - (tail ? 1 : 0)).join('');
  const domain = dom.length > 60 ? `${dom.slice(0, 59).join('')}…` : m[2];
  return `${head}•••${tail}@${domain}`;
}

/** Keep only the allow-listed fields of `claude auth status --json`. */
export function claudeAllowList(j) {
  if (!j || typeof j !== 'object') return {};
  const out = {};
  if (typeof j.loggedIn === 'boolean') out.loggedIn = j.loggedIn;
  for (const k of ['authMethod', 'apiProvider', 'subscriptionType', 'planTier']) { const v = str(j[k]); if (v) out[k] = v; }
  if (typeof j.loginExpiresAt === 'string' || typeof j.loginExpiresAt === 'number') out.loginExpiresAt = typeof j.loginExpiresAt === 'number' ? j.loginExpiresAt : str(j.loginExpiresAt);
  const em = maskEmail(j.email); if (em) out.email = em;
  return out;
}

/** Only a yes/no and a method word picked from a fixed list; the raw output is never echoed. */
export function codexMethod(text) {
  const t = String(text ?? '').toLowerCase();
  if (t.includes('chatgpt')) return 'ChatGPT';
  if (t.includes('api key') || t.includes('api-key') || t.includes('apikey')) return 'API key';
  return undefined;
}

/** Real command runner: finds the CLI first (`where`/`which`), then runs it with a fixed argv and a 5 s timeout. */
function realRun(cmd, args) {
  const win = process.platform === 'win32';
  const exec = (file, a, opts) => new Promise((resolve) => {
    execFile(file, a, { timeout: CMD_TIMEOUT, windowsHide: true, maxBuffer: 1_000_000, ...opts }, (err, stdout) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout ?? ''), err });
    });
  });
  return exec(win ? 'where' : 'which', [cmd]).then((w) => {
    if (w.code !== 0) return { found: false };
    return exec(cmd, args, { shell: win }).then((r) => ({ found: true, code: r.code, stdout: r.stdout }));   // argv is fixed in code; shell only resolves claude.cmd
  });
}

/** Test stand-in (ARGENT_ACCOUNTS_STUB=<dir>): canned command output from commands.json. */
export function stubRunners(dir) {
  const canned = () => { try { return JSON.parse(readFileSync(join(dir, 'commands.json'), 'utf8')); } catch { return {}; } };
  return {
    run: async (cmd) => canned()[cmd] ?? { found: false },
    platform: 'win32',
  };
}

/** Split a file into lines without ever holding a line over MAX_LINE: those are dropped unread. */
async function eachLine(file, onLine) {
  let buf = '', skipping = false;
  for await (const chunk of createReadStream(file, { encoding: 'utf8' })) {
    let s = chunk;
    for (;;) {
      const i = s.indexOf('\n');
      if (i < 0) {
        if (!skipping) { buf += s; if (buf.length > MAX_LINE) { buf = ''; skipping = true; } }
        break;
      }
      if (!skipping) { buf += s.slice(0, i); if (buf.length <= MAX_LINE) onLine(buf); }
      buf = ''; skipping = false; s = s.slice(i + 1);
    }
  }
  if (!skipping && buf) onLine(buf);
}

const localMidnight = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

export function createAccounts({ home = homedir(), run = realRun, platform = process.platform, now = Date.now } = {}) {
  const status = new Map();            // tool -> { at, value }
  const fileCache = new Map();         // path -> { mtime, size, entries }
  const inflight = new Map();          // key -> promise of a run in progress
  const queued = new Map();            // tool -> the one forced run waiting behind the one in flight
  const lastForced = new Map();       // tool -> { at, p }: the newest forced run (abuse guard, shared for FORCE_GAP)
  let claudeLimits = null;
  let codexCache = null;               // { key, value }

  /** Status with a short cache. A forced call never serves the cache and never reuses a run that began before it:
   *  with one in flight it starts a fresh run right after it. Forced calls within FORCE_GAP share that fresh run. */
  function cached(tool, force, fn) {
    const hit = status.get(tool);
    const start = (after) => {
      const go = () => (after && queued.get(tool) === p && queued.delete(tool), fn()).then((value) => { status.set(tool, { at: now(), value }); return value; });
      const p = (after ? after.catch(() => {}).then(go) : go()).finally(() => { if (inflight.get(tool) === p) inflight.delete(tool); });
      inflight.set(tool, p);
      return p;
    };
    if (!force) {
      if (hit && now() - hit.at < STATUS_TTL) return Promise.resolve(hit.value);
      return inflight.get(tool) ?? start();                    // two requests at once share one run
    }
    const last = lastForced.get(tool);
    if (last && now() - last.at < FORCE_GAP) return last.p;
    if (queued.has(tool)) return queued.get(tool);             // at most one run waits behind the running one
    const running = inflight.get(tool);
    const p = start(running);
    if (running) queued.set(tool, p);
    lastForced.set(tool, { at: now(), p });
    return p;
  }

  const claudeStatus = (force = false) => cached('claude', force, async () => {
    let r;
    try { r = await run('claude', ['auth', 'status', '--json']); } catch { r = { found: false }; }
    if (!r?.found) return { installed: false };
    let j; try { j = JSON.parse(r.stdout); } catch { return { installed: true, error: 'status unreadable' }; }
    return { installed: true, ...claudeAllowList(j) };
  });

  const codexStatus = (force = false) => cached('codex', force, async () => {
    let r;
    try { r = await run('codex', ['login', 'status']); } catch { r = { found: false }; }
    if (!r?.found) return { installed: false };
    const out = { installed: true, loggedIn: r.code === 0 };
    const m = out.loggedIn ? codexMethod(r.stdout) : undefined;
    if (m) out.method = m;
    return out;
  });

  /** Sum Claude Code usage from ~/.claude/projects/*\/*.jsonl modified in the last 7 days. */
  const claudeTokens = () => {
    if (!inflight.has('tokens')) inflight.set('tokens', scanTokens().finally(() => inflight.delete('tokens')));
    return inflight.get('tokens');
  };
  async function scanTokens() {
    const t = now(), since = t - 7 * DAY;
    const base = join(home, '.claude', 'projects');
    const files = [];
    let dirs = [];
    try { dirs = await readdir(base, { withFileTypes: true }); } catch { /* none */ }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      let names = [];
      try { names = await readdir(join(base, d.name)); } catch { continue; }
      for (const n of names) if (n.endsWith('.jsonl')) files.push(join(base, d.name, n));
    }
    const live = new Set(), byId = new Map(), unkeyed = [];
    const wins = { h5: new Map(), today: new Map(), d7: new Map() };
    const bounds = { h5: t - H5, today: localMidnight(t), d7: since };
    for (const f of files) {
      let st; try { st = await stat(f); } catch { continue; }
      if (st.mtimeMs < since) continue;
      live.add(f);
      let c = fileCache.get(f);
      if (!c || c.mtime !== st.mtimeMs || c.size !== st.size) {
        const entries = [];
        try {
          await eachLine(f, (line) => {
            if (!line.includes('"type":"assistant"') && !line.includes('"type": "assistant"')) return;
            let o; try { o = JSON.parse(line); } catch { return; }
            if (o?.type !== 'assistant') return;
            const u = o.message?.usage, ts = Date.parse(o.timestamp);
            if (!u || !Number.isFinite(ts)) return;
            // One API message is written as several lines (one per content block), each repeating the
            // same message.id and usage; resumed or forked sessions copy lines too. Keep the id to count each once.
            const id = str(o.message?.id) ?? str(o.requestId) ?? null;
            entries.push([ts, str(o.message?.model) ?? 'unknown', num(u.input_tokens) ?? 0, num(u.output_tokens) ?? 0,
              num(u.cache_read_input_tokens) ?? 0, num(u.cache_creation_input_tokens) ?? 0, id]);
          });
        } catch { /* unreadable file: skip */ }
        c = { mtime: st.mtimeMs, size: st.size, entries };
        fileCache.set(f, c);
      }
      for (const e of c.entries) {
        if (e[6]) byId.set(e[6], e); else unkeyed.push(e); // same id again: the later line wins
      }
    }
    for (const [ts, model, i, o, cr, cc] of [...byId.values(), ...unkeyed]) {
      for (const w of Object.keys(wins)) {
        if (ts < bounds[w] || ts > t + 3_600_000) continue;
        const m = wins[w].get(model) ?? { model, input: 0, output: 0, cacheRead: 0, cacheCreate: 0 };
        m.input += i; m.output += o; m.cacheRead += cr; m.cacheCreate += cc;
        wins[w].set(model, m);
      }
    }
    for (const k of fileCache.keys()) if (!live.has(k)) fileCache.delete(k);
    return Object.fromEntries(Object.entries(wins).map(([k, m]) => [k, [...m.values()].sort((a, b) => (b.input + b.output) - (a.input + a.output))]));
  }

  /** A rate_limits object with a numeric used_percent in primary or secondary (null ones are skipped). */
  const usable = (r) => !!r && typeof r === 'object' && (num(r.primary?.used_percent) !== undefined || num(r.secondary?.used_percent) !== undefined);

  async function* rollouts(dir) {
    let ents = [];
    try { ents = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = join(dir, e.name);
      if (e.isDirectory()) yield* rollouts(p);
      else if (/^rollout-.*\.jsonl$/.test(e.name)) yield p;
    }
  }

  /** The last token_count's rate limits from the newest Codex rollout log. */
  const codexLimits = () => {
    if (!inflight.has('codex-limits')) inflight.set('codex-limits', scanCodex().finally(() => inflight.delete('codex-limits')));
    return inflight.get('codex-limits');
  };
  async function scanCodex() {
    const found = [];
    for (const d of ['sessions', 'archived_sessions']) {
      for await (const p of rollouts(join(home, '.codex', d))) {
        try { const st = await stat(p); found.push({ p, mtime: st.mtimeMs, size: st.size }); } catch { /* gone */ }
      }
    }
    found.sort((a, b) => b.mtime - a.mtime);
    for (const f of found.slice(0, 5)) {
      const key = `${f.p}|${f.mtime}|${f.size}`;
      if (codexCache?.key === key) return codexCache.value;
      let last = null;
      try {
        await eachLine(f.p, (line) => {
          if (!line.includes('"token_count"')) return;
          let o; try { o = JSON.parse(line); } catch { return; }
          if (o?.type === 'event_msg' && o.payload?.type === 'token_count' && usable(o.payload.rate_limits)) last = o.payload.rate_limits;
        });
      } catch { continue; }
      if (!last) continue;
      const win = (w) => (w && typeof w === 'object'
        ? { used_percent: num(w.used_percent), window_minutes: num(w.window_minutes), resets_at: num(w.resets_at) } : undefined);
      const value = { primary: win(last.primary), secondary: win(last.secondary), plan_type: str(last.plan_type, 30), seenAt: Math.round(f.mtime) };
      codexCache = { key, value };
      return value;
    }
    return null;
  }

  /** From the status line hook: numbers only. Returns false when nothing usable arrived. */
  function setClaudeLimits(body) {
    const pick = (w) => {
      const used = num(w?.used_percentage);
      if (used === undefined) return undefined;
      const o = { used_percentage: used };
      const r = num(w?.resets_at); if (r !== undefined) o.resets_at = r;
      return o;
    };
    const five_hour = pick(body?.five_hour), seven_day = pick(body?.seven_day);
    if (!five_hour && !seven_day) return false;
    claudeLimits = { five_hour, seven_day, seenAt: now() };
    return true;
  }

  async function snapshot(force = false) {
    const [cs, xs, tokens, codex] = await Promise.all([claudeStatus(force), codexStatus(force), claudeTokens().catch(() => ({ h5: [], today: [], d7: [] })), codexLimits().catch(() => null)]);
    return {
      now: now(),
      platform,
      commands: COMMANDS,
      claude: { ...cs, limits: claudeLimits, tokens },
      codex: { ...xs, limits: codex },
    };
  }

  /** Run a fixed command in an Ops Room terminal tab (openTask, from console.mjs). It never opens an external window
   *  (Windows would hand that to Windows Terminal): without the in-app terminal the UI shows the command to copy.
   *  openTask({ title, command, argv }) -> a tab view { id, ... } or { error }. The command comes only from LAUNCH above. */
  function launch(tool, action, openTask) {
    if (typeof tool !== 'string' || typeof action !== 'string' || !Object.hasOwn(LAUNCH, tool) || !Object.hasOwn(LAUNCH[tool], action)) return { error: 'bad tool or action' };
    const argv = LAUNCH[tool][action];
    const command = argv.join(' ');
    if (typeof openTask !== 'function') return { error: 'no console', command };
    let r;
    try { r = openTask({ title: taskTitle(tool, action), command, argv: [...argv], reuse: true }); } catch { r = { error: 'console failed' }; }
    if (r && !r.error && typeof r.id === 'string') return r.reused ? { started: true, command, via: 'console', tab: r.id, reused: true } : { started: true, command, via: 'console', tab: r.id };
    return { error: r?.error === 'max shells' ? 'max shells' : 'console failed', command };
  }

  return { claudeStatus, codexStatus, claudeTokens, codexLimits, setClaudeLimits, snapshot, launch };
}
