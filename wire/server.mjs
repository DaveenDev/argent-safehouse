// The Wire: zero-dependency event hub for Argent Safehouse (Node 20+).
// Receives hook events, redacts them, writes dead drops, streams them (SSE) and serves the Ops Room.
// It observes, and holds the boss inbox (POST /inbox); messages only reach a session by that
// session's own hooks (hooks/inbox.mjs). If it is down, agents keep working (relay.sh is fire-and-forget).
import http from 'node:http';
import { createReadStream, readFileSync, existsSync, writeFileSync, unlinkSync } from 'node:fs';
import { appendFile, mkdir, readdir, unlink, readFile } from 'node:fs/promises';
import { basename, extname, join, normalize, resolve as resolvePath, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { redact } from './redact.mjs';
import { createConsole, createWhereCache } from './console.mjs';
import { normalizeFolder } from './folder-dialog.mjs';
import { listRecentSessions } from './recents.mjs';
import { Tickets, AwaitTracker, ptyReason } from './console-core.mjs';
import { createAccounts, stubRunners } from './accounts.mjs';
import { createNews, loadSources } from './news.mjs';
import { createNewsTalk } from './news-talk.mjs';
import { createTodoStore, describeCorrupt, TEXT_MAX as TODO_TEXT_MAX } from './todo.mjs';
import { createWorkRegistry } from './work-registry.mjs';
import { createWorkRoutes } from './work-routes.mjs';
import { createBoardRoutes, projectsRoot } from './board-routes.mjs';

const APP  = fileURLToPath(new URL('../', import.meta.url));
const ROOT  = fileURLToPath(new URL('../ops-room/', import.meta.url));
const LOGS  = process.env.ARGENT_LOGS || fileURLToPath(new URL('../logs/', import.meta.url));   // ARGENT_LOGS: for tests
const PORT  = Number(process.env.ARGENT_PORT ?? 7717);
const TOKEN = process.env.ARGENT_TOKEN || readToken();
// Boss token: separate from the hook token, random per Wire start, injected into the page at serve time.
const BOSS  = process.env.ARGENT_BOSS_TOKEN || randomBytes(24).toString('hex');
const RAW   = process.env.ARGENT_RAW === '1';      // Phase 2: also log raw payloads to confirm field names
const DEBUG = process.env.ARGENT_DEBUG === '1';  // print swallowed errors

const RECENT_MAX = 1000;            // events replayed to a fresh Ops Room tab
const AWAY_MS    = 30 * 60_000;     // silence before a session counts as "away"
const GONE_MS    = 6 * 3600_000;    // silence before a session is dropped from the roster
const KEEP_DAYS  = 14;              // dead-drop retention

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.jsonl': 'application/x-ndjson', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const INBOX_MAX   = 20;           // queued messages per session (oldest dropped)
const INBOX_BODY  = 4096;         // bytes accepted by POST /inbox
const INBOX_RATE  = Number(process.env.ARGENT_INBOX_RATE || 10);   // POST /inbox per minute, all sessions (env: tests only)
const inbox   = new Map();   // session -> [{ id, to, text }]  (memory only, never written to disk)
let   inboxHits = [];        // timestamps of recent POST /inbox, for the rate limit
const ACCOUNTS_BODY = 2048;       // bytes accepted by POST /accounts/ratelimits and /accounts/launch
const LAUNCH_GAP    = 5000;       // one POST /accounts/launch per 5 s
let   lastLaunch = 0;
// ARGENT_ACCOUNTS_STUB / ARGENT_ACCOUNTS_HOME: tests only (canned CLI output, no real spawn; fixture home); ignored unless ARGENT_TEST=1
const TESTING = process.env.ARGENT_TEST === '1';
const accounts = createAccounts({
  ...(TESTING && process.env.ARGENT_ACCOUNTS_STUB ? stubRunners(process.env.ARGENT_ACCOUNTS_STUB) : {}),
  ...(TESTING && process.env.ARGENT_ACCOUNTS_HOME ? { home: process.env.ARGENT_ACCOUNTS_HOME } : {}),
});
// Lobby news (wire/news.mjs): outbound fetches only to the URLs in wire/news-sources.json. ARGENT_NEWS=0 turns it off.
// ARGENT_NEWS_SOURCES (another sources file), ARGENT_NEWS_TIMEOUT_MS, ARGENT_NEWS_MAX_BYTES: tests only; http feeds are accepted only under ARGENT_TEST=1.
const NEWS_ON  = process.env.ARGENT_NEWS !== '0';
const NEWS_GAP = 30_000;          // one POST /news/refresh per 30 s
let   lastNewsRefresh = 0;
const news = createNews({
  enabled: NEWS_ON,
  sources: loadSources(TESTING && process.env.ARGENT_NEWS_SOURCES ? process.env.ARGENT_NEWS_SOURCES : join(APP, 'wire', 'news-sources.json')),
  intervalMin: Number(process.env.ARGENT_NEWS_INTERVAL_MIN) || 20,
  allowHttp: TESTING,
  allowLocalFixtures: TESTING,   // http://127.0.0.1 fixtures only; the private-host guard stays on for everything else
  debug: DEBUG,
  ...(TESTING && Number(process.env.ARGENT_NEWS_TIMEOUT_MS) > 0 ? { timeoutMs: Number(process.env.ARGENT_NEWS_TIMEOUT_MS) } : {}),
  ...(TESTING && Number(process.env.ARGENT_NEWS_MAX_BYTES) > 0 ? { maxBytes: Number(process.env.ARGENT_NEWS_MAX_BYTES) } : {}),
});
// Handler to-do list (wire/todo.mjs): a JSON file at the app root, shared with bin/todo.mjs. ARGENT_TODO_FILE / ARGENT_TODO_RATE: tests.
const todo = createTodoStore({ file: process.env.ARGENT_TODO_FILE || join(APP, 'handler-todo.json') });
const TODO_BODY = 8192;           // bytes accepted by POST /todo*
const TODO_RATE = Number(process.env.ARGENT_TODO_RATE || 60);   // POST /todo* per minute
let   todoHits = [];
const clients = new Set();   // open SSE responses
const handbacks = new Map();  // agent -> its SubagentHandback report (beats the closing text at SubagentStop)
const roster  = new Map();   // session -> { session, project, startedAt, lastAt, last }
let   recent  = [];          // ring buffer of redacted events

function readToken() {
  const f = join(APP, '.argent-token');
  try { return existsSync(f) ? readFileSync(f, 'utf8').trim() : ''; } catch { return ''; }
}

// Local calendar date (dead drops are named by the day you lived, not UTC)
const day = (t = Date.now()) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function remember(ev) {
  recent.push(ev);
  if (recent.length > RECENT_MAX) recent = recent.slice(-RECENT_MAX);
  if (ev.event === 'SessionEnd') { roster.delete(ev.session); inbox.delete(ev.session); return; }
  const r = roster.get(ev.session) ?? { session: ev.session, startedAt: ev.at };
  r.project = ev.project ?? r.project;
  r.lastAt = ev.at;
  r.last = ev;
  roster.set(ev.session, r);
}

function prune(now = Date.now()) {
  for (const [id, r] of roster) if (now - r.lastAt > GONE_MS) roster.delete(id);
  const live = new Set(roster.keys());
  recent = recent.filter((e) => live.has(e.session));
  for (const s of inbox.keys()) if (!live.has(s)) inbox.delete(s);
}

function broadcast(ev) {
  const frame = `data: ${JSON.stringify(ev)}\n\n`;
  for (const res of clients) res.write(frame);
}

function rosterJson(now = Date.now()) {
  prune(now);
  return [...roster.values()].map((r) => ({ ...r, away: now - r.lastAt > AWAY_MS }));
}

/** Warm start: reload today's (and yesterday's) dead drop so a restarted Wire still knows who is in. */
async function warmStart() {
  const files = [day(Date.now() - 86_400_000), day()].map((d) => join(LOGS, `dead-drop-${d}.jsonl`));
  for (const f of files) {
    let text;
    try { text = await readFile(f, 'utf8'); } catch { continue; }
    for (const line of text.split('\n').slice(-RECENT_MAX)) {
      try { const ev = JSON.parse(line); if (ev?.event && ev?.session && ev.at) remember(ev); } catch { /* skip */ }
    }
  }
  prune();
}

async function rotate() {
  const cutoff = day(Date.now() - KEEP_DAYS * 86_400_000);
  try {
    for (const f of await readdir(LOGS)) {
      // Only these exact name patterns, directly inside LOGS: dead drops, raw logs, launcher logs, morning briefings.
      const m = /^(?:(?:dead-drop|raw)-(\d{4}-\d{2}-\d{2})\.jsonl|wire-(\d{4}-\d{2}-\d{2})\.log|briefing-(\d{4}-\d{2}-\d{2})\.md)$/.exec(f);
      const d = m && (m[1] ?? m[2] ?? m[3]);
      if (d && d < cutoff) await unlink(join(LOGS, f)).catch(() => {});
    }
  } catch { /* ignore */ }
}

// DNS-rebinding guard: only answer requests addressed to this machine.
function hostOk(req) {
  const h = String(req.headers.host ?? '').toLowerCase();
  return h === `127.0.0.1:${PORT}` || h === `localhost:${PORT}` || h === `[::1]:${PORT}`;
}

// CSRF guard for the boss inbox: the Origin must be the Wire's own page.
function originOk(req) {
  const o = String(req.headers.origin ?? '').toLowerCase();
  return o === `http://127.0.0.1:${PORT}` || o === `http://localhost:${PORT}` || o === `http://[::1]:${PORT}`;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}
const hookAuth = (req) => !!TOKEN && safeEqual(req.headers['x-argent-token'], TOKEN);

/** Read a JSON body of at most `max` bytes. Resolves to undefined when too large or not JSON. */
async function readJson(req, max) {
  let size = 0; const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > max) return { tooBig: true };
    chunks.push(c);
  }
  try { return { json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; } catch { return { bad: true }; }
}

