// PTY tab manager for the Command Center: one Handler (Claude Code TUI) per project folder (up to 4 running) plus up to 4 shell tabs.
import { randomBytes } from 'node:crypto';
import { statSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { sanitizeEnv, Scrollback, resolveClaude } from './console-core.mjs';
import { normalizeFolder } from './folder-dialog.mjs';
import { isSessionId } from './recents.mjs';

const MAX_SHELLS = 4;
const MAX_HANDLERS = 4;
const COALESCE_MS = 16;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(n)) || lo));
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/**
 * opts: { spawn(file,args,{cwd,env,cols,rows}) -> Pty, env, where(name) -> stdout string, stateFile,
 *         defaultCwd, autostart, emit(tabId, frame), setTimeout?, clearTimeout?, platform? (tests) }
 */
/**
 * A synchronous where(name) for createConsole that never blocks the request path. The lookups (where / which) run
 * asynchronously through run(name) -> Promise<stdout>; where() answers from the cache at once. An unknown name answers ''
 * (not found) and starts a lookup; a stale entry answers its old value and refreshes in the background. warm(names)
 * fills the cache at start so the first request already has an answer. A miss is cached for a shorter time, so a CLI
 * installed after a miss is found within seconds. The result only chooses the executable of a fixed command, and it
 * comes from the Wire's own PATH lookup, never from a request.
 */
export function createWhereCache({ run, ttl = 30_000, missTtl = 5_000, now = Date.now } = {}) {
  const cache = new Map();   // name -> { out, at }
  const busy = new Map();    // name -> the running lookup
  const refresh = (name) => {
    if (busy.has(name)) return busy.get(name);
    const p = Promise.resolve().then(() => run(name)).then((o) => String(o ?? ''), () => '').then((out) => {
      cache.set(name, { out, at: now() });
    }).finally(() => busy.delete(name));
    busy.set(name, p);
    return p;
  };
  const where = (name) => {
    const e = cache.get(name);
    if (!e) { refresh(name); return ''; }
    if (now() - e.at > (e.out ? ttl : missTtl)) refresh(name);
    return e.out;
  };
  return { where, warm: (names) => Promise.all(names.map(refresh)) };
}

