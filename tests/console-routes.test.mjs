import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../wire/server.mjs', import.meta.url));
const FAKE = fileURLToPath(new URL('./fixtures/fake-pty.mjs', import.meta.url));
const HOOK_TOKEN = 'hook-token-test', BOSS = 'boss-token-test';
let nextPort = 19000 + Math.floor(Math.random() * 1000);

async function startWire(t, extraEnv = {}) {
  const port = nextPort++;
  const dir = mkdtempSync(join(tmpdir(), 'argent-console-'));
  const ptyLog = join(dir, 'pty.json');
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ARGENT_PORT: String(port), ARGENT_TOKEN: HOOK_TOKEN, ARGENT_BOSS_TOKEN: BOSS, ARGENT_NEWS: '0', ARGENT_TEST: '1', ARGENT_LOGS: dir + '/logs/',
      ARGENT_PTY_MODULE: FAKE, ARGENT_FAKE_PTY_LOG: ptyLog, ARGENT_HANDLER_AUTOSTART: '0', ARGENT_CONSOLE_STATE: join(dir, 'state.json'),
      ARGENT_HANDLER_CWD: dir, ARGENT_WHERE_CLAUDE: 'C:\\fake\\claude.exe', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise((res) => child.on('exit', (code) => res(code)));
  t.after(() => { child.kill(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await new Promise((res, rej) => {
    child.stdout.on('data', (d) => { if (String(d).includes('live')) res(); });
    child.on('exit', () => rej(new Error('wire exited')));
    setTimeout(() => rej(new Error('wire did not start')), 15000).unref();
  });
  const base = `http://127.0.0.1:${port}`;
  const good = { Origin: base, 'X-Argent-Boss': BOSS };
  const api = {
    port, base, exited, ptyLog, good, dir,
    /** Add a project folder (default: the Wire's tmp dir); resolves to its tab id. */
    add: async (path = dir) => (await (await api.req('POST', '/console/action', { action: 'project_add', path })).json()).tab.id,
    /** Add a project and start its Handler; resolves to { tab, cid } (the console id the fake pty received). */
    startProject: async (path = dir) => {
      const tab = await api.add(path);
      const before = existsSync(ptyLog) ? api.pty().spawns.length : 0;
      assert.equal((await api.req('POST', '/console/action', { action: 'project_start', tab })).status, 200);
      const cid = await until(() => existsSync(ptyLog) && api.pty().spawns.length > before && api.pty().spawns.at(-1).env.ARGENT_CONSOLE_ID);
      return { tab, cid };
    },
    req: (method, path, body, headers = good) => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }),
    tabs: async () => (await api.req('GET', '/console/tabs')).json(),
    pty: () => JSON.parse(readFileSync(ptyLog, 'utf8')),
    event: (body, headers = {}) => fetch(base + '/events', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Argent-Token': HOOK_TOKEN, ...headers }, body: JSON.stringify(body) }),
  };
  return api;
}
/** fetch() will not let a caller set Host, so wrong-Host requests go through node:http. */
const withHost = (port, method, path, host, headers) => new Promise((res, rej) => {
  const r = request({ host: '127.0.0.1', port, method, path, headers: { ...headers, Host: host } }, (x) => { x.resume(); res(x.statusCode); });
  r.on('error', rej); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timeout'); await sleep(25); }
}

const ROUTES = [['GET', '/console/tabs'], ['POST', '/console/ticket', { tab: 'handler-1' }], ['POST', '/console/input', { tab: 'handler-1', data: 'x' }],
  ['POST', '/console/resize', { tab: 'handler-1', cols: 80, rows: 24 }], ['POST', '/console/action', { action: 'project_stop', tab: 'handler-1' }], ['POST', '/console/action', { action: 'pick_folder' }],
  ['GET', '/console/recents'], ['GET', '/console/recent-folders'], ['POST', '/console/shutdown', {}]];

test('console routes refuse without boss token / wrong Origin / wrong Host', async (t) => {
  const w = await startWire(t);
  for (const [m, p, b] of ROUTES) {
    assert.equal((await w.req(m, p, b, { Origin: w.base })).status, 401, `${p} no boss`);
    assert.equal((await w.req(m, p, b, { Origin: w.base, 'X-Argent-Boss': 'wrong' })).status, 401, `${p} bad boss`);
    assert.equal((await w.req(m, p, b, { Origin: 'http://evil.example', 'X-Argent-Boss': BOSS })).status, 403, `${p} origin`);
    // A browser sends no Origin on a same-origin GET (found in the browser check): reads may omit it, every POST may not.
    // ...but only with Sec-Fetch-Site: same-origin; with neither header (or cross-site) it is refused.
    assert.equal((await w.req(m, p, b, { 'X-Argent-Boss': BOSS, 'Sec-Fetch-Site': 'same-origin' })).status, m === 'GET' ? 200 : 403, `${p} no origin, same-origin`);
    assert.equal((await w.req(m, p, b, { 'X-Argent-Boss': BOSS })).status, 403, `${p} no origin, no fetch-site`);
    assert.equal((await w.req(m, p, b, { 'X-Argent-Boss': BOSS, 'Sec-Fetch-Site': 'cross-site' })).status, 403, `${p} no origin, cross-site`);
    assert.equal((await w.req(m, p, b, { 'Sec-Fetch-Site': 'same-origin' })).status, m === 'GET' ? 401 : 403, `${p} no origin, no boss`);
    assert.equal(await withHost(w.port, m, p, 'evil.example', w.good), 421, `${p} host`);
  }
  assert.equal((await w.req('GET', '/console/stream?ticket=nope', undefined, {})).status, 401);
  assert.equal(await withHost(w.port, 'GET', '/console/stream?ticket=nope', 'evil.example', {}), 421);
});

test('ticket opens the stream once', async (t) => {
  const w = await startWire(t);
  await w.add();
  const { ticket } = await (await w.req('POST', '/console/ticket', { tab: 'handler-1' })).json();
  assert.match(ticket, /^[0-9a-f]{32}$/);
  const ctl = new AbortController(); t.after(() => ctl.abort());
  const r = await fetch(`${w.base}/console/stream?ticket=${ticket}`, { signal: ctl.signal });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/event-stream/);
  const first = Buffer.from((await r.body.getReader().read()).value).toString();
  assert.match(first, /event: snapshot/);
  assert.equal((await fetch(`${w.base}/console/stream?ticket=${ticket}`)).status, 401);
  assert.equal((await w.req('POST', '/console/ticket', { tab: 'bad tab!' })).status, 400);
  assert.equal((await w.req('POST', '/console/ticket', { tab: 'shell-9' })).status, 404);
});

test('input over 64 KB is refused', async (t) => {
  const w = await startWire(t);
  const tab = await w.add();
  assert.equal((await w.req('POST', '/console/input', { tab: 'handler-1', data: 'a'.repeat(65 * 1024) })).status, 413);
  assert.equal((await w.req('POST', '/console/input', { tab: 'handler-1', data: 'ok' })).status, 409);   // the Handler is not running: not dropped quietly
  await w.req('POST', '/console/action', { action: 'project_start', tab });
  assert.equal((await w.req('POST', '/console/input', { tab: 'handler-1', data: 'ok' })).status, 204);
  assert.equal((await w.req('POST', '/console/input', { tab: 'handler-1', data: 5 })).status, 400);
  assert.equal((await w.req('POST', '/console/resize', { tab: 'handler-1', cols: 'x', rows: 5 })).status, 400);
  assert.equal((await w.req('POST', '/console/action', { action: 'nuke' })).status, 400);
});

test('ARGENT_CONSOLE=0 disables routes', async (t) => {
  const w = await startWire(t, { ARGENT_CONSOLE: '0' });
  assert.equal((await w.req('GET', '/console/tabs')).status, 404);
  assert.equal((await w.req('POST', '/console/action', { action: 'project_start', tab: 'handler-1' })).status, 404);
});

test('missing pty module disables the console but the Wire serves the page', async (t) => {
  const w = await startWire(t, { ARGENT_PTY_MODULE: './nope.mjs' });
  const j = await (await w.req('GET', '/console/tabs')).json();
  assert.equal(j.enabled, false);
  assert.ok(j.reason);
  assert.equal((await fetch(w.base + '/')).status, 200);
});

test('log rotation drops old dead-drop, raw, wire and briefing logs and nothing else', async (t) => {
  const logs = mkdtempSync(join(tmpdir(), 'argent-rot-'));
  t.after(() => rmSync(logs, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const old = '2020-01-01', fresh = new Date().toISOString().slice(0, 10);
  const gone = [`dead-drop-${old}.jsonl`, `raw-${old}.jsonl`, `wire-${old}.log`, `briefing-${old}.md`];
  const kept = [`wire-${fresh}.log`, `briefing-${fresh}.md`, `wire-${old}.log.bak`, `briefing-${old}.txt`, `notes-${old}.md`, `x-wire-${old}.log`];
  for (const f of [...gone, ...kept]) writeFileSync(join(logs, f), 'x');
  await startWire(t, { ARGENT_LOGS: logs + '/' });
  for (const f of gone) assert.equal(existsSync(join(logs, f)), false, `${f} rotated`);
  for (const f of kept) assert.equal(existsSync(join(logs, f)), true, `${f} kept`);
});

test('ARGENT_WHERE_CLAUDE is ignored without ARGENT_TEST=1', async (t) => {
  // Needs the real node-pty (the fake one is itself gated by ARGENT_TEST); an empty PATH means a real lookup finds no claude.
  const w = await startWire(t, { ARGENT_TEST: '0', PATH: '', Path: '' });
  if (!(await w.tabs()).enabled) return t.skip('node-pty not installed');
  const tab = await w.add();                                   // Handlers are per project now: add a folder, then start it
  const r = await w.req('POST', '/console/action', { action: 'project_start', tab });
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { error: 'claude not found' }, 'the fake claude path was not used');
});

test('ARGENT_PTY_MODULE is ignored without ARGENT_TEST=1', async (t) => {
  const w = await startWire(t, { ARGENT_TEST: '0', ARGENT_PTY_MODULE: './nope.mjs' });
  const j = await (await w.req('GET', '/console/tabs')).json();
  assert.ok(!String(j.reason ?? '').includes('nope'), 'the test module was not imported');
});

/** Collect the events of the main /stream (the page's feed) into an array. */
async function watchStream(w, t) {
  const events = [];
  const ctl = new AbortController(); t.after(() => ctl.abort());
  const r = await fetch(w.base + '/stream', { headers: w.good, signal: ctl.signal });
  (async () => {
    const dec = new TextDecoder(); let buf = '';
    try {
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const part = buf.slice(0, i); buf = buf.slice(i + 2);
          const d = /^data: (.*)$/m.exec(part);
          if (d && !part.startsWith('event: snapshot')) { try { events.push(JSON.parse(d[1])); } catch { /* ignore */ } }
        }
      }
    } catch { /* aborted */ }
  })();
  return events;
}
const mkdirs = (w, ...rel) => rel.map((p) => { const d = join(w.dir, p); mkdirSync(d, { recursive: true }); return d; });

test('hook events with a project console id bind the session to that tab and track waiting per tab', async (t) => {
  const w = await startWire(t);
  const events = await watchStream(w, t);
  const { tab, cid } = await w.startProject();
  assert.equal(w.pty().spawns[0].env.ARGENT_BOSS_TOKEN, undefined);
  assert.equal(w.pty().spawns[0].file, 'C:\\fake\\claude.exe');
  const note = { hook_event_name: 'Notification', session_id: 's1', cwd: '/w/a', notification_type: 'permission_prompt', message: 'x' };
  await w.event(note, { 'X-Argent-Console': 'wrongid' });
  await sleep(150);
  assert.equal((await w.tabs()).projects[0].session, undefined);
  await w.event(note, { 'X-Argent-Console': cid });
  let j = await until(async () => { const x = await w.tabs(); return x.projects[0].session && x; });
  assert.deepEqual(j.projects, [{ tab, project: w.dir, session: 's1', waiting: true }]);
  assert.equal(j.enabled, true);
  assert.equal('handlerSession' in j, false);
  assert.equal(j.tabs.find((x) => x.id === tab).sessionId, 's1');
  const roster = await (await fetch(w.base + '/roster', { headers: w.good })).json();
  assert.equal(roster.find((r) => r.session === 's1').console, true);
  await until(() => events.some((e) => e.event === 'console_bound'));
  assert.deepEqual(events.find((e) => e.event === 'console_bound'), { event: 'console_bound', session: 's1', tab });
  assert.deepEqual(events.find((e) => e.event === 'console_waiting'), { event: 'console_waiting', session: 's1', tab, waiting: true });
  await w.event({ hook_event_name: 'PostToolUse', session_id: 's1', cwd: '/w/a', tool_name: 'Read' }, { 'X-Argent-Console': cid });
  j = await until(async () => { const x = await w.tabs(); return !x.projects[0].waiting && x; });
  assert.equal(j.projects[0].waiting, false);
  await until(() => events.filter((e) => e.event === 'console_waiting').length === 2);
  assert.deepEqual(events.filter((e) => e.event === 'console_waiting')[1], { event: 'console_waiting', session: 's1', tab, waiting: false });
});

test('events bind to a project only by the console id header, never by the cwd basename', async (t) => {
  const w = await startWire(t);
  const [a, b] = mkdirs(w, 'x/app', 'y/app');                  // two projects with the same folder name
  const A = await w.startProject(a);
  const B = await w.startProject(b);
  assert.notEqual(A.tab, B.tab);
  assert.notEqual(A.cid, B.cid);
  await w.event({ hook_event_name: 'UserPromptSubmit', session_id: 'sA', cwd: b, prompt: 'x' }, { 'X-Argent-Console': A.cid });   // A's header, B's folder
  await w.event({ hook_event_name: 'UserPromptSubmit', session_id: 'sB', cwd: a, prompt: 'x' }, { 'X-Argent-Console': B.cid });   // B's header, A's folder
  await w.event({ hook_event_name: 'UserPromptSubmit', session_id: 'sN', cwd: a, prompt: 'x' });                                // no header: same basename, no binding
  const j = await until(async () => { const x = await w.tabs(); return x.projects.filter((p) => p.session).length === 2 && x; });
  assert.equal(j.projects.find((p) => p.tab === A.tab).session, 'sA');
  assert.equal(j.projects.find((p) => p.tab === B.tab).session, 'sB');
  const roster = await (await fetch(w.base + '/roster', { headers: w.good })).json();
  assert.equal(roster.find((r) => r.session === 'sN').console, undefined);
});

test('waiting is tracked per tab: a prompt in one project does not mark another', async (t) => {
  const w = await startWire(t);
  const events = await watchStream(w, t);
  const [a, b] = mkdirs(w, 'a', 'b');
  const A = await w.startProject(a);
  const B = await w.startProject(b);
  await w.event({ hook_event_name: 'UserPromptSubmit', session_id: 'sB', cwd: b, prompt: 'x' }, { 'X-Argent-Console': B.cid });
  await w.event({ hook_event_name: 'Notification', session_id: 'sA', cwd: a, notification_type: 'permission_prompt', message: 'x' }, { 'X-Argent-Console': A.cid });
  const j = await until(async () => { const x = await w.tabs(); return x.projects.find((p) => p.tab === A.tab)?.waiting && x; });
  assert.equal(j.projects.find((p) => p.tab === B.tab).waiting, false);
  assert.ok(events.some((e) => e.event === 'console_waiting' && e.tab === A.tab && e.session === 'sA'));
  assert.ok(!events.some((e) => e.event === 'console_waiting' && e.tab === B.tab));
});

test('shutdown kills ptys and exits', async (t) => {
  const w = await startWire(t);
  await w.startProject();
  const r = await w.req('POST', '/console/shutdown', {});
  assert.equal(r.status, 204);
  assert.equal(await w.exited, 0);
  assert.ok(w.pty().kills >= 1);
});

test('shutdown works even when the console is disabled', async (t) => {
  const w = await startWire(t, { ARGENT_PTY_MODULE: './nope.mjs' });
  assert.equal((await w.req('POST', '/console/action', { action: 'project_start', tab: 'handler-1' })).status, 503);
  assert.equal((await w.req('POST', '/console/shutdown', {})).status, 204);
  assert.equal(await w.exited, 0);
});

test('an expired ticket is refused at the stream route', async (t) => {
  const w = await startWire(t, { ARGENT_TEST: '1', ARGENT_TICKET_TTL_MS: '150' });
  await w.add();
  const { ticket } = await (await w.req('POST', '/console/ticket', { tab: 'handler-1' })).json();
  await sleep(400);
  assert.equal((await fetch(`${w.base}/console/stream?ticket=${ticket}`)).status, 401);
  const fresh = await (await w.req('POST', '/console/ticket', { tab: 'handler-1' })).json();
  const ctl = new AbortController(); t.after(() => ctl.abort());
  assert.equal((await fetch(`${w.base}/console/stream?ticket=${fresh.ticket}`, { signal: ctl.signal })).status, 200);
});

test('tickets are not interchangeable: a console-tab ticket is refused on /stream, a /stream ticket on /console/stream', async (t) => {
  const w = await startWire(t);
  await w.add();
  const tab = await w.req('POST', '/console/ticket', { tab: 'handler-1' });
  const tabTicket = (await tab.json()).ticket;
  assert.equal((await fetch(`${w.base}/stream?ticket=${tabTicket}`)).status, 401, 'a tab ticket does not open /stream');
  const streamTicket = (await (await fetch(`${w.base}/stream/ticket`, { method: 'POST', headers: w.good })).json()).ticket;
  assert.equal((await fetch(`${w.base}/console/stream?ticket=${streamTicket}`)).status, 404, 'a /stream ticket does not open a console tab');
});

test('hook events without a string session do not bind; the tabs view never leaks the console id', async (t) => {
  const w = await startWire(t);
  const { cid } = await w.startProject();
  await w.event({ hook_event_name: 'Stop', cwd: '/w/a' }, { 'X-Argent-Console': cid });
  await sleep(150);
  const j = await w.tabs();
  assert.equal(j.projects[0].session, undefined);
  assert.equal(JSON.stringify(j).includes(cid), false);
});

test('opening a stream attaches only: it never starts a Handler', async (t) => {
  const w = await startWire(t, { ARGENT_HANDLER_AUTOSTART: '1' });
  const tab = await w.add();
  const { ticket } = await (await w.req('POST', '/console/ticket', { tab })).json();
  const ctl = new AbortController(); t.after(() => ctl.abort());
  assert.equal((await fetch(`${w.base}/console/stream?ticket=${ticket}`, { signal: ctl.signal })).status, 200);
  await sleep(200);
  assert.equal(existsSync(w.ptyLog), false, 'nothing was spawned');
  assert.equal((await w.tabs()).tabs.find((x) => x.id === tab).status, 'idle');
});

test('closing a shell ends its stream', async (t) => {
  const w = await startWire(t);
  const opened = await (await w.req('POST', '/console/action', { action: 'shell' })).json();
  const tab = opened.tab.id;
  const { ticket } = await (await w.req('POST', '/console/ticket', { tab })).json();
  const ctl = new AbortController(); t.after(() => ctl.abort());
  const r = await fetch(`${w.base}/console/stream?ticket=${ticket}`, { signal: ctl.signal });
  const reader = r.body.getReader();
  await reader.read();                                  // snapshot
  assert.equal((await w.req('POST', '/console/action', { action: 'close', tab })).status, 200);
  let done = false;
  for (let i = 0; i < 20 && !done; i++) { const x = await reader.read(); done = x.done; }
  assert.ok(done, 'stream ended');
});

/** Open a console stream for a tab and resolve to a function that drains it until it ends. */
async function openStream(w, t, tab) {
  const { ticket } = await (await w.req('POST', '/console/ticket', { tab })).json();
  const ctl = new AbortController(); t.after(() => ctl.abort());
  const r = await fetch(`${w.base}/console/stream?ticket=${ticket}`, { signal: ctl.signal });
  const reader = r.body.getReader();
  await reader.read();                                  // snapshot
  return async () => { for (let i = 0; i < 50; i++) { if ((await reader.read()).done) return true; } return false; };
}

test('stopping or removing a project clears its roster console flag and ends its streams', async (t) => {
  const w = await startWire(t);
  const [a, b] = mkdirs(w, 'a', 'b');
  const A = await w.startProject(a);
  await w.event({ hook_event_name: 'UserPromptSubmit', session_id: 's9', cwd: a, prompt: 'x' }, { 'X-Argent-Console': A.cid });
  const flag = async (s) => (await (await fetch(w.base + '/roster', { headers: w.good })).json()).find((x) => x.session === s)?.console;
  await until(async () => (await flag('s9')) === true);
  const ended = await openStream(w, t, A.tab);
  assert.equal((await w.req('POST', '/console/action', { action: 'project_stop', tab: A.tab })).status, 200);
  assert.ok(await ended(), 'stream ended on stop');
  assert.notEqual(await flag('s9'), true);
  assert.equal((await w.tabs()).projects.find((p) => p.tab === A.tab).session, undefined);
  const B = await w.startProject(b);
  await w.event({ hook_event_name: 'UserPromptSubmit', session_id: 's10', cwd: b, prompt: 'x' }, { 'X-Argent-Console': B.cid });
  await until(async () => (await flag('s10')) === true);
  const endedB = await openStream(w, t, B.tab);
  assert.equal((await w.req('POST', '/console/action', { action: 'project_remove', tab: B.tab })).status, 200);
  assert.ok(await endedB(), 'stream ended on remove');
  assert.notEqual(await flag('s10'), true);
  assert.equal((await w.tabs()).projects.some((p) => p.tab === B.tab), false);
});

test('project actions: add validates the folder, unknown tabs are 400, old actions are gone', async (t) => {
  const w = await startWire(t);
  for (const path of [join(w.dir, 'missing'), 'relative/dir', '\\\\server\\share', 5, undefined, 'C:\\'.padEnd(1100, 'a')]) {
    assert.equal((await w.req('POST', '/console/action', { action: 'project_add', path })).status, 400, String(path));
  }
  const tab = await w.add();
  assert.equal(tab, 'handler-1');
  assert.equal(await w.add(), tab, 'the same folder is the same tab');
  assert.equal((await w.req('POST', '/console/action', { action: 'project_stop', tab: 'handler-9' })).status, 400);
  assert.equal((await w.req('POST', '/console/action', { action: 'project_start', tab: 'handler-9' })).status, 400);
  assert.equal((await w.req('POST', '/console/action', { action: 'project_remove', tab: 'handler-9' })).status, 400);
  assert.equal((await w.req('POST', '/console/action', { action: 'project_stop', tab: 'bad tab!' })).status, 400);
  for (const action of ['start', 'resume', 'restart', 'stop', 'folder']) {
    const r = await w.req('POST', '/console/action', { action, tab, path: w.dir });
    assert.equal(r.status, 400, action);
    assert.deepEqual(await r.json(), { error: 'unknown action' });
  }
});

test('project_start: a fifth Handler is refused; only a uuid reaches --resume', async (t) => {
  const w = await startWire(t);
  const dirs = mkdirs(w, 'p1', 'p2', 'p3', 'p4', 'p5');
  const tabs = [];
  for (const d of dirs) tabs.push(await w.add(d));
  for (const tab of tabs.slice(0, 4)) assert.equal((await w.req('POST', '/console/action', { action: 'project_start', tab })).status, 200);
  const r = await w.req('POST', '/console/action', { action: 'project_start', tab: tabs[4] });
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { error: 'max handlers' });
  await w.req('POST', '/console/action', { action: 'project_stop', tab: tabs[0] });
  const bad = await w.req('POST', '/console/action', { action: 'project_start', tab: tabs[4], resumeSession: '--dangerously-skip-permissions' });
  assert.deepEqual(await bad.json(), { error: 'bad session' });
  const spawned = w.pty().spawns.length;
  const U = '11111111-1111-4111-8111-111111111111';
  assert.equal((await w.req('POST', '/console/action', { action: 'project_start', tab: tabs[4], resumeSession: U })).status, 200);
  await until(() => w.pty().spawns.length === spawned + 1);
  assert.deepEqual(w.pty().spawns.at(-1).args.slice(-2), ['--resume', U]);
});

