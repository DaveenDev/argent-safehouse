// M-032 spike measurement: cold start, idle RAM after 30 s, and a render check of the
// 2D, 3D and HD-3D views through WebView2 remote debugging (CDP).
// Run after the release build: node scripts/measure.mjs
// Needs a Wire on ARGENT_PORT (default 7717). Only reads pages: never starts or stops a Wire.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const exe = join(root, 'src-tauri', 'target', 'release', 'argent-tauri-shell.exe');
const out = join(root, 'measure');
mkdirSync(out, { recursive: true });
const port = process.env.ARGENT_PORT || '7717';
const dbgPort = 9333;
const logFile = join(out, 'timing.log');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = { port };

function lines() {
  if (!existsSync(logFile)) return [];
  return readFileSync(logFile, 'utf8').trim().split(/\r?\n/).filter(Boolean)
    .map((l) => { const [t, ...rest] = l.split(' '); return { t: Number(t), msg: rest.join(' ') }; });
}

function tree(pid) {
  const json = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    join(root, 'scripts', 'proc-tree.ps1'), '-RootPid', String(pid)], { encoding: 'utf8' });
  const rows = JSON.parse(json || '[]');
  return Array.isArray(rows) ? rows : [rows];
}

async function cdp() {
  let list = null;
  for (let i = 0; i < 40 && !list; i++) {
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
      try { list = await (await fetch(`http://${host}:${dbgPort}/json/list`)).json(); break; } catch { /* not up yet */ }
    }
    if (!list) await sleep(500);
  }
  if (!list) throw new Error(`WebView2 debug port ${dbgPort} not reachable`);
  const page = list.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } else if (msg.method) events.push(msg);
  };
  const send = (method, params = {}) => new Promise((res) => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
  return { ws, send, events };
}

function errorsFrom(events) {
  const errs = [];
  for (const e of events) {
    if (e.method === 'Runtime.exceptionThrown') errs.push('exception: ' + (e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text).split('\n')[0]);
    if (e.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(e.params.type)) {
      errs.push(e.params.type + ': ' + e.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
    }
    if (e.method === 'Log.entryAdded' && ['error', 'warning'].includes(e.params.entry.level)) {
      errs.push('log ' + e.params.entry.level + ': ' + e.params.entry.text.slice(0, 200) + (e.params.entry.url ? ' ' + e.params.entry.url : ''));
    }
  }
  return errs;
}

rmSync(logFile, { force: true });
const t0 = Date.now();
const child = spawn(exe, [], {
  env: { ...process.env, ARGENT_PORT: port, ARGENT_SPIKE_LOG: logFile, ARGENT_SPIKE_DEBUG_PORT: String(dbgPort) },
  stdio: 'ignore',
});
// Always close the spike app (and its WebView2 tree), also when a step throws.
process.on('exit', () => { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ } });
while (!lines().some((l) => l.msg.startsWith('page_finished'))) {
  if (Date.now() - t0 > 60000) throw new Error('no page_finished within 60 s');
  await sleep(20);
}
const L = lines();
const at = (k) => L.find((l) => l.msg.startsWith(k))?.t;
results.coldStart = {
  spawnToMain: at('main_start') - t0,
  spawnToWindowBuilt: at('window_built') - t0,
  spawnToPageFinished: at('page_finished') - t0,
};
console.log('cold start', results.coldStart);

// Idle RAM, 30 s after the page finished loading, in the default view (no ?view).
await sleep(30000);
const procs = tree(child.pid);
const sum = (k) => procs.reduce((a, p) => a + p[k], 0);
results.idle = { processes: procs.length, wsMB: +(sum('ws') / 1048576).toFixed(1), privMB: +(sum('priv') / 1048576).toFixed(1), procs };
console.log('idle RAM', { n: procs.length, wsMB: results.idle.wsMB, privMB: results.idle.privMB });

// Render check per view.
const { ws, send, events } = await cdp();
await send('Runtime.enable');
await send('Log.enable');
await send('Page.enable');
results.views = {};
for (const view of ['2d', '3d', 'hd3d']) {
  events.length = 0;
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/?view=${view}` });
  await sleep(12000);
  const probe = await send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const cs = [...document.querySelectorAll('canvas')].filter(c => c.offsetParent !== null || c.getClientRects().length);
      const gl = cs.map(c => (c.getContext('webgl2') || c.getContext('webgl')) ? 'gl' : '2d-or-other');
      const pressed = document.querySelector('[data-view][aria-pressed="true"]')?.dataset.view || null;
      return { title: document.title, canvases: cs.length, sizes: cs.map(c => c.width + 'x' + c.height), gl, pressed };
    })()`,
  });
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(out, `view-${view}.png`), Buffer.from(shot.result.data, 'base64'));
  results.views[view] = { ...probe.result.result.value, errors: errorsFrom(events) };
  console.log(view, results.views[view]);
}
ws.close();
writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
process.exit(0);