const send = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(obj === undefined ? undefined : JSON.stringify(obj));
};

/** POST /inbox: the boss's message, queued for a live session. */
async function postInbox(req, res) {
  if (!originOk(req)) return send(res, 403, { error: 'origin' });
  if (!safeEqual(req.headers['x-argent-boss'], BOSS)) return send(res, 401, { error: 'boss token' });
  if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] ?? ''))) return send(res, 415, { error: 'json only' });
  const now = Date.now();
  inboxHits = inboxHits.filter((t) => now - t < 60_000);
  if (inboxHits.length >= INBOX_RATE) return send(res, 429, { error: 'slow down' });
  inboxHits.push(now);
  const body = await readJson(req, INBOX_BODY);
  if (body.tooBig) return send(res, 413, { error: 'too big' });
  const m = body.json;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return send(res, 400, { error: 'bad json' });
  const { session, to, text } = m;
  if (typeof text !== 'string' || !text.trim() || text.length > 2000) return send(res, 400, { error: 'text 1-2000 chars' });
  if (typeof to !== 'string' || !/^[\w-]{1,40}$/.test(to)) return send(res, 400, { error: 'bad to' });
  prune(now);
  if (typeof session !== 'string' || !roster.has(session)) return send(res, 404, { error: 'unknown session' });
  const id = randomBytes(6).toString('hex');
  const q = inbox.get(session) ?? [];
  q.push({ id, to, text });
  while (q.length > INBOX_MAX) q.shift();
  inbox.set(session, q);
  broadcast({ event: 'inbox_queued', session, id, to });
  return send(res, 200, { id });
}