test('pick_folder is gone: the native dialog action answers unknown action', async (t) => {
  const w = await startWire(t);
  const r = await w.req('POST', '/console/action', { action: 'pick_folder' });
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { error: 'unknown action' });
});

test('GET /console/recent-folders: auth like recents, at most 12 distinct folders, only folder and time, plus appRoot', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'argent-recents-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const base = mkdtempSync(join(tmpdir(), 'argent-recents-dirs-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  mkdirSync(join(root, 'enc'));
  const uid = (n) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
  const hot = join(base, 'hot'); mkdirSync(hot);
  for (let n = 1; n <= 25; n++) writeFileSync(join(root, 'enc', `${uid(n)}.jsonl`), JSON.stringify({ cwd: hot, text: 'PROMPT-TEXT' }) + '\n');   // 25 sessions, one folder
  for (let n = 1; n <= 14; n++) { const d = join(base, `p${n}`); mkdirSync(d); writeFileSync(join(root, 'enc', `${uid(100 + n)}.jsonl`), JSON.stringify({ cwd: d }) + '\n'); }
  writeFileSync(join(root, 'enc', `${uid(999)}.jsonl`), JSON.stringify({ cwd: 'relative/dir' }) + '\n');   // not absolute: dropped
  const w = await startWire(t, { ARGENT_TEST: '1', ARGENT_RECENTS_ROOT: root });
  assert.equal((await w.req('GET', '/console/recent-folders', undefined, { Origin: w.base })).status, 401);
  assert.equal((await w.req('GET', '/console/recent-folders', undefined, { Origin: 'http://evil.example', 'X-Argent-Boss': BOSS })).status, 403);
  const r = await w.req('GET', '/console/recent-folders');
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(Object.keys(j).sort(), ['appRoot', 'folders']);
  assert.equal(j.folders.length, 12);
  for (const x of j.folders) assert.deepEqual(Object.keys(x).sort(), ['folder', 'lastActive']);
  assert.equal(new Set(j.folders.map((x) => x.folder.toLowerCase())).size, 12, 'one entry per folder');
  assert.ok(!JSON.stringify(j).includes('PROMPT-TEXT'));
  assert.equal(j.appRoot.toLowerCase(), fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]+$/, '').toLowerCase());   // the checkout this Wire runs from (its folder name may be anything, e.g. a worktree)
  assert.ok(!/[\\/]$/.test(j.appRoot));
  assert.equal((await w.req('POST', '/console/recent-folders', {})).status, 405);
});

