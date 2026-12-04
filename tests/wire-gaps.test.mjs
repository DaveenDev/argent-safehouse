// M-022 / ARG-051: Wire backend gaps. Gap 1 (/stream snapshot reports), gap 7 (briefing Telegram opt-in), gap 9 (async where).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWhereCache } from '../wire/console.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SERVER = join(ROOT, 'wire', 'server.mjs');
const HOOK = 'hook-token-gaps', BOSS = 'boss-token-gaps';
let nextPort = 21000 + Math.floor(Math.random() * 1000);   // never 7717

async function startWire(t) {
  const port = nextPort++;
  const dir = mkdtempSync(join(tmpdir(), 'argent-gaps-'));
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ARGENT_PORT: String(port), ARGENT_TOKEN: HOOK, ARGENT_BOSS_TOKEN: BOSS, ARGENT_NEWS: '0', ARGENT_TEST: '1',
      ARGENT_LOGS: dir + '/logs/', ARGENT_CONSOLE: '0', ARGENT_HANDLER_AUTOSTART: '0', ARGENT_CONSOLE_STATE: join(dir, 'state.json') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await new Promise((res, rej) => {
    child.stdout.on('data', (d) => { if (String(d).includes('live')) res(); });
    child.on('exit', () => rej(new Error('wire exited')));
    setTimeout(() => rej(new Error('wire did not start')), 15000).unref();
  });
  const base = `http://127.0.0.1:${port}`;
  return { base, dir, good: { Origin: base, 'X-Argent-Boss': BOSS } };
}

/** First SSE frame of /stream: { status, snapshot }. */
async function firstSnapshot(w, headers) {
  const ctl = new AbortController();
  try {
    const r = await fetch(w.base + '/stream', { headers, signal: ctl.signal });
    if (r.status !== 200) return { status: r.status };
    let buf = '';
    const dec = new TextDecoder();
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      const m = /event: snapshot\ndata: (.*)\n\n/.exec(buf);
      if (m) return { status: 200, snapshot: JSON.parse(m[1]) };
    }
    return { status: 200 };
  } finally { ctl.abort(); }
}

// ---- gap 1 ----
test('gap 1: the /stream snapshot carries the operative report to the boss page only; the dead drop never gets it', async (t) => {
  const w = await startWire(t);
  const post = (body) => fetch(w.base + '/events', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Argent-Token': HOOK }, body: JSON.stringify(body) });
  assert.equal((await post({ hook_event_name: 'PostToolUse', session_id: 's1', agent_id: 'a1', tool_name: 'SubagentHandback', tool_input: { message: 'REAL report\nRisk: flaky' } })).status, 204);
  assert.equal((await post({ hook_event_name: 'SubagentStop', session_id: 's1', agent_id: 'a1' })).status, 204);
  await new Promise((r) => setTimeout(r, 300));

  const ok = await firstSnapshot(w, w.good);
  assert.equal(ok.status, 200);
  const stop = ok.snapshot.events.find((e) => e.event === 'SubagentStop');
  assert.equal(stop?.report, 'REAL report\nRisk: flaky', 'the boss page rebuilds its issues and Tactical reports from this');

  assert.equal((await firstSnapshot(w, { Origin: w.base })).status, 401, 'no boss token: no snapshot');
  assert.equal((await firstSnapshot(w, { 'X-Argent-Boss': BOSS, Origin: 'http://evil.example' })).status, 403, 'foreign origin: no snapshot');

  const logs = join(w.dir, 'logs');
  const text = existsSync(logs) ? (await import('node:fs')).readdirSync(logs).map((f) => readFileSync(join(logs, f), 'utf8')).join('\n') : '';
  assert.ok(!text.includes('REAL report'), 'reports stay in memory, never in the logs');
});

// ---- gap 9 ----
test('gap 9: the request path no longer calls a synchronous where', () => {
  const src = readFileSync(SERVER, 'utf8');
  assert.ok(!/execFileSync/.test(src), 'wire/server.mjs has no execFileSync');
  assert.match(src, /createWhereCache/);
});

test('gap 9: where() answers at once from the cache and never waits on the lookup', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const calls = [];
  const c = createWhereCache({ run: async (n) => { calls.push(n); await gate; return `C:\\bin\\${n}.exe\r\n`; } });
  assert.equal(c.where('claude'), '', 'unknown name: not found yet, and no wait');
  assert.equal(c.where('claude'), '');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, ['claude'], 'one lookup per name at a time');
  release();
  await c.warm(['claude']);
  assert.equal(c.where('claude'), 'C:\\bin\\claude.exe\r\n');
});