/** Boss-only reads: boss token plus a same-origin proof. A same-origin GET fetch may carry no Origin header, so
 *  Sec-Fetch-Site: same-origin (set by the browser, not settable from page script) is accepted instead. */
const sameOrigin = (req) => originOk(req) || String(req.headers['sec-fetch-site'] ?? '').toLowerCase() === 'same-origin';

/** GET /accounts: login status, rate limits and local token sums. Never logged, never put on the dead drop. */
async function getAccounts(req, res) {
  if (!sameOrigin(req)) return send(res, 403, { error: 'origin' });
  if (!safeEqual(req.headers['x-argent-boss'], BOSS)) return send(res, 401, { error: 'boss token' });
  const force = new URL(req.url, 'http://x').searchParams.get('refresh') === '1';
  return send(res, 200, await accounts.snapshot(force));
}

/** POST /accounts/launch {tool, action}: runs a fixed login/logout command in an Ops Room terminal tab, never an external window
 *  (no console: 501 { error: 'no console' }, the page shows the command to copy).
 *  action is login (subscription), loginApi (API credits) or logout; it is checked against the LAUNCH table by accounts.launch. */
async function postLaunch(req, res) {
  if (!originOk(req)) return send(res, 403, { error: 'origin' });
  if (!safeEqual(req.headers['x-argent-boss'], BOSS)) return send(res, 401, { error: 'boss token' });
  if (process.env.ARGENT_ACCOUNTS_LAUNCH === '0') return send(res, 403, { error: 'launch disabled' });
  if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] ?? ''))) return send(res, 415, { error: 'json only' });
  const body = await readJson(req, ACCOUNTS_BODY);
  if (body.tooBig) return send(res, 413, { error: 'too big' });
  const m = body.json;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return send(res, 400, { error: 'bad json' });
  const now = Date.now();
  if (now - lastLaunch < LAUNCH_GAP) return send(res, 429, { error: 'slow down' });
  // With the console up the command runs in an Ops Room terminal tab; the spec is built from the LAUNCH table, never from the body.
  const r = accounts.launch(m.tool, m.action, cons ? (spec) => cons.openTask(spec) : undefined);
  if (r.error === 'bad tool or action') return send(res, 400, r);
  lastLaunch = now;
  return send(res, r.error === 'max shells' ? 409 : r.error ? 501 : 200, r);
}

/** POST /news/refresh: poll the sources now (boss token + Origin, one per 30 s). Answers with the fresh snapshot. */
async function postNewsRefresh(req, res) {
  if (!originOk(req)) return send(res, 403, { error: 'origin' });
  if (!safeEqual(req.headers['x-argent-boss'], BOSS)) return send(res, 401, { error: 'boss token' });
  if (!NEWS_ON) return send(res, 200, news.snapshot());
  const now = Date.now();
  if (now - lastNewsRefresh < NEWS_GAP) return send(res, 429, { error: 'slow down' });
  lastNewsRefresh = now;
  await news.refresh();
  return send(res, 200, news.snapshot());
}

/**
 * The to-do list. GET /todo (boss token + same-origin proof) lists it. Every POST needs Origin, boss token, JSON, and is rate limited:
 *   POST /todo {text} adds (source is always "chat": a person typed it in the page)
 *   POST /todo/update {id, status, expect?, sent?} or POST /todo/<id> {status, expect?, sent?}: change the status (expect: only if it is
 *   still that status; sent: true stamps sentAt). The source of an item is never taken from a request body.
 *   POST /todo/remove {id}
 * The file is read on every call, so edits made outside (bin/todo.mjs, a text editor) show up on the page's next poll.
 */