test('GET /console/recents: auth like tabs, at most 20, only the three keys, folders re-checked', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'argent-recents-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const folder = mkdtempSync(join(tmpdir(), 'argent-recents-dir-'));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  mkdirSync(join(root, 'enc'));
  const uid = (n) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
  for (let n = 1; n <= 25; n++) writeFileSync(join(root, 'enc', `${uid(n)}.jsonl`), JSON.stringify({ cwd: folder, text: 'PROMPT-TEXT' }) + '\n');
  writeFileSync(join(root, 'enc', `${uid(99)}.jsonl`), JSON.stringify({ cwd: 'relative/dir' }) + '\n');   // not absolute: dropped
  const w = await startWire(t, { ARGENT_TEST: '1', ARGENT_RECENTS_ROOT: root });
  assert.equal((await w.req('GET', '/console/recents', undefined, { Origin: w.base })).status, 401);
  assert.equal((await w.req('GET', '/console/recents', undefined, { Origin: 'http://evil.example', 'X-Argent-Boss': BOSS })).status, 403);
  const r = await w.req('GET', '/console/recents');
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(Object.keys(j), ['recents']);
  assert.equal(j.recents.length, 20);
  for (const x of j.recents) assert.deepEqual(Object.keys(x).sort(), ['folder', 'lastActive', 'sessionId']);
  assert.ok(j.recents.every((x) => x.folder === folder));
  assert.ok(!JSON.stringify(j).includes('PROMPT-TEXT'));
  assert.equal((await w.req('POST', '/console/recents', {})).status, 405);
});


