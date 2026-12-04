// Argent Safehouse desktop shell (Electron). A thin window around the Wire: a fresh launch restarts the Wire (stops one
// that is running, then starts it, so it runs this app's code; if it cannot be stopped the running one is kept), shows
// the Ops Room, and adds a tray icon and Clearance notifications. A second launch or the tray only brings the window
// forward. The Wire can be restarted from the tray or from the Ops Room's "Restart the Wire" button. The Wire stays its
// own process, so closing this app never stops the agents or the room (that is design rule 1: the Ops Room never blocks agents).
//
// Two ways to run it:
//  - from a checkout (npm run desktop): the Wire runs from the checkout on the system Node.
//  - packaged (the installer): the app keeps a copy of Argent's code at ~/argent-safehouse and runs the Wire and the hooks
//    on the Node it ships, so the computer needs no Node. See payload.mjs.
import { app, BrowserWindow, Tray, Menu, Notification, shell, dialog, session, nativeImage, ipcMain } from 'electron';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { probe, startWire } from '../bin/launch.mjs';
import { isLocalRoom, externalUrlOk, findNode, SseParser, ClearanceNotifier, backoffMs, terminalCommand, accountNotice, createGate } from './shell-core.mjs';
import { syncPayload, describeRefusal, runtimeName } from './payload.mjs';
import { hooksInstalled, runInstaller } from './setup.mjs';
import { stopWire, describeStop, freshStart, restartNow, recoverFromPage, createLock, makeRestartHandler, keptNotice } from './wire-control.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.ARGENT_PORT) || 7717;
const ROOM = `http://127.0.0.1:${PORT}/`;
const PACKAGED = app.isPackaged;
const HOME = join(homedir(), 'argent-safehouse');                       // packaged: the synced copy, and where Claude Code looks
const APP_ROOT = PACKAGED ? HOME : join(HERE, '..');                      // where wire/server.mjs and logs/ live
const RUNTIME_NODE = join(HOME, 'runtime', runtimeName());

let win = null, tray = null, quitting = false, streamReq = null, streamTimer = null, lastRecover = 0, ready = false;
const notifier = new ClearanceNotifier();
const wireLock = createLock();            // launch, load recovery, tray and Ops Room requests never overlap: a later one gets 'busy'

if (!app.requestSingleInstanceLock()) app.quit();          // a second launch only brings the first one forward
app.on('second-instance', () => showWindow());

function showWindow() {
  if (!ready) return;                                       // startup (the Wire restart) is still running: it opens the one window itself
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 600,
    title: 'Argent Safehouse', backgroundColor: '#0b0e14', autoHideMenuBar: true,
    // The preload gives the page four fixed requests (preload.cjs); each is checked again below. Nothing else is native.
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: join(HERE, 'preload.cjs') },
  });
  // The window only ever shows the Wire's own room. Everything else opens in the user's browser (https only) or is dropped.
  const out = (url) => { if (externalUrlOk(url)) shell.openExternal(url); };
  win.webContents.setWindowOpenHandler(({ url }) => { out(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!isLocalRoom(url, PORT)) { e.preventDefault(); out(url); } });
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });        // close = hide to the tray
  win.on('closed', () => { win = null; });
  // The room did not load (the Wire is down): start it and reload, at most once every 15 s so a bad load cannot loop.
  win.webContents.on('did-fail-load', async (_e, code, _desc, _url, isMainFrame) => {
    if (!isMainFrame || code === -3 || Date.now() - lastRecover < 15_000) return;      // -3: the load was replaced by another
    lastRecover = Date.now();
    const r = await wireLock.run(startWireQuiet);                // busy: another Wire job is running, which reloads the room itself
    if (r.ok) win?.webContents.reload();
    else if (r.error !== 'busy') console.warn('the Wire did not start after a failed load:', r.error);
  });
  win.loadURL(ROOM);
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(join(HERE, 'icon.png')).resize({ width: 16, height: 16 }));
  tray.setToolTip('Argent Safehouse');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Ops Room', click: showWindow },
    { label: 'Accounts (log in or out)…', click: () => openAccounts() },
    { label: 'Open in browser', click: () => shell.openExternal(ROOM) },
    { type: 'separator' },
    { label: 'Restart the Wire', click: () => restartWire() },
    { label: 'Stop the Wire', click: () => stopTheWire() },
    { type: 'separator' },
    { label: 'Quit (the Wire keeps running)', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showWindow);
}