async function todoRoute(req, res, url) {
  const sub = url.slice('/todo'.length).replace(/^\//, '');
  const isGet = req.method === 'GET';
  if (isGet) {
    if (sub) return send(res, 404, { error: 'not found' });
    if (!sameOrigin(req)) return send(res, 403, { error: 'origin' });
    if (!safeEqual(req.headers['x-argent-boss'], BOSS)) return send(res, 401, { error: 'boss token' });
    return send(res, 200, todo.list());
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'method' });
  if (!originOk(req)) return send(res, 403, { error: 'origin' });
  if (!safeEqual(req.headers['x-argent-boss'], BOSS)) return send(res, 401, { error: 'boss token' });
  if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] ?? ''))) return send(res, 415, { error: 'json only' });
  const now = Date.now();
  todoHits = todoHits.filter((t) => now - t < 60_000);
  if (todoHits.length >= TODO_RATE) return send(res, 429, { error: 'slow down' });
  todoHits.push(now);
  const body = await readJson(req, TODO_BODY);
  if (body.tooBig) return send(res, 413, { error: 'too big' });
  const m = body.json;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return send(res, 400, { error: 'bad json' });
  const idOk = (id) => typeof id === 'string' && /^[\w-]{1,40}$/.test(id);
  let r;
  if (sub === '') {
    if (typeof m.text !== 'string' || !m.text.trim()) return send(res, 400, { error: `text 1-${TODO_TEXT_MAX} chars` });
    r = todo.add(m.text, 'chat');
  } else if (sub === 'remove') {
    if (!idOk(m.id)) return send(res, 400, { error: 'bad id' });
    r = todo.remove(m.id);
  } else {
    const id = sub === 'update' ? m.id : sub;
    if (!idOk(id)) return send(res, 400, { error: 'bad id' });
    if (m.expect !== undefined && typeof m.expect !== 'string') return send(res, 400, { error: 'bad expect' });
    r = todo.setStatus(id, m.status, { expect: m.expect, sent: m.sent === true });   // sent: the text reached the Handler (stamps sentAt)
  }
  if (!r.error) return send(res, 200, { item: r.item });
  const code = { empty: 400, 'too long': 400, 'bad status': 400, 'not found': 404, conflict: 409, full: 409, corrupt: 409, busy: 409 }[r.error] ?? 500;
  const message = r.error === 'corrupt' ? describeCorrupt(r.reason, basename(todo.file)) : r.message;   // the file name only, never the path on disk
  return send(res, code, { error: r.error === 'too long' ? `text 1-${TODO_TEXT_MAX} chars` : r.error, ...(message ? { message } : {}), ...(r.item ? { item: r.item } : {}) });
}

// Work Registry routes (wire/work-routes.mjs): the same boss token / same-origin guards as /todo. ARGENT_WORK_HOME moves the store; ARGENT_WORK_RATE: tests.
const workRoutes = createWorkRoutes({
  reg: createWorkRegistry(), checks: { originOk, sameOrigin, bossOk: (req) => safeEqual(req.headers['x-argent-boss'], BOSS), hookOk: hookAuth },
  readJson, send, rate: Number(process.env.ARGENT_WORK_RATE || 60),
  liveFolders: () => handlerTabs().filter((t) => t.status === 'running').map((t) => t.project),   // running Handler folders, matched to registered projects
});

// Mission Board routes (wire/board-routes.mjs): boss token only, the same guards as /todo. ARGENT_PROJECTS_DIR: tests only; ARGENT_BOARD_RATE: tests.
const boardRoutes = createBoardRoutes({
  root: projectsRoot(process.env, APP), appDir: APP, checks: { originOk, sameOrigin, bossOk: (req) => safeEqual(req.headers['x-argent-boss'], BOSS) },
  readJson, send, rate: Number(TESTING && process.env.ARGENT_BOARD_RATE) || 60,   // a non-number gives the default, never no limit
});

/** POST /accounts/ratelimits: from hooks/statusline.mjs (hook token). Numbers only, kept in memory. */
async function postRateLimits(req, res) {
  if (!hookAuth(req)) return send(res, 401, { error: 'hook token' });
  const body = await readJson(req, ACCOUNTS_BODY);
  if (body.tooBig) return send(res, 413, { error: 'too big' });
  const m = body.json;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return send(res, 400, { error: 'bad json' });
  return accounts.setClaudeLimits(m) ? send(res, 204) : send(res, 400, { error: 'no numbers' });
}

/** POST /inbox/delivered: the hook confirms a hand-over (hook token). */
async function postDelivered(req, res) {
  if (!hookAuth(req)) return send(res, 401, { error: 'hook token' });
  const body = await readJson(req, INBOX_BODY);
  const m = body.json;
  if (!m || typeof m.session !== 'string' || !Array.isArray(m.ids)) return send(res, 400, { error: 'bad json' });
  for (const id of m.ids.slice(0, INBOX_MAX)) {
    if (typeof id === 'string' && /^\w{1,40}$/.test(id)) broadcast({ event: 'inbox_delivered', session: m.session, id, ...(m.via === 'Stop' || m.via === 'UserPromptSubmit' ? { via: m.via } : {}) });   // via: which hook handed it over (the room's reply gate)
  }
  return send(res, 204);
}

// ---- Command Center: Handler + shell consoles in pseudo-terminals (logic in console.mjs; this is routing + auth) ----
const CONSOLE_ON = process.env.ARGENT_CONSOLE !== '0';          // kill switch: every /console route 404s
const TAB_RE     = /^[\w-]{1,40}$/;
const INPUT_MAX  = 64 * 1024;                                   // characters of keystrokes per POST /console/input
const tickets   = new Tickets(process.env.ARGENT_TEST === '1' && Number(process.env.ARGENT_TICKET_TTL_MS) > 0 ? Number(process.env.ARGENT_TICKET_TTL_MS) : 30000);   // the TTL override is for tests only
const awaiting  = new AwaitTracker();
const streams   = new Set();      // open console SSE: { res, tab }
let   cons = null;                // createConsole(...) once node-pty has loaded
let   consReason = CONSOLE_ON ? 'starting' : 'disabled (ARGENT_CONSOLE=0)';
const sessionTab = new Map();     // session id -> project Handler tab id (bound only by that tab's secret console id header, never by cwd)
// ARGENT_RECENTS_ROOT, ARGENT_CONNECT_RATE: tests only (ARGENT_TEST=1); no real ~/.claude read under test.
const CONNECT_RATE = Number((TESTING && process.env.ARGENT_CONNECT_RATE) || 10);   // POST /projects/connect per minute
let   connectHits = [];
const recentsRoot = TESTING && process.env.ARGENT_RECENTS_ROOT ? { root: process.env.ARGENT_RECENTS_ROOT } : {};
/** Recents for the page: at most 20, each folder re-checked (absolute, not UNC, an existing directory), only the three keys. */
function recentSessions() {
  const out = [];
  for (const r of listRecentSessions({ ...recentsRoot, limit: 20 })) {
    const folder = normalizeFolder(r.folder);
    if (folder) out.push({ sessionId: r.sessionId, folder, lastActive: r.lastActive });
  }
  return out;
}
/** Recent folders for the New session pop-up: at most 12 distinct folders, each re-checked, only { folder, lastActive }. */
function recentFolders() {
  const out = [];
  for (const r of listRecentSessions({ ...recentsRoot, limit: 12, distinctFolders: true })) {
    const folder = normalizeFolder(r.folder);
    if (folder) out.push({ folder, lastActive: r.lastActive });
  }
  return out;
}

