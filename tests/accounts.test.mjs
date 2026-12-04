import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAccounts, maskEmail, claudeAllowList, codexMethod, LAUNCH } from '../wire/accounts.mjs';
import { barView, formatIn, formatAgo, cardView, methodLine, connectOptions, tabEndNote, statusArrived, settleDelay, stillNote, SETTLE_DELAYS,
  EXTERNAL_DELAYS, WATCH_MS, desktopBridge, externalFallback, lostLogin, lostNote } from '../ops-room/accounts-ui.js';

const SERVER = fileURLToPath(new URL('../wire/server.mjs', import.meta.url));
const STATUSLINE = fileURLToPath(new URL('../hooks/statusline.mjs', import.meta.url));
const HOOK_TOKEN = 'hook-token-acc', BOSS = 'boss-token-acc';
const SECRET = 'sk-ant-PLANTED-SECRET-0123456789';

const tmp = (t) => { const d = mkdtempSync(join(tmpdir(), 'argent-acc-')); t.after(() => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); return d; };
const jl = (...rows) => rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';
const asst = (ts, model, usage, extra = {}) => ({ type: 'assistant', timestamp: new Date(ts).toISOString(), message: { model, usage, content: [{ type: 'text', text: 'hello' }], ...extra } });
const U = (i, o, cr = 0, cc = 0) => ({ input_tokens: i, output_tokens: o, cache_read_input_tokens: cr, cache_creation_input_tokens: cc });
const NOW = new Date(2026, 10, 18, 15, 0, 0).getTime();   // local 3 pm
const H = 3_600_000;

function fakeAccounts(over = {}) {
  const a = createAccounts({
    home: over.home ?? tmpdir(), now: () => NOW, platform: over.platform ?? 'win32',
    run: over.run ?? (async () => ({ found: false })),
  });
  return { a };
}

test('claude status keeps only allow-listed fields and masks the email', async () => {
  const raw = {
    loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max', planTier: 'max_5x',
    loginExpiresAt: '2026-12-01T00:00:00Z', email: 'alice@example.com', orgId: 'org-123', orgName: 'Secret Org', configDir: 'C:/Users/user', apiKey: SECRET,
  };
  const { a } = fakeAccounts({ run: async (cmd, args) => { assert.deepEqual([cmd, args], ['claude', ['auth', 'status', '--json']]); return { found: true, code: 0, stdout: JSON.stringify(raw) }; } });
  const s = await a.claudeStatus();
  assert.equal(s.email, 'al•••@example.com');
  assert.equal(s.loggedIn, true);
  assert.equal(s.subscriptionType, 'max');
  const text = JSON.stringify(s);
  for (const bad of ['org-123', 'Secret Org', 'C:/Users', SECRET, 'alice@']) assert.ok(!text.includes(bad), `${bad} must not leak`);
  assert.deepEqual(Object.keys(claudeAllowList(raw)).sort(), ['apiProvider', 'authMethod', 'email', 'loggedIn', 'loginExpiresAt', 'planTier', 'subscriptionType']);
  assert.equal(maskEmail('not-an-email'), undefined);
});

test('maskEmail: a longer hint, at most 5 characters and never more than half the name', () => {
  assert.equal(maskEmail('alexjohnson@example.com'), 'alex•••n@example.com');
  assert.equal(maskEmail('janedoe@example.org'), 'jan•••@example.org');
  assert.equal(maskEmail('abcde@x.io'), 'ab•••@x.io');
  assert.equal(maskEmail('ab@x.io'), 'a•••@x.io');
  assert.equal(maskEmail('a@x.io'), '•••@x.io', 'a one-character name is hidden');
  assert.equal(maskEmail('  Bob.Smith@corp.com '), 'Bob•••h@corp.com');
  for (let n = 1; n <= 30; n++) {
    const shown = maskEmail('z'.repeat(n) + '@x.io').split('@')[0].replace('•••', '').length;
    assert.ok(shown <= Math.floor(n / 2) && shown <= 5, `length ${n}: ${shown} shown`);
  }
  for (const bad of [undefined, null, '', '@x.io', 'a@', 'a b@x.io', 'a@b@c']) assert.equal(maskEmail(bad), undefined, String(bad));
  const long = maskEmail('x'.repeat(200) + '@' + '😀'.repeat(200) + '.com');
  assert.ok(long.endsWith('…'), 'a long domain is cut with an ellipsis');
  assert.equal([...long.split('@')[1]].length, 60);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(long), 'no split surrogate pair');
});