// ── the Wire ─────────────────────────────────────────────────────────────
/** The Node that runs the Wire: the shipped one when packaged, the system one from a checkout. null when there is none. */
const wireNode = () => (PACKAGED ? (existsSync(RUNTIME_NODE) ? RUNTIME_NODE : null) : findNode());

/** Start the Wire if it is down, with no dialog. Resolves { ok, error? } (error is 'node-missing' or 'start-failed'). */
async function startWireQuiet() {
  if (await probe(PORT)) return { ok: true };
  const nodePath = wireNode();
  if (!nodePath) return { ok: false, error: 'node-missing' };
  const r = await startWire({ port: PORT, nodePath, appRoot: APP_ROOT });
  return r.ok ? { ok: true } : { ok: false, error: 'start-failed', logPath: r.logPath };
}

/** The same, but a failure is shown in a dialog (the fresh launch and the tray have no page to tell). */
async function ensureWire() {
  const r = await startWireQuiet();
  if (r.error === 'node-missing') dialog.showErrorBox('Node.js not found', 'Argent needs Node.js 20 or newer on this computer to run its Wire (and Claude Code runs its hooks with it too).\n\nInstall it from https://nodejs.org, then start Argent again.');
  else if (r.error === 'start-failed') dialog.showErrorBox('The Wire did not start', `It did not answer on port ${PORT}.\n\nThe log says why:\n${r.logPath}`);
  return r;
}

const stopIt = () => stopWire({ appRoot: APP_ROOT, port: PORT, probeImpl: probe });
const startIt = () => startWireQuiet();

async function stopTheWire() {
  const r = await stopIt();
  await dialog.showMessageBox({ type: r.stopped ? 'info' : 'warning', message: r.stopped ? 'The Wire stopped.' : 'Could not stop the Wire.',
    detail: r.stopped ? 'Agents keep working. The Ops Room stays blank until the Wire runs again (Restart the Wire).' : describeStop(r.reason) });
}

const upNow = () => probe(PORT);

/** The tray's Restart the Wire: the only place that stops a running Wire on request. */
async function restartWire() {
  let r;
  try { r = await wireLock.run(() => restartNow({ probe: upNow, stop: stopIt, start: startIt, canStart: () => !!wireNode() })); }
  catch (err) { r = { ok: false, error: String(err?.message ?? err) }; }
  if (r.ok) win?.webContents.reload();
  else await dialog.showMessageBox({ type: 'warning', message: 'Could not restart the Wire.',
    detail: r.error === 'busy' ? 'The Wire is being started or restarted right now. Try again in a moment.'
      : r.error === 'node-missing' || r.error === 'start-failed' ? 'The Wire did not start. Its log is in the logs folder of Argent.' : r.error });
}

// ── packaged: keep ~/argent-safehouse in step with the app, and ask once to set up Claude Code ──────────
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

async function preparePackaged() {
  const info = readJson(join(HERE, 'build-info.json'));                  // a new build always counts as a new version
  const version = info ? `${info.version}+${info.built}` : app.getVersion();
  const sync = syncPayload({ src: join(process.resourcesPath, 'payload'), home: HOME, version,
    runtimeSrc: join(process.resourcesPath, 'runtime', runtimeName()), seedDir: join(HERE, 'seed') });
  if (!sync.ok) { dialog.showErrorBox('Argent cannot use its folder', describeRefusal(sync, HOME)); return false; }
  if (sync.warnings.length) console.warn('payload sync warnings:', JSON.stringify(sync.warnings));

  if (!hooksInstalled()) await offerSetup();

  // No "Argent was updated, restart the Wire?" question any more: every fresh launch restarts the Wire (see whenReady), so an
  // older Wire running the previous code is replaced anyway. `changed` lets the launch say so when that restart was not possible.
  return { changed: sync.changed };
}