const frame =(type, obj) => `event: ${type}\ndata: ${JSON.stringify(obj)}\n\n`;
function consoleEmit(tab, f) {
  const out = frame(f.type, f);
  for (const s of streams) if (tab === '*' || s.tab === tab) s.res.write(out);   // never to broadcast(), logs or dead drops
}
// where/which runs asynchronously and is cached (createWhereCache): a request never waits on a child process.
const whereCache = createWhereCache({
  run: (name) => new Promise((ok) => execFile(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8', windowsHide: true, timeout: 3000 }, (err, out) => ok(err ? '' : out))),
});
function whereOf(name) {
  if (TESTING && name === 'claude' && process.env.ARGENT_WHERE_CLAUDE) return process.env.ARGENT_WHERE_CLAUDE;   // tests only
  return whereCache.where(name);
}
async function initConsole() {
  if (!CONSOLE_ON) return;
  let mod;
  try {
    const m = TESTING ? process.env.ARGENT_PTY_MODULE : undefined;   // tests only: ignored unless ARGENT_TEST=1
    mod = await import(m ? pathToFileURL(resolvePath(m)).href : 'node-pty');
  } catch (err) {                                                    // optional dependency: say how to fix it, here and in the console bar
    consReason = ptyReason(err, { appDir: APP, nodeVersion: process.version }).slice(0, 300);
    console.warn(`Terminal tabs are off: ${consReason}`);
    return;
  }
  try {
    const ptySpawn = mod.spawn ?? mod.default?.spawn;
    if (typeof ptySpawn !== 'function') throw new Error('node-pty has no spawn()');
    await whereCache.warm(['claude', 'pwsh', 'codex']);              // the first request already finds the CLIs
    cons = createConsole({
      spawn: (file, args, o) => ptySpawn(file, args, { name: 'xterm-256color', ...o }),
      env: process.env, where: whereOf,
      stateFile: process.env.ARGENT_CONSOLE_STATE || join(APP, '.argent-console.json'),
      defaultCwd: process.env.ARGENT_HANDLER_CWD || APP,
      emit: consoleEmit,
    });
    consReason = undefined;
    const stop = () => { try { cons.killAll(); } catch { /* gone */ } };
    process.on('exit', stop);
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stop(); process.exit(0); });
  } catch (err) {
    consReason = String(err?.message ?? err).split('\n')[0].slice(0, 200);
  }
}

const handlerTabs = () => (cons ? cons.tabs().filter((t) => t.kind === 'handler') : []);
const sessionOfTab = (tab) => { for (const [s, t] of sessionTab) if (t === tab) return s; return undefined; };

/** A hook event from a project Handler's own console (that tab's secret id header, nothing else): bind its session to the tab. */
function bindHandler(req, ev) {
  const cid = req.headers['x-argent-console'];
  if (!cons || typeof cid !== 'string' || !cid || typeof ev?.session !== 'string' || !ev.session) return;
  const tab = handlerTabs().find((t) => { const hid = cons.consoleIdOf(t.id); return hid && safeEqual(cid, hid); })?.id;
  if (!tab) return;
  const changed = sessionTab.get(ev.session) !== tab;
  for (const [s, t] of [...sessionTab]) if (t === tab && s !== ev.session) unbindSession(s);   // a tab hosts one session at a time
  sessionTab.set(ev.session, tab);
  cons.noteSession(tab, ev.session);
  const r = roster.get(ev.session);
  if (r) r.console = true;
  if (changed) broadcast({ event: 'console_bound', session: ev.session, tab });
}
/** Forget one session's tab, its roster console flag, and a pending permission wait (announced as not waiting). */
function unbindSession(s) {
  const tab = sessionTab.get(s);
  sessionTab.delete(s);
  const old = roster.get(s);
  if (old) delete old.console;
  if (awaiting.waiting(s)) {
    awaiting.onEvent({ event: 'SessionEnd', session: s });
    broadcast({ event: 'console_waiting', session: s, tab, waiting: false });
  }
}
function unbindTab(tab) { for (const [s, t] of [...sessionTab]) if (t === tab) unbindSession(s); }
/** End the console SSE streams attached to a tab: none outlives its tab. */
function endStreams(tab) {
  for (const st of [...streams]) if (st.tab === tab) { streams.delete(st); try { st.res.end(); } catch { /* gone */ } }
}
function trackWaiting(ev) {
  const tab = sessionTab.get(ev.session);
  if (!tab) return;
  const before = awaiting.waiting(ev.session);
  awaiting.onEvent(ev);
  const after = awaiting.waiting(ev.session);
  if (before !== after) broadcast({ event: 'console_waiting', session: ev.session, tab, waiting: after });
}
/** One row per project Handler for the page. The session shows only while the process runs and its hook has bound it. */
function projectsView() {
  return handlerTabs().map((t) => {
    const session = t.status === 'running' ? sessionOfTab(t.id) : undefined;
    return { tab: t.id, project: t.project, ...(session ? { session } : {}), waiting: session ? awaiting.waiting(session) : false };
  });
}