test('accounts.mjs cannot open a process outside the Ops Room terminal', () => {
  const src = readFileSync(fileURLToPath(new URL('../wire/accounts.mjs', import.meta.url)), 'utf8');
  // execFile stays: it runs the hidden status commands (windowsHide: true, 5 s timeout). Nothing may open a window.
  assert.ok(!/\bspawn\b|['"]start['"]|detached|windowsHide:\s*false|cmd\.exe/.test(src), 'no spawn, start, detached, visible window or cmd.exe in accounts.mjs');
});

test('status is cached for 8 s, missing CLIs report installed:false', async () => {
  let calls = 0;
  const { a } = fakeAccounts({ run: async () => { calls++; return { found: true, code: 0, stdout: '{"loggedIn":false}' }; } });
  await a.claudeStatus(); await a.claudeStatus();
  assert.equal(calls, 1);
  await a.claudeStatus(true);
  assert.equal(calls, 2);
  const none = fakeAccounts();
  assert.deepEqual(await none.a.claudeStatus(), { installed: false });
  assert.deepEqual(await none.a.codexStatus(), { installed: false });
});

test('codex status is a boolean plus a method word; raw output is never echoed', async () => {
  const { a } = fakeAccounts({ run: async () => ({ found: true, code: 0, stdout: `Logged in using ChatGPT. token ${SECRET}` }) });
  const s = await a.codexStatus();
  assert.deepEqual(s, { installed: true, loggedIn: true, method: 'ChatGPT' });
  assert.ok(!JSON.stringify(s).includes(SECRET));
  const out = fakeAccounts({ run: async () => ({ found: true, code: 1, stdout: 'Not logged in' }) });
  assert.deepEqual(await out.a.codexStatus(), { installed: true, loggedIn: false });
  assert.equal(codexMethod('Logged in with an API key'), 'API key');
  assert.equal(codexMethod('???'), undefined);
});

test('launch: fixed argv from the table, unknown tool/action refused, no terminal = no console (never an external window)', () => {
  const { a } = fakeAccounts();
  assert.deepEqual(a.launch('claude', 'login'), { error: 'no console', command: 'claude auth login --claudeai' });
  assert.deepEqual(a.launch('claude', 'logout'), { error: 'no console', command: 'claude auth logout' });
  assert.deepEqual(a.launch('codex', 'loginApi'), { error: 'no console', command: 'codex login --with-api-key' });
  for (const [tool, action] of [['rm', 'login'], ['claude', 'delete'], ['claude', 'login && calc'], ['__proto__', 'login'], ['claude', 'constructor'], [undefined, 'login'], ['claude', 5], ['claude', 'loginapi']]) {
    assert.equal(a.launch(tool, action).error, 'bad tool or action', `${tool} ${action}`);
  }
  const lin = fakeAccounts({ platform: 'linux' });
  assert.deepEqual(lin.a.launch('claude', 'login'), { error: 'no console', command: 'claude auth login --claudeai' });
  assert.deepEqual(LAUNCH.claude.logout, ['claude', 'auth', 'logout']);
  assert.deepEqual(LAUNCH.claude.loginApi, ['claude', 'auth', 'login', '--console']);
  assert.deepEqual(LAUNCH.codex.login, ['codex', 'login']);
  assert.ok(Object.isFrozen(LAUNCH) && Object.isFrozen(LAUNCH.claude) && Object.isFrozen(LAUNCH.claude.loginApi));
});

test('launch with openTask: runs in the terminal tab, max shells, console errors never open the window', () => {
  const calls = [];
  const { a } = fakeAccounts();
  const ok = (spec) => { calls.push(spec); return { id: 'shell-7', kind: 'shell', title: spec.title }; };
  assert.deepEqual(a.launch('claude', 'login', ok), { started: true, command: 'claude auth login --claudeai', via: 'console', tab: 'shell-7' });
  assert.deepEqual(calls[0], { title: 'Claude login', command: 'claude auth login --claudeai', argv: ['claude', 'auth', 'login', '--claudeai'], reuse: true });
  assert.deepEqual(a.launch('claude', 'login', () => ({ id: 'shell-7', reused: true })), { started: true, command: 'claude auth login --claudeai', via: 'console', tab: 'shell-7', reused: true });
  calls.length = 1;
  a.launch('claude', 'loginApi', ok); a.launch('codex', 'logout', ok); a.launch('codex', 'loginApi', ok);
  assert.deepEqual(calls.slice(1).map((c) => [c.title, c.command]), [
    ['Claude login (API)', 'claude auth login --console'], ['Codex logout', 'codex logout'], ['Codex login (API)', 'codex login --with-api-key'],
  ]);
  // a bad tool or action never reaches openTask
  assert.equal(a.launch('claude', 'rm -rf', ok).error, 'bad tool or action');
  assert.equal(calls.length, 4);
  // the terminal is full: say so
  assert.deepEqual(a.launch('codex', 'login', () => ({ error: 'max shells' })), { error: 'max shells', command: 'codex login' });
  // any other console error (or a throw): an error with the command to copy
  assert.deepEqual(a.launch('codex', 'login', () => ({ error: 'spawn failed: x' })), { error: 'console failed', command: 'codex login' });
  assert.deepEqual(a.launch('codex', 'logout', () => { throw new Error('boom'); }), { error: 'console failed', command: 'codex logout' });
  // no console at all: an error with the command to copy, on every platform; the terminal worked: fine on any platform
  assert.deepEqual(a.launch('codex', 'login'), { error: 'no console', command: 'codex login' });
  const lin = fakeAccounts({ platform: 'linux' });
  assert.deepEqual(lin.a.launch('claude', 'login', () => ({ error: 'x' })), { error: 'console failed', command: 'claude auth login --claudeai' });
  assert.equal(lin.a.launch('claude', 'login', ok).via, 'console');
});

test('connectOptions: two choices only when the CLI is installed and not logged in', () => {
  const claude = connectOptions('claude', { installed: true, loggedIn: false });
  assert.deepEqual(claude.map((o) => [o.action, o.label, o.hint]), [
    ['login', 'Use my subscription', 'Pro or Max plan'], ['loginApi', 'Use API credits', 'Anthropic Console, pay per use'],
  ]);
  assert.deepEqual(connectOptions('codex', { installed: true }).map((o) => [o.action, o.hint]), [
    ['login', 'ChatGPT plan'], ['loginApi', 'OpenAI API key, paste it in the terminal'],
  ], 'unknown state counts as not connected');
  assert.deepEqual(connectOptions('claude', { installed: true, loggedIn: true }), []);
  assert.deepEqual(connectOptions('claude', { installed: false }), []);
  assert.deepEqual(connectOptions('claude', null), []);
  assert.deepEqual(connectOptions('rm', { installed: true, loggedIn: false }), []);
  for (const o of claude) assert.ok(Object.hasOwn(LAUNCH.claude, o.action), 'every choice is a launchable action');
  assert.equal(cardView('claude', { installed: true, loggedIn: false }).dot, 'out');
});

test('tabEndNote and the CLI-not-found fallback', () => {
  assert.equal(tabEndNote('login', { code: 0 }), 'Login finished');
  assert.equal(tabEndNote('loginApi', { code: 2 }), 'Login failed (code 2)');
  assert.equal(tabEndNote('logout', { code: 0 }), 'Logout finished');
  assert.equal(tabEndNote('logout', { code: 1 }), 'Logout failed (code 1)');
  assert.equal(tabEndNote('login', {}), 'Login failed');
  assert.equal(tabEndNote('login', { closed: true }), 'Login tab closed, checking the status');
  const { a } = fakeAccounts();
  assert.deepEqual(a.launch('codex', 'login', () => ({ error: 'cli not found' })), { error: 'console failed', command: 'codex login' }, 'no CLI on PATH: an error with the command');
});

test('statusArrived, settleDelay and stillNote: the quick-check helpers', () => {
  assert.equal(statusArrived('logout', { loggedIn: false }), true);
  assert.equal(statusArrived('logout', { loggedIn: true }), false);
  for (const a of ['login', 'loginApi']) {
    assert.equal(statusArrived(a, { loggedIn: true }), true);
    assert.equal(statusArrived(a, { loggedIn: false }), false);
  }
  for (const d of [null, undefined, {}, { installed: false }, { loggedIn: 'yes' }]) {
    assert.equal(statusArrived('login', d), false);
    assert.equal(statusArrived('logout', d), false);
  }
  assert.deepEqual([...SETTLE_DELAYS], [1000, 2000, 4000, 6000, 8000, 10_000, 10_000, 10_000]);
  assert.equal(SETTLE_DELAYS.length, 8);
  assert.equal(settleDelay(0), 1000);
  assert.equal(settleDelay(5), 10_000);
  assert.equal(settleDelay(7), 10_000);
  assert.equal(settleDelay(8), null);
  assert.equal(settleDelay(-1), null);
  assert.equal(settleDelay(1.5), null);
  assert.equal(stillNote({ loggedIn: true }), 'The CLI still reports Logged in. Press Refresh to check again.');
  assert.equal(stillNote({ loggedIn: false }), 'The CLI still reports Logged out. Press Refresh to check again.');
  assert.match(stillNote(null), /unknown/);
});

test('a forced refresh bypasses the cache and never reuses an older in-flight run', async () => {
  let calls = 0, clock = NOW, gate = null;
  let state = '{"loggedIn":true}';
  const a = createAccounts({ home: tmpdir(), now: () => clock, run: async () => {
    calls++;
    const out = state;                                    // the CLI's answer at the moment the run reads it
    if (gate) await gate;
    return { found: true, code: 0, stdout: out };
  } });
  assert.equal((await a.claudeStatus()).loggedIn, true);
  state = '{"loggedIn":false}'; clock += 2000;            // logged out; the cache is still warm
  assert.equal((await a.claudeStatus()).loggedIn, true, 'a plain read still serves the cache');
  assert.equal((await a.claudeStatus(true)).loggedIn, false, 'forced: bypasses the cache');
  assert.equal(calls, 2);
  // an older run in flight (started before the change) is not reused by a forced call
  clock += 20_000;
  let release; gate = new Promise((r) => { release = r; });
  state = '{"loggedIn":false}';
  const old = a.claudeStatus();                           // starts, reads "false" ... then the user logs in
  await new Promise((r) => setImmediate(r));
  state = '{"loggedIn":true}';
  const forced = a.claudeStatus(true);                    // must start its own run after the old one
  const forced2 = a.claudeStatus(true);                   // within the 1 s guard: shares the fresh run
  gate = null; release();
  assert.equal((await old).loggedIn, false);
  assert.equal((await forced).loggedIn, true);
  assert.equal(await forced2, await forced);
  assert.equal(calls, 4, 'old run plus exactly one fresh run');
  // the guard lapses after 1 s: the next forced call runs again
  clock += 1500; await a.claudeStatus(true);
  assert.equal(calls, 5);
  // a plain read right after sees the fresh result, not an older one
  assert.equal((await a.claudeStatus()).loggedIn, true);
  assert.equal(calls, 5);
});

test('claude rate limits: numbers only', () => {
  const { a } = fakeAccounts();
  assert.equal(a.setClaudeLimits({ five_hour: { used_percentage: '40', resets_at: 'soon' }, seven_day: null }), false);
  assert.equal(a.setClaudeLimits({ five_hour: { used_percentage: 42, resets_at: 1800000000, note: SECRET }, seven_day: { used_percentage: 'x' } }), true);
});

test('token windows (5 h / today / 7 d) on fixture transcripts, no text kept', async (t) => {
  const home = tmp(t);
  const dir = join(home, '.claude', 'projects', 'proj-a');
  mkdirSync(dir, { recursive: true });
  const f1 = join(dir, 's1.jsonl');
  writeFileSync(f1, jl(
    asst(NOW - 1 * H, 'opus', U(100, 10, 1000, 5), { content: [{ type: 'text', text: `the key is ${SECRET}` }] }),
    asst(NOW - 4 * H, 'opus', U(200, 20)),
    asst(NOW - 6 * H, 'sonnet', U(300, 30)),                 // before 5 h window, after local midnight (3 pm now, 9 am)
    asst(NOW - 20 * H, 'sonnet', U(400, 40)),                // yesterday
    asst(NOW - 8 * 86_400_000, 'haiku', U(9999, 9999)),      // older than 7 d
    { type: 'user', timestamp: new Date(NOW).toISOString(), message: { role: 'user', content: SECRET, usage: U(7777, 7777) } },
    'not json at all',
    '{"type":"assistant","timestamp":"bad"}',
  ));
  // a huge line is skipped unread; later lines still count
  appendBig(f1, NOW - 2 * H);
  utimesSync(f1, new Date(NOW), new Date(NOW));
  const old = join(dir, 'old.jsonl');
  writeFileSync(old, jl(asst(NOW - 3 * H, 'opus', U(5555, 5555))));
  utimesSync(old, new Date(NOW - 10 * 86_400_000), new Date(NOW - 10 * 86_400_000));   // not scanned
  const { a } = fakeAccounts({ home });
  const w = await a.claudeTokens();
  const by = (list) => Object.fromEntries(list.map((m) => [m.model, m]));
  assert.deepEqual(by(w.h5).opus, { model: 'opus', input: 300 + 1, output: 30 + 1, cacheRead: 1000, cacheCreate: 5 }, 'the 5 h window: 1 h and 4 h old, plus the small line after the big one');
  assert.equal(by(w.h5).sonnet, undefined);
  assert.equal(by(w.today).sonnet.input, 300, 'today excludes yesterday');
  assert.equal(by(w.d7).sonnet.input, 700);
  assert.equal(by(w.d7).haiku, undefined, 'older than 7 days');
  assert.ok(!JSON.stringify(w).includes(SECRET));
  assert.ok(!JSON.stringify(w).includes('hello'));
  assert.equal(by(w.d7).opus.input, 301, 'old file untouched');
});

test('one API message split over several lines (and copied into a resumed session) counts once', async (t) => {
  const home = tmp(t);
  const dir = join(home, '.claude', 'projects', 'proj-b');
  mkdirSync(dir, { recursive: true });
  const f1 = join(dir, 's1.jsonl'), f2 = join(dir, 's2.jsonl');
  writeFileSync(f1, jl(
    asst(NOW - H, 'opus', U(100, 5), { id: 'msg_1' }),       // thinking block
    asst(NOW - H, 'opus', U(100, 50), { id: 'msg_1' }),      // text block: same message, final usage
    asst(NOW - H, 'opus', U(7, 3), { id: 'msg_2' }),
  ));
  writeFileSync(f2, jl(asst(NOW - H, 'opus', U(100, 50), { id: 'msg_1' })));   // copied on resume
  for (const f of [f1, f2]) utimesSync(f, new Date(NOW), new Date(NOW));
  const { a } = fakeAccounts({ home });
  const w = await a.claudeTokens();
  assert.equal(w.h5[0].input, 107);
  assert.equal(w.h5[0].output, 53);
});

function appendBig(file, ts) {
  const big = JSON.stringify(asst(ts, 'whale', U(1, 1), { content: [{ type: 'text', text: 'x'.repeat(1_200_000) }] }));
  writeFileSync(file, big + '\n' + JSON.stringify(asst(ts, 'opus', U(1, 1))) + '\n', { flag: 'a' });
}

test('codex reader takes the newest rollout and its last token_count, numbers only', async (t) => {
  const home = tmp(t);
  const day = join(home, '.codex', 'sessions', '2026', '11', '18');
  const arch = join(home, '.codex', 'archived_sessions');
  mkdirSync(day, { recursive: true }); mkdirSync(arch, { recursive: true });
  const tc = (used, plan = 'plus') => ({ type: 'event_msg', payload: { type: 'token_count', info: { text: SECRET }, rate_limits: {
    primary: { used_percent: used, window_minutes: 300, resets_at: 1800000000, label: SECRET }, secondary: { used_percent: used + 1, window_minutes: 10080, resets_at: 1800500000 }, plan_type: plan, credits: SECRET } } });
  const oldF = join(arch, 'rollout-old.jsonl'), newF = join(day, 'rollout-new.jsonl');
  writeFileSync(oldF, jl(tc(5)));
  writeFileSync(newF, jl(tc(10), { type: 'event_msg', payload: { type: 'agent_message', message: SECRET } }, tc(20, 'pro'), { type: 'event_msg', payload: { type: 'token_count', info: {} } }));
  utimesSync(oldF, new Date(NOW - 5 * 86_400_000), new Date(NOW - 5 * 86_400_000));
  utimesSync(newF, new Date(NOW - 60_000), new Date(NOW - 60_000));
  writeFileSync(join(home, '.codex', 'auth.json'), SECRET);   // must never be read or returned
  const { a } = fakeAccounts({ home });
  const l = await a.codexLimits();
  assert.deepEqual(l, {
    primary: { used_percent: 20, window_minutes: 300, resets_at: 1800000000 },
    secondary: { used_percent: 21, window_minutes: 10080, resets_at: 1800500000 },
    plan_type: 'pro', seenAt: NOW - 60_000,
  });
  assert.ok(!JSON.stringify(l).includes(SECRET));
  assert.equal(await fakeAccounts({ home: tmp(t) }).a.codexLimits(), null);
});

test('status line script: output with and without rate_limits, always exit 0', () => {
  const run = (input) => spawnSync(process.execPath, [STATUSLINE], { input, encoding: 'utf8', env: { ...process.env, ARGENT_TOKEN: '', ARGENT_PORT: '1' } });
  const full = run(JSON.stringify({ model: { display_name: 'Opus 5.5' }, rate_limits: { five_hour: { used_percentage: 42.4, resets_at: 1 }, seven_day: { used_percentage: 17.6 } }, transcript_path: SECRET }));
  assert.equal(full.status, 0);
  assert.equal(full.stdout, 'Opus 5.5 · 5h 42% · wk 18%\n');
  assert.ok(!full.stdout.includes(SECRET));
  const none = run(JSON.stringify({ model: { display_name: 'Opus 5.5' } }));
  assert.equal(none.status, 0); assert.equal(none.stdout, 'Opus 5.5\n');
  const bad = run('not json');
  assert.equal(bad.status, 0);
});

// ── Wire routes (a real server with stubbed commands: nothing real is run or spawned) ──
let nextPort = 19000 + Math.floor(Math.random() * 900);
async function startWire(t, env = {}) {
  const port = nextPort++;
  const logs = tmp(t), stub = tmp(t), home = tmp(t);
  writeFileSync(join(stub, 'commands.json'), JSON.stringify({
    claude: { found: true, code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro', email: 'alice@example.com', orgId: 'org-9', orgName: 'Secret Org' }) },
  }));
  const proj = join(home, '.claude', 'projects', 'p'); mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, 'a.jsonl'), jl(asst(Date.now() - H, 'opus', U(10, 2), { content: [{ type: 'text', text: SECRET }] })));
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ARGENT_PORT: String(port), ARGENT_TOKEN: HOOK_TOKEN, ARGENT_BOSS_TOKEN: BOSS, ARGENT_LOGS: logs + '/', ARGENT_TEST: '1', ARGENT_NEWS: '0', ARGENT_CONSOLE: '0', ARGENT_ACCOUNTS_STUB: stub, ARGENT_ACCOUNTS_HOME: home, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  await new Promise((res, rej) => {
    child.stdout.on('data', (d) => { if (String(d).includes('live')) res(); });
    child.on('exit', () => rej(new Error('wire exited')));
    setTimeout(() => rej(new Error('wire did not start')), 15000).unref();
  });
  const base = `http://127.0.0.1:${port}`;
  const get = (headers = {}, q = '') => fetch(`${base}/accounts${q}`, { headers });
  const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const goodGet = { 'x-argent-boss': BOSS, 'sec-fetch-site': 'same-origin' };
  const goodPost = { 'x-argent-boss': BOSS, Origin: base };
  return { base, logs, get, post, goodGet, goodPost };
}

test('GET /accounts needs the boss token and a same-origin proof; response is allow-listed and text-free', async (t) => {
  const w = await startWire(t);
  assert.equal((await w.get()).status, 403, 'no proof');
  assert.equal((await w.get({ 'x-argent-boss': BOSS })).status, 403, 'token alone is not enough');
  assert.equal((await w.get({ 'x-argent-boss': BOSS, 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await w.get({ 'sec-fetch-site': 'same-origin' })).status, 401, 'no token');
  assert.equal((await w.get({ 'x-argent-boss': 'nope', 'sec-fetch-site': 'same-origin' })).status, 401);
  const ok = await w.get({ 'x-argent-boss': BOSS, Origin: w.base });
  assert.equal(ok.status, 200, 'a right Origin works too');
  const r = await w.get(w.goodGet);
  const text = await r.text();
  const j = JSON.parse(text);
  assert.equal(j.claude.email, 'al•••@example.com');
  assert.equal(j.claude.installed, true);
  assert.equal(j.codex.installed, false);
  assert.equal(j.claude.tokens.h5[0].input, 10);
  assert.deepEqual(j.commands.claude, { login: 'claude auth login --claudeai', loginApi: 'claude auth login --console', logout: 'claude auth logout' });
  assert.deepEqual(j.commands.codex, { login: 'codex login', loginApi: 'codex login --with-api-key', logout: 'codex logout' });
  for (const bad of [SECRET, 'org-9', 'Secret Org', 'alice@']) assert.ok(!text.includes(bad), `${bad} must not leak`);
});

test('POST /accounts/launch: nothing spawns without boss token and Origin; bad input refused; 1 per 5 s; kill switch', async (t) => {
  const w = await startWire(t);
  const body = { tool: 'claude', action: 'login' };
  assert.equal((await w.post('/accounts/launch', body)).status, 403);
  assert.equal((await w.post('/accounts/launch', body, { 'x-argent-boss': BOSS })).status, 403, 'no Origin');
  assert.equal((await w.post('/accounts/launch', body, { 'x-argent-boss': BOSS, Origin: 'http://evil.example' })).status, 403);
  assert.equal((await w.post('/accounts/launch', body, { Origin: w.base })).status, 401, 'no token');
  for (const bad of [{ tool: 'rm', action: 'login' }, { tool: 'claude', action: 'login && calc' }, { tool: 'claude' }, []]) {
    assert.equal((await w.post('/accounts/launch', bad, w.goodPost)).status, 400);
  }
  assert.equal((await w.post('/accounts/launch', { tool: 'claude', action: 'loginapi' }, w.goodPost)).status, 400, 'the allow-list is exact');
  const first = await w.post('/accounts/launch', { tool: 'codex', action: 'login' }, w.goodPost);
  assert.equal(first.status, 501);
  assert.deepEqual(await first.json(), { error: 'no console', command: 'codex login' }, 'no terminal here: the command to copy, never an external window');
  assert.equal((await w.post('/accounts/launch', { tool: 'codex', action: 'logout' }, w.goodPost)).status, 429, 'rate limited');

  const off = await startWire(t, { ARGENT_ACCOUNTS_LAUNCH: '0' });
  assert.equal((await off.post('/accounts/launch', body, off.goodPost)).status, 403);
});

test('POST /accounts/ratelimits needs the hook token, caps the body, drops non-numbers, and shows up in GET /accounts', async (t) => {
  const w = await startWire(t);
  const good = { five_hour: { used_percentage: 42, resets_at: 1800000000, extra: SECRET }, seven_day: { used_percentage: 'lots' } };
  assert.equal((await w.post('/accounts/ratelimits', good)).status, 401);
  assert.equal((await w.post('/accounts/ratelimits', good, { 'x-argent-boss': BOSS })).status, 401, 'the boss token is not the hook token');
  assert.equal((await w.post('/accounts/ratelimits', { five_hour: { used_percentage: 'x' } }, { 'x-argent-token': HOOK_TOKEN })).status, 400);
  assert.equal((await w.post('/accounts/ratelimits', { pad: 'x'.repeat(3000) }, { 'x-argent-token': HOOK_TOKEN })).status, 413);
  assert.equal((await w.post('/accounts/ratelimits', good, { 'x-argent-token': HOOK_TOKEN })).status, 204);
  const j = await (await w.get(w.goodGet)).json();
  assert.deepEqual(j.claude.limits.five_hour, { used_percentage: 42, resets_at: 1800000000 });
  assert.equal(j.claude.limits.seven_day, undefined);
  assert.ok(Math.abs(j.claude.limits.seenAt - Date.now()) < 10_000);
  assert.ok(!JSON.stringify(j).includes(SECRET));
  // nothing about accounts reaches the dead drop
  const { readdirSync } = await import('node:fs');
  for (const f of readdirSync(w.logs).filter((n) => n !== 'wire.pid')) assert.ok(   // wire.pid holds only the Wire's own pid, port and start time
    !/42|used_percentage/.test(readFileSync(join(w.logs, f), 'utf8')));
});

test('panel helpers: bars, times, cards', () => {
  const now = 1_800_000_000_000;
  assert.deepEqual(barView({ used_percentage: 42, resets_at: (now + 130 * 60_000) / 1000 }, now), { pct: 42, reset: 'resets in 2 h 10 m', tone: 'ok' });
  assert.equal(barView({ used_percent: 95 }, now).tone, 'hot');
  assert.equal(barView({ used_percentage: 'x' }, now), null);
  assert.equal(formatIn(45 * 60_000), '45 m');
  assert.equal(formatAgo(3 * 60_000), '3 min ago');
  assert.equal(cardView('codex', { installed: false }).state, 'CLI not found, showing logs only');
  assert.equal(cardView('claude', { installed: true, loggedIn: true }).dot, 'in');
  assert.equal(methodLine('claude', { authMethod: 'claude.ai', subscriptionType: 'max' }), 'Claude subscription · Max');
  assert.equal(methodLine('claude', { authMethod: 'claude.ai', subscriptionType: 'pro', planTier: 'pro' }), 'Claude subscription · Pro', 'plan shown once');
  assert.equal(methodLine('claude', { authMethod: 'claude.ai', subscriptionType: 'max', planTier: 'max_5x' }), 'Claude subscription · Max · max_5x');
});

test('codex reader skips token_count lines with null rate_limits, and falls back to an older file', async (t) => {
  const home = tmp(t);
  const day = join(home, '.codex', 'sessions', '2026', '11', '18');
  const arch = join(home, '.codex', 'archived_sessions');
  mkdirSync(day, { recursive: true }); mkdirSync(arch, { recursive: true });
  const rl = (p, s) => ({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: p, window_minutes: 300, resets_at: 1 }, secondary: { used_percent: s, window_minutes: 10080, resets_at: 2 }, plan_type: 'plus' } } });
  const nul = { type: 'event_msg', payload: { type: 'token_count', info: {}, rate_limits: null } };
  const newest = join(arch, 'rollout-newest.jsonl'), older = join(day, 'rollout-older.jsonl');
  writeFileSync(newest, jl(rl(50, 40), rl(96, 86), nul));
  writeFileSync(older, jl(rl(1, 2)));
  utimesSync(older, new Date(NOW - 3 * 86_400_000), new Date(NOW - 3 * 86_400_000));
  utimesSync(newest, new Date(NOW), new Date(NOW));
  const l = await fakeAccounts({ home }).a.codexLimits();
  assert.equal(l.primary.used_percent, 96);
  assert.equal(l.secondary.used_percent, 86);
  writeFileSync(newest, jl(nul));      // a newest file with only null limits falls back to the next newest
  utimesSync(newest, new Date(NOW), new Date(NOW));
  assert.equal((await fakeAccounts({ home }).a.codexLimits()).primary.used_percent, 1);
});