export function createConsole(opts) {
  const { spawn, where, stateFile, emit } = opts;
  const setT = opts.setTimeout ?? setTimeout;
  const clearT = opts.clearTimeout ?? clearTimeout;

  const dirOk = opts.isDir ?? isDir;
  const plat = opts.platform ?? process.platform;
  const keyOf = (p) => (plat === 'win32' ? p.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase() : p.replace(/\/+$/, '') || p);   // case-insensitive compare on Windows only
  const folderOf = (p) => normalizeFolder(p, dirOk, plat);

  const mk = (id, kind, cwd) => ({ id, kind, cwd, status: 'idle', exitCode: undefined, consoleId: undefined,
    pty: null, gen: 0, scroll: new Scrollback(), buf: '', timer: null, cols: 120, rows: 30 });
  const handlers = new Map();
  const shells = new Map();
  let handlerSeq = 0;
  let shellSeq = 0;

  function newHandlerTab(project) {
    const t = mk(`handler-${++handlerSeq}`, 'handler', project);
    t.project = project;
    t.key = keyOf(project);
    handlers.set(t.id, t);
    return t;
  }

  let saved = [];                                      // projects from the state file (a legacy { cwd } file counts as one)
  try {
    const j = JSON.parse(readFileSync(stateFile, 'utf8'));
    const list = Array.isArray(j.projects) ? j.projects.map((p) => p?.cwd) : (typeof j.cwd === 'string' ? [j.cwd] : []);
    saved = list.filter((p) => normalizeFolder(p, () => true, plat));   // absolute, local, sane; a missing folder is still kept
  } catch { /* no saved projects */ }
  for (const p of saved) if (![...handlers.values()].some((h) => h.key === keyOf(p))) newHandlerTab(p);   // a missing folder is kept, shown as missing

  const shellCwd = () => {
    const first = [...handlers.values()][0];
    return first && dirOk(first.project) ? first.project : opts.defaultCwd;
  };
  const all = () => [...handlers.values(), ...shells.values()];
  const view = (t) => {
    const v = { id: t.id, kind: t.kind, cwd: t.cwd, status: t.status };
    if (t.kind === 'handler') {
      v.project = t.project;
      if (t.sessionId) v.sessionId = t.sessionId;
      v.missing = !dirOk(t.project);
    }
    if (t.exitCode !== undefined) v.exitCode = t.exitCode;
    if (t.title) v.title = t.title;
    return v;
  };
  const tabs = () => all().map(view);
  const status = () => emit('*', { type: 'status', tabs: tabs() });

  function flush(t) {
    if (t.timer) { clearT(t.timer); t.timer = null; }
    if (!t.buf) return;
    const data = t.buf;
    t.buf = '';
    emit(t.id, { type: 'data', data });
  }

  /** Detach the current pty (its late events are ignored) and kill it. */
  function drop(t) {
    t.gen++;
    flush(t);
    const p = t.pty;
    t.pty = null;
    if (p) { try { p.kill(); } catch { /* already gone */ } }
  }

  function launch(t, file, args, announceFail = true) {
    drop(t);
    t.consoleId = randomBytes(8).toString('hex');
    t.exitCode = undefined;
    const gen = t.gen;
    let pty;
    try {
      pty = spawn(file, args, { cwd: t.cwd, env: sanitizeEnv(opts.env, t.consoleId), cols: t.cols, rows: t.rows });
    } catch (e) {
      t.status = 'exited'; t.consoleId = undefined;
      if (announceFail) status();
      return { error: `spawn failed: ${e?.message ?? e}` };
    }
    t.pty = pty;
    t.status = 'running';
    pty.onData((d) => {
      if (t.gen !== gen) return;
      t.scroll.push(d);
      t.buf += d;
      if (!t.timer) t.timer = setT(() => { t.timer = null; flush(t); }, COALESCE_MS);
    });
    pty.onExit((e) => {
      if (t.gen !== gen) return;
      flush(t);
      t.gen++;
      t.pty = null;
      t.status = 'exited';
      t.exitCode = e?.exitCode ?? 0;
      if (t.task) {                                // a login tab: a key pasted into it may have been echoed, so later attaches get only the exit line
        t.scroll = new Scrollback();
        t.scroll.push(`\r\n[process exited with code ${t.exitCode}]\r\n`);
      }
      emit(t.id, { type: 'exit', code: t.exitCode });
      status();
    });
    status();
    return { ok: true };
  }

  /** Atomic save of { cwd, projects }: a crash never leaves half a file. -> { ok } | { error } */
  function save() {
    const list = [...handlers.values()].map((h) => ({ cwd: h.project }));
    const tmp = `${stateFile}.${process.pid}.tmp`;
    try { writeFileSync(tmp, JSON.stringify({ cwd: list[0]?.cwd ?? opts.defaultCwd, projects: list })); renameSync(tmp, stateFile); return { ok: true }; }
    catch (e) { try { rmSync(tmp, { force: true }); } catch { /* none */ } return { error: `cannot save: ${e?.message ?? e}` }; }
  }

  /** Add a project folder (no process is started). Same folder in another case: the existing tab. */
  function addProject(path) {
    const p = folderOf(path);
    if (!p) return { error: 'not a directory' };
    const same = [...handlers.values()].find((h) => h.key === keyOf(p));
    if (same) return { ok: true, tab: view(same) };
    const t = newHandlerTab(p);
    const s = save();
    if (s.error) { handlers.delete(t.id); return s; }   // only keep it when the save worked
    status();
    return { ok: true, tab: view(t) };
  }

  /** Start (or, with resumeSession, resume) the Handler of one project. At most MAX_HANDLERS run at once. */
  function startProject(tabId, { resumeSession } = {}) {
    const t = handlers.get(tabId);
    if (!t) return { error: 'no such project' };
    if (!dirOk(t.project)) return { error: 'folder missing' };
    if (resumeSession !== undefined && !isSessionId(resumeSession)) return { error: 'bad session' };   // only a UUID ever reaches `claude --resume`
    if (t.status === 'running') return resumeSession === undefined ? { ok: true } : { error: 'already running' };   // a resume must not be silently dropped
    if ([...handlers.values()].filter((h) => h.status === 'running').length >= MAX_HANDLERS) return { error: 'max handlers' };
    const c = resolveClaude(where('claude'));
    if (!c) return { error: 'claude not found' };
    t.cwd = t.project;
    t.sessionId = resumeSession;
    return launch(t, c.file, resumeSession ? [...c.args, '--resume', resumeSession] : c.args);
  }

  function stopProject(tabId) {
    const t = handlers.get(tabId);
    if (!t) return { error: 'no such project' };
    drop(t);
    t.status = 'stopped';
    t.exitCode = undefined;
    t.consoleId = undefined;
    status();
    return { ok: true };
  }

  function removeProject(tabId) {
    const t = handlers.get(tabId);
    if (!t) return { error: 'no such project' };
    drop(t);
    handlers.delete(tabId);
    const s = save();
    if (s.error) { handlers.set(tabId, t); t.status = 'stopped'; t.consoleId = undefined; status(); return s; }
    status();
    return { ok: true };
  }

  function noteSession(tabId, sessionId) {
    const t = handlers.get(tabId);
    if (t && typeof sessionId === 'string' && sessionId && sessionId.length <= 200) t.sessionId = sessionId;   // resume re-checks the shape
  }

  /** Room for one more shell tab: when full, the oldest EXITED task tab (a finished Accounts login) is closed. -> { ok, evicted } */
  function makeRoom() {
    if (shells.size < MAX_SHELLS) return { ok: true, evicted: false };
    const old = [...shells.values()].find((s) => s.task && s.status === 'exited');
    if (!old) return { ok: false, evicted: false };
    drop(old);
    shells.delete(old.id);
    return { ok: true, evicted: true };
  }
  function newShellTab(task) {
    let id;
    do { id = `shell-${++shellSeq}`; } while (shells.has(id));
    const t = mk(id, 'shell', shellCwd());
    if (task) t.task = true;
    shells.set(id, t);
    return t;
  }

  function openShell() {
    const room = makeRoom();
    if (!room.ok) return { error: 'max shells' };
    const t = newShellTab(false);
    const exe = where('pwsh').trim() ? 'pwsh' : 'powershell.exe';
    const r = launch(t, exe, ['-NoLogo'], false);
    if (r.error) { shells.delete(t.id); if (room.evicted) status(); return r; }   // no status frame for a tab that never existed, unless an old one was closed for it
    return view(t);
  }

  /** The executable for argv[0] and its arguments, from where()/which: .exe direct, .cmd/.bat through cmd.exe /d /c (like resolveClaude). null: not found. */
  function resolveCli(argv, win) {
    const lines = String(where(argv[0]) ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!win) return lines[0] ? { file: lines[0], args: argv.slice(1) } : null;
    const exe = lines.find((l) => /\.exe$/i.test(l));
    if (exe) return { file: exe, args: argv.slice(1) };
    const cmd = lines.find((l) => /\.(cmd|bat)$/i.test(l));
    return cmd ? { file: 'cmd.exe', args: ['/d', '/c', cmd, ...argv.slice(1)] } : null;   // a .ps1 shim is never used: it needs a relaxed execution policy
  }

  /**
   * A shell-kind tab that runs one fixed command and exits when it is done (the Accounts panel's login / logout).
   * `argv` comes from the LAUNCH table in code, never from a request body. The CLI is started directly (no PowerShell
   * -Command), so its real exit code reaches the tab. Counts toward MAX_SHELLS; when full, the oldest exited task tab is
   * closed to make room, otherwise { error: 'max shells' }. CLI not on PATH: { error: 'cli not found' }.
   */
  function openTask({ title, argv, reuse } = {}) {
    if (!Array.isArray(argv) || !argv.length || !argv.every((a) => typeof a === 'string' && a)) return { error: 'no command' };
    const key = argv.join('\u0000');
    // reuse: a task tab running the same command is brought forward by the caller instead of opening a second one (a repeated login click)
    if (reuse) {
      const same = [...shells.values()].find((s) => s.task && s.status === 'running' && s.taskKey === key);
      if (same) return { ...view(same), reused: true };
    }
    const cli = resolveCli(argv, (opts.platform ?? process.platform) === 'win32');
    if (!cli) return { error: 'cli not found' };
    const room = makeRoom();
    if (!room.ok) return { error: 'max shells' };
    const t = newShellTab(true);
    t.taskKey = key;
    if (typeof title === 'string' && title) t.title = title.slice(0, 60);
    const r = launch(t, cli.file, cli.args, false);
    if (r.error) { shells.delete(t.id); if (room.evicted) status(); return r; }   // an evicted tab is gone: re-send the list (a good launch already sent it)
    return view(t);
  }

  function closeShell(id) {
    const t = shells.get(id);
    if (!t) return { error: handlers.has(id) ? 'handler cannot be closed' : 'no such shell' };
    drop(t);
    shells.delete(id);
    status();
    return { ok: true };
  }

  const find = (id) => handlers.get(id) ?? shells.get(id);

  function attach(tabId) {                           // never starts anything
    const t = find(tabId);
    if (!t) return null;
    flush(t);
    return { scrollback: t.scroll.text() };
  }

  function input(tabId, data) {
    const t = find(tabId);
    if (!t?.pty || typeof data !== 'string') return false;   // nothing is listening: the caller must say so, not drop it quietly
    t.pty.write(data);
    return true;
  }

  function resize(tabId, cols, rows) {
    const t = find(tabId);
    if (!t) return;
    t.cols = clamp(cols, 20, 400);
    t.rows = clamp(rows, 5, 200);
    if (t.pty) t.pty.resize(t.cols, t.rows);
  }

  function killAll() { for (const t of all()) drop(t); }

  return { tabs, attach, addProject, startProject, stopProject, removeProject, noteSession, openShell, openTask, closeShell,
    input, resize, consoleIdOf: (id) => handlers.get(id)?.consoleId, killAll };
}