const STREAM_TICKET = '@stream';   // ticket value for the main /stream; never a tab id, so a tab ticket cannot open it and the reverse
const CONSOLE_PATHS = ['/console/recents', '/console/recent-folders','/console/tabs','/console/stream', '/console/ticket', '/console/input', '/console/resize', '/console/action', '/console/shutdown'];
async function consoleRoute(req, res, url) {
  if (!CONSOLE_ON || !CONSOLE_PATHS.includes(url)) return res.writeHead(404).end();
  const isStream = url === '/console/stream';
  if (!isStream) {                                   // auth order: Host (done by the caller) -> Origin -> boss token
    // Browsers send no Origin on a same-origin GET, so a read may omit it, but then it must carry Sec-Fetch-Site: same-origin
    // (browser-set, as for /accounts); any Origin that IS sent must be ours.
    // Every POST still needs it. The boss token (custom header, so cross-origin needs a failing preflight) is checked next.
    const noOriginOk = req.method === 'GET' && req.headers.origin === undefined && sameOrigin(req);
    if (!noOriginOk && !originOk(req)) return send(res, 403, { error: 'origin' });
    if (!safeEqual(req.headers['x-argent-boss'], BOSS)) return send(res, 401, { error: 'boss token' });
  }
  if (req.method !== (url === '/console/tabs' || url === '/console/recents' || url === '/console/recent-folders' || isStream ? 'GET' : 'POST')) return send(res, 405, { error: 'method' });
  if (url === '/console/shutdown') {                 // kill switch from the page: works even when the console is disabled
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] ?? ''))) return send(res, 415, { error: 'json only' });
    res.on('finish', () => { try { cons?.killAll(); } finally { process.exit(0); } });
    return send(res, 204);
  }
  if (!cons) {
    if (url === '/console/tabs') return send(res, 200, { enabled: false, reason: consReason, tabs: [], projects: [] });
    return send(res, 503, { error: 'console disabled', reason: consReason });
  }

  if (isStream) {
    const tab = tickets.consume(new URL(req.url, 'http://x').searchParams.get('ticket') ?? '');   // one-time, 30 s: the ticket is the credential
    if (!tab) return send(res, 401, { error: 'ticket' });
    const snap = cons.attach(tab);
    if (!snap) return send(res, 404, { error: 'no such tab' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(frame('snapshot', snap));
    const s = { res, tab };
    streams.add(s);
    req.on('close', () => streams.delete(s));
    return;
  }
  if (url === '/console/tabs') {
    return send(res, 200, { enabled: true, tabs: cons.tabs(), projects: projectsView() });
  }
  if (url === '/console/recents') return send(res, 200, { recents: recentSessions() });   // read on every request, never cached
  if (url === '/console/recent-folders') return send(res, 200, { folders: recentFolders(), appRoot: APP.replace(/[\\/]+$/, '') });   // appRoot: for the pop-up's "not installed" command

  if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] ?? ''))) return send(res, 415, { error: 'json only' });
  const body = await readJson(req, 8 * INPUT_MAX);
  if (body.tooBig) return send(res, 413, { error: 'too big' });
  const m = body.json;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return send(res, 400, { error: 'bad json' });
  const tabOk = typeof m.tab === 'string' && TAB_RE.test(m.tab);

  if (url === '/console/ticket') {
    if (!tabOk) return send(res, 400, { error: 'bad tab' });
    if (!cons.tabs().some((t) => t.id === m.tab)) return send(res, 404, { error: 'no such tab' });
    return send(res, 200, { ticket: tickets.issue(m.tab) });
  }
  if (url === '/console/input') {
    if (!tabOk || typeof m.data !== 'string') return send(res, 400, { error: 'bad input' });
    if (m.data.length > INPUT_MAX) return send(res, 413, { error: 'too big' });
    if (!cons.input(m.tab, m.data)) return send(res, 409, { error: 'not running' });   // the tab has no live process: say so, do not drop it quietly
    return send(res, 204);
  }
  if (url === '/console/resize') {
    if (!tabOk || !Number.isInteger(m.cols) || !Number.isInteger(m.rows)) return send(res, 400, { error: 'bad size' });
    cons.resize(m.tab, m.cols, m.rows);
    return send(res, 204);
  }
  let r;                                             // /console/action
  switch (m.action) {
    case 'project_add':   r = typeof m.path === 'string' ? cons.addProject(m.path) : { error: 'bad path' }; break;   // addProject re-validates the folder
    case 'project_start': {
      if (!tabOk) { r = { error: 'bad tab' }; break; }
      const was = handlerTabs().find((t) => t.id === m.tab)?.status;
      r = cons.startProject(m.tab, m.resumeSession === undefined ? {} : { resumeSession: m.resumeSession });   // only a UUID reaches --resume (checked in console.mjs)
      if (!r.error && was !== 'running') unbindTab(m.tab);   // a fresh process: its hook binds the session again
      break;
    }
    case 'project_stop':
      r = tabOk ? cons.stopProject(m.tab) : { error: 'bad tab' };
      if (r?.ok) { unbindTab(m.tab); endStreams(m.tab); }   // the roster stops showing it as Console-hosted
      break;
    case 'project_remove':
      r = tabOk ? cons.removeProject(m.tab) : { error: 'bad tab' };
      if (r?.ok) { unbindTab(m.tab); endStreams(m.tab); }
      break;
    case 'shell':   r = cons.openShell(); break;
    case 'close':   r = tabOk ? cons.closeShell(m.tab) : { error: 'bad tab' };
      if (r?.ok) endStreams(m.tab);                  // no stream outlives its shell
      break;
    default: return send(res, 400, { error: 'unknown action' });
  }
  if (r?.error) return send(res, 400, { error: r.error });
  return send(res, 200, r?.id || r?.tab ? { ok: true, tab: r.tab ?? r } : { ok: true });
}