/** Ask before touching ~/.claude, and offer a preview. The installer backs up what it changes. */
async function offerSetup() {
  const detail = [
    'Argent needs hooks in Claude Code to see your sessions. Setting up will:',
    '• add Argent\'s hooks and a status line to ~/.claude/settings.json (a backup is made first)',
    '• add a short "Standing Orders" block to ~/.claude/CLAUDE.md (also backed up)',
    '• copy the operative agents into ~/.claude/agents (yours are never overwritten)',
    '• create a private token that only the hooks and the Wire share',
    '',
    'Hooks run on the Node that ships with Argent, so Claude Code needs no Node of its own.',
  ].join('\n');
  for (;;) {
    const { response } = await dialog.showMessageBox({ type: 'question', buttons: ['Set up', 'Show what it will change', 'Not now'], defaultId: 0, cancelId: 2, message: 'Set up Argent for Claude Code?', detail });
    if (response === 2) return;
    const dry = response === 1;
    const r = runInstaller({ home: HOME, nodePath: RUNTIME_NODE, dry });
    if (dry) { await dialog.showMessageBox({ type: 'info', message: 'This is what setting up would change', detail: r.output.slice(-3000) }); continue; }
    if (!r.ok) { dialog.showErrorBox('Setup did not finish', r.output.slice(-3000)); return; }
    await dialog.showMessageBox({ type: 'info', message: 'Argent is set up.', detail: 'Restart any Claude Code session that is already running so it picks up the hooks.' });
    return;
  }
}

// ── Accounts: the room's login/logout requests ───────────────────────────
/** Show the window and open its Accounts panel (tray item, notification click). */
function openAccounts() {
  showWindow();
  const wc = win?.webContents;
  if (!wc) return;
  if (wc.isLoading()) wc.once('did-finish-load', () => wc.send('argent:open-accounts'));
  else wc.send('argent:open-accounts');
}

/** Only the Wire's own room, in the main frame, may ask. */
const fromRoom = (e) => !!e?.senderFrame && e.senderFrame === e.sender.mainFrame && isLocalRoom(e.senderFrame.url, PORT);
const restartGate = createGate(5000);             // the page's restart request: one per 5 s
const lostGate = createGate(10 * 60_000);        // "logged out" at most once per tool per 10 minutes

function registerAccountBridge() {
  // A login/logout in a terminal window of the user's own: for when the Ops Room terminal is off (no node-pty) or full.
  ipcMain.handle('argent:open-terminal', (e, tool, action) => {
    if (!fromRoom(e)) return { ok: false, error: 'refused' };
    const c = terminalCommand(tool, action);
    if (c.error) return { ok: false, error: c.error };
    try {
      const child = spawn(c.file, c.args, { detached: true, stdio: 'ignore', windowsHide: false });   // fixed argv from the LAUNCH table
      child.on('error', () => {});
      child.unref();
      return { ok: true, command: c.command };
    } catch { return { ok: false, error: 'spawn failed' }; }
  });
  // The Ops Room's "Restart the Wire" button. It never stops a running Wire: a Wire that answers just gets the room reloaded,
  // a Wire that is down is started. No arguments from the page; one request per 5 s, and never alongside another Wire job.
  ipcMain.handle('argent:restart-wire', makeRestartHandler({
    fromRoom, gate: restartGate, reload: () => win?.webContents.reload(),
    recover: () => wireLock.run(() => recoverFromPage({ probe: upNow, start: startIt })),
  }));
  ipcMain.handle('argent:notify', (e, kind, tool) => {
    if (!fromRoom(e)) return false;
    const n = accountNotice(kind, tool);
    if (!n) return false;
    if (kind === 'logged-out') { if (!lostGate.allow(tool)) return false; }
    else if (win?.isVisible() && win.isFocused()) return false;                      // already on screen
    const note = new Notification(n);
    note.on('click', () => openAccounts());
    note.show();
    return true;
  });
}