test('forced calls 1.1 s apart against a slow CLI queue at most one run behind the running one', async () => {
  let calls = 0, clock = NOW;
  const a = createAccounts({ home: tmpdir(), now: () => clock, run: async () => { calls++; await new Promise((r) => setTimeout(r, 80)); return { found: true, code: 0, stdout: '{"loggedIn":true}' }; } });
  const all = [];
  for (let i = 0; i < 10; i++) { all.push(a.claudeStatus(true)); clock += 1100; }
  await Promise.all(all);
  assert.equal(calls, 2, 'one running plus one queued, never a growing chain');
});

test('concurrent requests share one run; ?refresh is guarded to one fresh run per second', async () => {
  let calls = 0, clock = NOW;
  const a = createAccounts({ home: tmpdir(), now: () => clock, run: async () => { calls++; await new Promise((r) => setTimeout(r, 30)); return { found: true, code: 0, stdout: '{"loggedIn":true}' }; } });
  await Promise.all([a.claudeStatus(), a.claudeStatus(), a.claudeStatus()]);
  assert.equal(calls, 1, 'one run for simultaneous requests');
  clock += 2000; await a.claudeStatus(true);
  const n = calls;
  assert.equal(n, 2, 'forced: ran again although the cache was warm');
  clock += 500; await a.claudeStatus(true);               // 0.5 s later: shares the fresh run
  assert.equal(calls, n);
  clock += 1500; await a.claudeStatus(true);
  assert.ok(calls > n, 'honoured again after 1 s');
});