/** POST /projects/connect {path}: what the `argent` command calls. Hook token only (the boss token never leaves the page).
 *  Adds the folder (addProject re-validates it and dedupes), then starts its Handler unless it already runs.
 *  A browser origin is refused: the CLI sends none. Answers { ok, tab: { id }, started }. */
async function postConnect(req, res) {
  if (!hookAuth(req)) return send(res, 401, { error: 'token' });
  if (req.headers.origin !== undefined) return send(res, 403, { error: 'origin' });
  if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] ?? ''))) return send(res, 415, { error: 'json only' });
  const now = Date.now();
  connectHits = connectHits.filter((t) => now - t < 60_000);
  if (connectHits.length >= CONNECT_RATE) return send(res, 429, { error: 'slow down' });
  connectHits.push(now);
  const body = await readJson(req, 4096);
  if (body.tooBig) return send(res, 413, { error: 'too big' });
  const m = body.json;
  if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.path !== 'string') return send(res, 400, { error: 'bad path' });
  if (!cons) return send(res, 503, { error: 'console disabled', reason: consReason });
  const folder = normalizeFolder(m.path);
  if (!folder) return send(res, 400, { error: 'not a directory' });
  const before = new Set(handlerTabs().map((t) => t.id));
  const added = cons.addProject(folder);
  if (added.error) return send(res, 400, { error: added.error });
  const id = added.tab.id;
  const was = handlerTabs().find((t) => t.id === id)?.status;
  const r = cons.startProject(id);
  if (r.error) {
    if (!before.has(id)) cons.removeProject(id);   // this call added the tab and could not start it: leave nothing saved (a pre-existing project stays)
    return send(res, 400, { error: r.error });
  }
  const started = was !== 'running';
  if (started) unbindTab(id);   // a fresh process: its hook binds the session again
  return send(res, 200, { ok: true, tab: { id }, started });
}

/** The Ops Room page, with the boss token injected at serve time (index.html on disk is untouched). */
async function servePage(res) {
  let html;
  try { html = await readFile(join(ROOT, 'index.html'), 'utf8'); } catch { return res.writeHead(404).end(); }
  const meta = `<meta name="argent-boss" content="${BOSS.replace(/[&<>"']/g, '')}">`;
  html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (h) => `${h}\n${meta}`) : meta + html;
  res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' });
  res.end(html);
}