// ── Accounts launch through the console: a fixed command in an Ops Room tab ──
const stubDir = (t) => { const d = mkdtempSync(join(tmpdir(), 'argent-accstub-')); t.after(() => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); return d; };
const withStub = (t) => ({ ARGENT_TEST: '1', ARGENT_ACCOUNTS_STUB: stubDir(t) });

test('POST /accounts/launch with the console up opens a titled tab running the fixed command (loginApi accepted)', async (t) => {
  const env = withStub(t);
  const w = await startWire(t, env);
  const r = await w.req('POST', '/accounts/launch', { tool: 'claude', action: 'loginApi' });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { started: true, command: 'claude auth login --console', via: 'console', tab: 'shell-1' });
  const tabs = (await w.tabs()).tabs;
  assert.deepEqual(tabs.filter((x) => x.kind === 'shell').map((x) => [x.id, x.title]), [['shell-1', 'Claude login (API)']]);
  const sp = w.pty().spawns.at(-1);
  assert.equal(sp.file, 'C:\\fake\\claude.exe', 'the resolved CLI itself, not a PowerShell -Command');
  assert.deepEqual(sp.args, ['auth', 'login', '--console']);
  assert.ok(!('ARGENT_BOSS_TOKEN' in sp.env), 'the boss token stays out of the tab');
});