test('gap 9: warm fills the cache, a stale entry is refreshed in the background, a miss is retried sooner and a failed lookup is a miss', async () => {
  let t = 0, out = 'a\n', fail = false, n = 0;
  const c = createWhereCache({ run: async () => { n++; if (fail) throw new Error('boom'); return out; }, ttl: 1000, missTtl: 100, now: () => t });
  await c.warm(['x']);
  assert.equal(c.where('x'), 'a\n');
  assert.equal(n, 1, 'fresh: no new lookup');
  out = 'b\n'; t = 1500;
  assert.equal(c.where('x'), 'a\n', 'stale: the old value now');
  await c.warm([]); await new Promise((r) => setImmediate(r));
  assert.equal(c.where('x'), 'b\n', 'and the new one after the refresh');
  fail = true; t = 3000;
  c.where('x'); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(c.where('x'), '', 'a failed lookup caches as not found');
  const before = n; t = 3050; c.where('x');
  assert.equal(n, before, 'a miss is not retried inside missTtl');
  fail = false; out = 'c\n'; t = 3300; c.where('x');
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(c.where('x'), 'c\n', 'a miss is retried after missTtl');
});

// ---- gap 7 ----
/** Run a copy of bin/briefing.sh with a fake claude and curl on PATH. Returns whether curl was called. */
function runBriefing(t, { args = [], flag = false, env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'argent-brief-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  mkdirSync(join(dir, 'bin')); mkdirSync(join(dir, 'fakebin'));
  writeFileSync(join(dir, 'bin', 'briefing.sh'), readFileSync(join(ROOT, 'bin', 'briefing.sh'), 'utf8').replace(/\r\n/g, '\n'));
  writeFileSync(join(dir, 'fakebin', 'claude'), '#!/usr/bin/env bash\necho "fake briefing"\n', { mode: 0o755 });
  // curl is a shell function loaded through BASH_ENV: a function beats any real curl on PATH, so no network call can happen
  const envFile = join(dir, 'fake-env.sh').replace(/\\/g, '/');
  writeFileSync(envFile, 'curl() { cat > /dev/null; echo called >> "' + join(dir, 'curl.log').replace(/\\/g, '/') + '"; }\n');
  if (flag) writeFileSync(join(dir, '.argent-briefing-telegram'), '');
  const r = spawnSync(BASH, [join(dir, 'bin', 'briefing.sh').replace(/\\/g, '/'), ...args], {
    encoding: 'utf8', cwd: dir,
    env: { ...process.env, [PATHKEY]: join(dir, 'fakebin') + delimiter + process.env[PATHKEY], BASH_ENV: envFile, TG_BOT_TOKEN: '123456:ABC_def-1', TG_CHAT_ID: '42', ...env },
  });
  return { r, called: existsSync(join(dir, 'curl.log')) };
}
const PATHKEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';   // Windows spells it Path
const BASH = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : 'bash';
const haveBash = existsSync(BASH) || process.platform !== 'win32';

test('gap 7: the Telegram env vars alone do not send', { skip: !haveBash }, (t) => {
  const { r, called } = runBriefing(t);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /fake briefing/);
  assert.equal(called, false);
});

test('gap 7: the --telegram argument opts in', { skip: !haveBash }, (t) => {
  const { r, called } = runBriefing(t, { args: ['--telegram'] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(called, true);
});

test('gap 7: the flag file opts in', { skip: !haveBash }, (t) => {
  assert.equal(runBriefing(t, { flag: true }).called, true);
});

test('gap 7: the opt-in without the env vars still sends nothing', { skip: !haveBash }, (t) => {
  assert.equal(runBriefing(t, { args: ['--telegram'], env: { TG_CHAT_ID: '' } }).called, false);
});