async function handle(req, res) {
  const url = (req.url ?? '/').split('?')[0];
  if (!hostOk(req)) return res.writeHead(421).end();

  if (url.startsWith('/console/')) return consoleRoute(req, res, url);
  if (url === '/todo' || url.startsWith('/todo/')) return todoRoute(req, res, url);
  if (url === '/work' || url.startsWith('/work/')) return workRoutes.handle(req, res, url);

  if (req.method === 'POST' && url === '/projects/connect') return CONSOLE_ON ? postConnect(req, res) : send(res, 503, { error: 'console disabled', reason: consReason });
  if (url === '/projects' || url.startsWith('/projects/') || url.startsWith('/missions/')) return boardRoutes.handle(req, res, url);   // after connect, which stays as it is
  if (req.method === 'POST' && url === '/inbox') return postInbox(req, res);
  if (req.method === 'POST' && url === '/inbox/delivered') return postDelivered(req, res);
  if (req.method === 'POST' && url === '/accounts/launch') return postLaunch(req, res);
  if (req.method === 'POST' && url === '/accounts/ratelimits') return postRateLimits(req, res);
  if (req.method === 'POST' && url === '/news/refresh') return postNewsRefresh(req, res);

  if (req.method === 'POST' && url === '/events') {
    if (!hookAuth(req)) return res.writeHead(401).end();   // fails closed when no token is set
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 1_000_000) return res.writeHead(413).end();
    }
    res.writeHead(204).end();                       // answer the hook first
    try {
      const raw = JSON.parse(body);
      if (RAW) await appendFile(join(LOGS, `raw-${day()}.jsonl`), JSON.stringify(raw) + '\n');
      const ev = redact(raw);
      if (!ev) return;
      const hk = ev.session + '|' + (ev.agent ?? '');
      if (ev.tool === 'SubagentHandback' && ev.report) {
        handbacks.set(hk, ev);
        if (handbacks.size > 200) handbacks.delete(handbacks.keys().next().value);
      } else if (ev.event === 'SubagentStop' && handbacks.has(hk)) {
        const h = handbacks.get(hk); handbacks.delete(hk);
        ev.report = h.report; delete ev.issues; delete ev.concerns;
        if (h.issues) ev.issues = h.issues;
        if (h.concerns) ev.concerns = h.concerns;
      }
      remember(ev);
      bindHandler(req, ev);
      trackWaiting(ev);
      broadcast(ev);
      // Reports live in memory only: the dead drop never gets them (unless ARGENT_RAW is on, above).
      const { report, issues, concerns, ...slim } = ev;
      await appendFile(join(LOGS, `dead-drop-${day()}.jsonl`), JSON.stringify(slim) + '\n');
    } catch (err) { if (DEBUG) console.error('event dropped:', err); /* never crash */ }
    return;
  }

  if (url === '/stream/ticket' && req.method === 'POST') {   // EventSource cannot send headers: the page trades the boss token for a one-use ticket
    if (!originOk(req)) return send(res, 403, { error: 'origin' });
    if (!safeEqual(req.headers['x-argent-boss'], BOSS)) return send(res, 401, { error: 'boss token' });
    return send(res, 200, { ticket: tickets.issue(STREAM_TICKET) });
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();

  if (url === '/stream') {
    // Boss-only (like /accounts): same-origin plus the boss token, or a one-use ticket from POST /stream/ticket (EventSource).
    const ticket = new URL(req.url, 'http://x').searchParams.get('ticket');
    if (ticket !== null) {
      if (tickets.consume(ticket) !== STREAM_TICKET) return send(res, 401, { error: 'ticket' });
    } else {
      if (!sameOrigin(req)) return send(res, 403, { error: 'origin' });
      if (!safeEqual(req.headers['x-argent-boss'], BOSS)) return send(res, 401, { error: 'boss token' });
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    prune();
    // The snapshot keeps the in-memory operative reports (report/issues/concerns) on purpose: the boss's own Ops Room page rebuilds
    // its issues tray, kanban cards and Tactical reports from it after a reload (ops-room/issues-tray.js, tactical-reports.js).
    // It is safe to send because this route is boss-only (checked above) and reports never reach the dead drop or the logs.
    // Pinned by tests/wire-gaps.test.mjs. Trimming them would empty those panels after a reload: an Ops Room change.
    res.write(`event: snapshot\ndata: ${JSON.stringify({ now: Date.now(), events: recent })}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (url === '/roster') {
    if (!sameOrigin(req)) return send(res, 403, { error: 'origin' });
    if (!safeEqual(req.headers['x-argent-boss'], BOSS)) return send(res, 401, { error: 'boss token' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(rosterJson(), null, 2));
  }

  if (url === '/accounts') return getAccounts(req, res);

  if (url === '/news') return send(res, 200, news.snapshot());   // Host-checked above; public headlines, no token, and no CORS headers

  if (url === '/inbox/next') {
    if (!hookAuth(req)) return send(res, 401, { error: 'hook token' });
    const session = new URL(req.url, 'http://x').searchParams.get('session') ?? '';
    const messages = inbox.get(session) ?? [];
    inbox.delete(session);
    return send(res, 200, { messages });
  }

  if (url === '/' || url === '/index.html') return servePage(res);

  // Static Ops Room files
  let file;
  try { file = normalize(join(ROOT, url === '/' ? 'index.html' : decodeURIComponent(url))); }
  catch { return res.writeHead(400).end(); }
  if (!file.startsWith(ROOT.endsWith(sep) ? ROOT : ROOT + sep)) return res.writeHead(403).end();
  const stream = createReadStream(file);
  stream.on('open', () => {
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    stream.pipe(res);
  });
  stream.on('error', () => { if (!res.headersSent) res.writeHead(404); res.end(); });
}

await mkdir(LOGS, { recursive: true });
await warmStart();
await initConsole();
await rotate();
news.attachTalk(createNewsTalk({ news, debug: DEBUG }));   // chat scripts from the Claude CLI (Haiku); ARGENT_NEWS_TALK=0 turns it off
news.start();

const server = http.createServer((req, res) => {
  handle(req, res).catch(() => { try { if (!res.headersSent) res.writeHead(500); res.end(); } catch { /* gone */ } });
});
server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is busy: is the Wire already running?` : err.message);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`The Wire is live → http://127.0.0.1:${PORT}`);
  // logs/wire.pid lets the desktop app stop or restart this process (it runs hidden, with no window of its own). Best effort.
  const pidFile = join(LOGS, 'wire.pid');
  try {
    writeFileSync(pidFile, JSON.stringify({ pid: process.pid, port: PORT, started: Date.now() }) + '\n');
    process.once('exit', () => { try { unlinkSync(pidFile); } catch { /* already gone */ } });
  } catch { /* a read-only logs folder must not stop the Wire */ }
  if (!TOKEN) console.warn('Warning: no ARGENT_TOKEN set and no .argent-token file. /events and the inbox hook endpoints refuse everything until you run `node bin/install.mjs` or set ARGENT_TOKEN.');
  if (RAW) console.warn('ARGENT_RAW=1: raw hook payloads are being logged to logs/raw-*.jsonl. Turn this off after checking field names.');
});

// Keep SSE connections alive; prune silent sessions; rotate daily.
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); for (const s of streams) s.res.write(': ping\n\n'); }, 25_000).unref();
setInterval(prune, 10 * 60_000).unref();
setInterval(rotate, 24 * 3600_000).unref();