// ── Clearance notifications ──────────────────────────────────────────────
/** Listen to the Wire's /stream for Clearance prompts and raise a notification. Reconnects on its own. */
function watchClearance(attempt = 0) {
  const parser = new SseParser();
  let gotData = false;
  const retry = () => { clearTimeout(streamTimer); streamTimer = setTimeout(() => watchClearance(gotData ? 0 : attempt + 1), backoffMs(gotData ? 0 : attempt)); };
  // /stream needs the boss token plus the Wire's own Origin. The token is read from the Ops Room page, as the page does (a new one after each Wire restart).
  const tokenReq = request({ host: '127.0.0.1', port: PORT, path: '/', timeout: 3000 }, (page) => {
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
  if (!boss) { retry(); return; }
  streamReq = request({ host: '127.0.0.1', port: PORT, path: '/stream', headers: { Accept: 'text/event-stream', Origin: `http://127.0.0.1:${PORT}`, 'X-Argent-Boss': boss } }, (res) => {
    if (res.statusCode !== 200) { res.resume(); retry(); return; }
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      gotData = true;
      for (const ev of parser.push(chunk)) {
        const n = notifier.onEvent(ev);
        if (!n || (win?.isVisible() && win.isFocused())) continue;      // no pop-up for something already on screen
        const note = new Notification({ title: n.title, body: n.body });
        note.on('click', showWindow);
        note.show();
      }
    });
    res.on('end', retry);
    res.on('error', retry);
  });
  streamReq.on('error', retry);
  streamReq.end();
  }
}

app.whenReady().then(async () => {
  // The room needs no camera, location or the like. It may write to the clipboard (the Copy buttons), and only the room.
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb, details) => cb(perm === 'clipboard-sanitized-write' && isLocalRoom(details?.requestingUrl, PORT)));
  registerAccountBridge();
  let prep = { changed: false };
  if (PACKAGED) { prep = await preparePackaged(); if (!prep) { quitting = true; app.quit(); return; } }
  // A fresh launch (not the second-instance or tray paths): restart a running Wire, start a stopped one. If the running one
  // cannot be stopped (or could not be started again), keep it and open the app anyway. The window opens only after this,
  // and showWindow does nothing until then, so a second launch cannot make a second window.
  const fresh = await wireLock.run(() => freshStart({ probe: upNow, stop: stopIt, start: ensureWire, canStart: () => !!wireNode() }));
  if (fresh.kept) console.warn('kept the running Wire (not restarted):', fresh.reason);
  if (!fresh.ok) { quitting = true; app.quit(); return; }
  createTray();
  createWindow();
  ready = true;
  watchClearance();
  // Every launch that had to keep the running Wire says so: it may be older code that the app cannot replace on its own.
  if (fresh.kept) await dialog.showMessageBox({ type: prep.changed ? 'warning' : 'info', ...keptNotice({ reason: fresh.reason, changed: prep.changed }) });
}).catch((err) => {
  // Startup threw (say logs/ cannot be opened). Without a window or tray the app would sit on the single-instance lock, and
  // a second launch would do nothing: say why and quit, unless the window is already up.
  if (ready) { console.warn('after startup:', err); return; }
  dialog.showErrorBox('Argent could not start', String(err?.message ?? err));
  quitting = true; app.quit();
});

app.on('before-quit', () => { quitting = true; clearTimeout(streamTimer); streamReq?.destroy(); });
app.on('window-all-closed', () => { /* stay in the tray; only the tray's Quit exits */ });
app.on('activate', () => showWindow());