test('POST /accounts/launch: bad action refused with no tab; a full terminal answers 409', async (t) => {
  const w = await startWire(t, withStub(t));
  for (const bad of [{ tool: 'claude', action: 'login && calc' }, { tool: 'claude', action: 'loginapi' }, { tool: 'codex', action: '__proto__' }, { tool: 'rm', action: 'login' }]) {
    assert.equal((await w.req('POST', '/accounts/launch', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await w.tabs()).tabs.filter((x) => x.kind === 'shell').length, 0, 'no tab opened');
  for (let i = 0; i < 4; i++) assert.equal((await w.req('POST', '/console/action', { action: 'shell' })).status, 200);
  const r = await w.req('POST', '/accounts/launch', { tool: 'claude', action: 'login' });
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { error: 'max shells', command: 'claude auth login --claudeai' });
  assert.equal((await w.tabs()).tabs.filter((x) => x.kind === 'shell').length, 4);
});

// ---- POST /projects/connect (the `argent` command) ----
test('POST /projects/connect: hook token only, JSON, validated path, dedupes, started flag, max handlers, rate limit', async (t) => {
  const w = await startWire(t, { ARGENT_TEST: '1', ARGENT_CONNECT_RATE: '100' });
  const dirs = [0, 1, 2, 3, 4].map(() => { const d = mkdtempSync(join(tmpdir(), 'argent-connect-')); t.after(() => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); return d; });
  const hook = { 'Content-Type': 'application/json', 'X-Argent-Token': HOOK_TOKEN };
  const post = (body, headers = hook) => fetch(`${w.base}/projects/connect`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

  assert.equal((await post({ path: dirs[0] }, { 'Content-Type': 'application/json' })).status, 401, 'no token');
  assert.equal((await post({ path: dirs[0] }, { 'Content-Type': 'application/json', 'X-Argent-Token': 'wrong' })).status, 401, 'bad token');
  assert.equal((await post({ path: dirs[0] }, { 'Content-Type': 'application/json', 'X-Argent-Boss': BOSS, Origin: w.base })).status, 401, 'the boss token is not enough');
  assert.equal((await post({ path: dirs[0] }, { ...hook, Origin: 'http://evil.example' })).status, 403, 'a browser origin is refused');
  assert.equal((await post({ path: dirs[0] }, { ...hook, 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post('not json')).status, 400);
  assert.equal((await post({ path: 5 })).status, 400);
  assert.equal((await post({})).status, 400);
  assert.equal((await post({ path: 'relative/dir' })).status, 400);
  assert.equal((await post({ path: join(dirs[0], 'nope') })).status, 400);
  assert.equal((await post({ path: '\\\\server\\share' })).status, 400);
  assert.equal((await w.tabs()).tabs.length, 0, 'nothing was added by the refused calls');
  assert.equal(await withHost(w.port, 'POST', '/projects/connect', 'evil.example', hook), 421);

  const r = await post({ path: dirs[0] });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true); assert.equal(j.started, true); assert.match(j.tab.id, /^handler-\d+$/);
  await until(() => existsSync(w.ptyLog) && w.pty().spawns.length === 1);
  const again = await (await post({ path: dirs[0] })).json();
  assert.deepEqual(again, { ok: true, tab: { id: j.tab.id }, started: false }, 'same folder: same tab, not started twice');
  assert.equal(w.pty().spawns.length, 1);
  const tabs = (await w.tabs()).tabs.filter((x) => x.kind === 'handler');
  assert.equal(tabs.length, 1); assert.equal(tabs[0].status, 'running');

  for (const d of dirs.slice(1, 4)) assert.equal((await post({ path: d })).status, 200);
  const full = await post({ path: dirs[4] });
  assert.equal(full.status, 400);
  assert.equal((await full.json()).error, 'max handlers');
});

test('POST /projects/connect: a failed start leaves no new saved tab; a pre-existing project stays', async (t) => {
  const w = await startWire(t, { ARGENT_TEST: '1', ARGENT_CONNECT_RATE: '100' });
  const dirs = [0, 1, 2, 3, 4].map(() => { const d = mkdtempSync(join(tmpdir(), 'argent-connect-')); t.after(() => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); return d; });
  const hook = { 'Content-Type': 'application/json', 'X-Argent-Token': HOOK_TOKEN };
  const post = (p) => fetch(`${w.base}/projects/connect`, { method: 'POST', headers: hook, body: JSON.stringify({ path: p }) });
  for (const d of dirs.slice(0, 4)) assert.equal((await post(d)).status, 200);
  const existing = await w.add(dirs[4]);          // added by the page, not running (cap reached)
  const full = await post(dirs[4]);
  assert.equal(full.status, 400);
  assert.equal((await full.json()).error, 'max handlers');
  assert.ok((await w.tabs()).tabs.some((x) => x.id === existing), 'a project that already existed is kept');
  const extra = mkdtempSync(join(tmpdir(), 'argent-connect-')); t.after(() => rmSync(extra, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const n = (await w.tabs()).tabs.filter((x) => x.kind === 'handler').length;
  assert.equal((await post(extra)).status, 400);
  assert.equal((await w.tabs()).tabs.filter((x) => x.kind === 'handler').length, n, 'the tab this call added is removed');
  const saved = JSON.parse(readFileSync(join(w.dir, 'state.json'), 'utf8'));
  assert.ok(!saved.projects.some((p) => p.cwd === extra), 'and it is not left in the state file');
});

test('POST /projects/connect: rate limited per minute (after the token check)', async (t) => {
  const d = mkdtempSync(join(tmpdir(), 'argent-connect-')); t.after(() => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const w = await startWire(t, { ARGENT_TEST: '1', ARGENT_CONNECT_RATE: '3' });
  const hook = { 'Content-Type': 'application/json', 'X-Argent-Token': HOOK_TOKEN };
  const post = (headers) => fetch(`${w.base}/projects/connect`, { method: 'POST', headers, body: JSON.stringify({ path: d }) });
  for (let i = 0; i < 5; i++) assert.equal((await post({ 'Content-Type': 'application/json' })).status, 401, 'an unauthenticated flood never uses up the budget');
  for (let i = 0; i < 3; i++) assert.equal((await post(hook)).status, 200);
  assert.equal((await post(hook)).status, 429);
});

test('POST /projects/connect: claude not found is reported, console off answers 503', async (t) => {
  const d = mkdtempSync(join(tmpdir(), 'argent-connect-')); t.after(() => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const hook = { 'Content-Type': 'application/json', 'X-Argent-Token': HOOK_TOKEN };
  const w = await startWire(t, { ARGENT_TEST: '1', ARGENT_WHERE_CLAUDE: 'C:\\nothing\\readme.txt' });
  const r = await fetch(`${w.base}/projects/connect`, { method: 'POST', headers: hook, body: JSON.stringify({ path: d }) });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, 'claude not found');
  const off = await startWire(t, { ARGENT_CONSOLE: '0' });
  assert.equal((await fetch(`${off.base}/projects/connect`, { method: 'POST', headers: hook, body: JSON.stringify({ path: d }) })).status, 503);
});