test('ARGENT_ACCOUNTS_STUB and _HOME are ignored without ARGENT_TEST=1', async (t) => {
  const w = await startWire(t, { ARGENT_TEST: '0', PATH: '', Path: '' });   // empty PATH: even a real lookup finds no CLI
  const j = await (await w.get(w.goodGet)).json();
  assert.notEqual(j.claude.email, 'al•••@example.com', 'the stub was not used');
  assert.ok(!j.claude.tokens.h5.some((m) => m.model === 'opus' && m.input === 10), 'the fixture home was not read');
});

test('desktop helpers: the bridge, the terminal-window fallback, and spotting a lost login', () => {
  assert.equal(desktopBridge({}), null, 'a browser has no bridge');
  assert.equal(desktopBridge({ argentDesktop: { openTerminal() {} } }), null, 'a partial bridge is not used');
  const d = { openTerminal() {}, notify() {} };
  assert.equal(desktopBridge({ argentDesktop: d }), d);
  assert.equal(desktopBridge(undefined), null);
  for (const st of [501, 409]) { assert.equal(externalFallback(st, d), true); assert.equal(externalFallback(st, null), false, 'never in a browser'); }
  for (const st of [200, 401, 403, 429, 500]) assert.equal(externalFallback(st, d), false, String(st));
  assert.equal(lostLogin({ loggedIn: true }, { loggedIn: false }), true);
  assert.equal(lostLogin({ loggedIn: true }, { loggedIn: false }, 'logout'), false, 'our own logout is not a loss');
  assert.equal(lostLogin({ loggedIn: true }, { loggedIn: false }, 'login'), true);
  for (const [a, b] of [[{ loggedIn: false }, { loggedIn: false }], [{ loggedIn: true }, { loggedIn: true }], [{ loggedIn: true }, { installed: false }],
    [{ loggedIn: true }, { installed: true, error: 'status unreadable' }], [undefined, { loggedIn: false }], [{}, { loggedIn: false }]]) {
    assert.equal(lostLogin(a, b), false, JSON.stringify([a, b]));
  }
  assert.match(lostNote('claude'), /agent sessions cannot start/);
  assert.doesNotMatch(lostNote('codex'), /agent/);
  assert.equal(EXTERNAL_DELAYS.length, 18);
  const total = EXTERNAL_DELAYS.reduce((a, b) => a + b, 0);
  assert.ok(total >= 3 * 60_000 && total <= 5 * 60_000, `about 4 minutes of checks, got ${total}`);
  assert.equal(settleDelay(17, EXTERNAL_DELAYS), 15_000);
  assert.equal(settleDelay(18, EXTERNAL_DELAYS), null);
  assert.equal(settleDelay(8), null, 'the default list is unchanged');
  assert.equal(WATCH_MS, 300_000);
});

test('the Accounts panel keeps checking with the panel closed and hands notifications to the desktop app (source guards)', () => {
  const src = readFileSync(fileURLToPath(new URL('../ops-room/accounts-ui.js', import.meta.url)), 'utf8');
  assert.ok(!/if \(open\) schedule/.test(src) && !/ep !== epoch/.test(src), 'a login check no longer stops when the panel closes');
  assert.match(src, /tell\(e\.action === 'logout' \? 'logout-done' : 'login-done', tool\)/);
  assert.match(src, /tell\('logged-out', tool\)/);
  assert.match(src, /desk\.openTerminal\(tool, action\)/);
  assert.ok(!/openTerminal\([^)]*command/.test(src), 'the page names a tool and an action, never a command');
});
