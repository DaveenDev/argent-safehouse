// M-009 / ARG-038: /stream and /roster need the boss token, the Clearance hook fails closed, and it also guards file writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../wire/server.mjs', import.meta.url));
const HOOK = fileURLToPath(new URL('../hooks/clearance.mjs', import.meta.url));
const HOOK_TOKEN = 'hook-token-test', BOSS = 'boss-token-test';
let nextPort = 20000 + Math.floor(Math.random() * 1000);

// ── the Clearance hook fails closed ─────────────────────────────────────────
const runHook = (input, hook = HOOK) => spawnSync(process.execPath, [hook], { input, encoding: 'utf8' });

test('clearance hook: empty, unparseable and non-object input exit 2 (fail closed)', () => {
  for (const bad of ['', '   ', '{not json', 'null', '[]', '5']) {
    const r = runHook(bad);
    assert.equal(r.status, 2, `input ${JSON.stringify(bad)} must be blocked`);
    assert.match(r.stderr, /CLEARANCE DENIED/);
  }
});

test('clearance hook: a missing rules file exits 2, not 1', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'argent-hook-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(HOOK, join(dir, 'clearance.mjs'));            // no clearance-rules.mjs next to it
  const r = runHook(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } }), join(dir, 'clearance.mjs'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /rules could not be loaded/);
});

test('clearance hook: a normal command is allowed, a risky one and a to-do write are blocked', () => {
  assert.equal(runHook(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git status' } })).status, 0);
  assert.equal(runHook(JSON.stringify({ tool_name: 'Write', tool_input: { file_path: '/app/src/x.mjs', content: 'x' } })).status, 0);
  assert.equal(runHook(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'rm -rf /x' } })).status, 2);
  for (const tool of ['Write', 'Edit', 'MultiEdit']) {
    const r = runHook(JSON.stringify({ tool_name: tool, tool_input: { file_path: 'C:\\app\\handler-todo.json', content: '{}' } }));
    assert.equal(r.status, 2, `${tool} to the to-do file is blocked`);
    assert.match(r.stderr, /to-do list/);
  }
});

test('clearance hook: a check() that throws exits 2 (fail closed)', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'argent-hook-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(HOOK, join(dir, 'clearance.mjs'));
  writeFileSync(join(dir, 'clearance-rules.mjs'), 'export const check = () => { throw new Error("boom"); };\nexport const checkPath = () => null;\n');
  const r = runHook(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } }), join(dir, 'clearance.mjs'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /check failed/);
});

// ── /stream and /roster are boss-only; /news stays public ───────────────────
async function startWire(t, extraEnv = {}) {
  const port = nextPort++;
  const logs = mkdtempSync(join(tmpdir(), 'argent-sec-'));
  mkdirSync(logs, { recursive: true });
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ARGENT_PORT: String(port), ARGENT_TOKEN: HOOK_TOKEN, ARGENT_BOSS_TOKEN: BOSS, ARGENT_NEWS: '0', ARGENT_LOGS: logs + '/', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill(); rmSync(logs, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await new Promise((res, rej) => {
    child.stdout.on('data', (d) => { if (String(d).includes('live')) res(); });
    child.on('exit', () => rej(new Error('wire exited')));
    setTimeout(() => rej(new Error('wire did not start')), 15000).unref();
  });
  const base = `http://127.0.0.1:${port}`;
  return { base, good: { Origin: base, 'X-Argent-Boss': BOSS } };
}

test('/roster and /stream: 403 without Origin, 401 with a wrong token, 200 with both; /news stays public', async (t) => {
  const w = await startWire(t);
  for (const path of ['/roster', '/stream']) {
    assert.equal((await fetch(w.base + path)).status, 403, `${path} without Origin or token`);
    assert.equal((await fetch(w.base + path, { headers: { 'X-Argent-Boss': BOSS } })).status, 403, `${path} with a token but no Origin`);
    assert.equal((await fetch(w.base + path, { headers: { Origin: 'http://evil.example', 'X-Argent-Boss': BOSS } })).status, 403, `${path} foreign Origin`);
    assert.equal((await fetch(w.base + path, { headers: { Origin: w.base } })).status, 401, `${path} Origin but no token`);
    assert.equal((await fetch(w.base + path, { headers: { Origin: w.base, 'X-Argent-Boss': 'nope' } })).status, 401, `${path} wrong token`);
  }
  assert.equal((await fetch(w.base + '/roster', { headers: w.good })).status, 200);
  const ctl = new AbortController(); t.after(() => ctl.abort());
  const s = await fetch(w.base + '/stream', { headers: w.good, signal: ctl.signal });
  assert.equal(s.status, 200);
  assert.match(s.headers.get('content-type'), /text\/event-stream/);
  ctl.abort();
  assert.equal((await fetch(w.base + '/news')).status, 200, '/news is public (Host check only)');
});

test('/stream ticket: POST /stream/ticket needs Origin and token; a ticket opens /stream once', async (t) => {
  const w = await startWire(t);
  const post = (headers) => fetch(w.base + '/stream/ticket', { method: 'POST', headers });
  assert.equal((await post({})).status, 403);
  assert.equal((await post({ Origin: w.base })).status, 401);
  assert.equal((await fetch(w.base + '/stream/ticket', { headers: w.good })).status, 404, 'GET gives no ticket');
  const r = await post(w.good);
  assert.equal(r.status, 200);
  const { ticket } = await r.json();
  assert.match(ticket, /^[0-9a-f]{32}$/);
  assert.equal((await fetch(`${w.base}/stream?ticket=nope`)).status, 401, 'a made-up ticket');
  const ctl = new AbortController(); t.after(() => ctl.abort());
  const s = await fetch(`${w.base}/stream?ticket=${ticket}`, { signal: ctl.signal });
  assert.equal(s.status, 200, 'the ticket is the credential (EventSource sends no headers)');
  ctl.abort();
  assert.equal((await fetch(`${w.base}/stream?ticket=${ticket}`)).status, 401, 'one use only');
});

test('an expired /stream ticket is refused', async (t) => {
  const w = await startWire(t, { ARGENT_TEST: '1', ARGENT_TICKET_TTL_MS: '150' });
  const issued = await fetch(w.base + '/stream/ticket', { method: 'POST', headers: w.good });
  assert.equal(issued.status, 200, 'the ticket POST succeeds');
  const { ticket } = await issued.json();
  await new Promise((r) => setTimeout(r, 400));
  assert.equal((await fetch(`${w.base}/stream?ticket=${ticket}`)).status, 401);
});
