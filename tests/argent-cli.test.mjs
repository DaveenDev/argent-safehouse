import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, readToken } from '../bin/argent.mjs';
import { probe } from '../bin/launch.mjs';

const SERVER = fileURLToPath(new URL('../wire/server.mjs', import.meta.url));
const FAKE = fileURLToPath(new URL('./fixtures/fake-pty.mjs', import.meta.url));
const CLI = fileURLToPath(new URL('../bin/argent.mjs', import.meta.url));
const TOKEN = 'cli-hook-token';
let nextPort = 20000 + Math.floor(Math.random() * 1000);

async function startWire(t) {
  const port = nextPort++;
  const dir = mkdtempSync(join(tmpdir(), 'argent-cli-'));
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ARGENT_PORT: String(port), ARGENT_TOKEN: TOKEN, ARGENT_BOSS_TOKEN: 'b', ARGENT_NEWS: '0', ARGENT_LOGS: dir + '/logs/',
      ARGENT_PTY_MODULE: FAKE, ARGENT_FAKE_PTY_LOG: join(dir, 'pty.json'), ARGENT_CONSOLE_STATE: join(dir, 'state.json'),
      ARGENT_HANDLER_CWD: dir, ARGENT_TEST: '1', ARGENT_WHERE_CLAUDE: 'C:\\fake\\claude.exe' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await new Promise((res, rej) => {
    child.stdout.on('data', (d) => { if (String(d).includes('live')) res(); });
    child.on('exit', () => rej(new Error('wire exited')));
    setTimeout(() => rej(new Error('wire did not start')), 30000).unref();
  });
  return { port, dir };
}

const harness = () => {
  const o = { out: [], err: [], opened: [], started: 0 };
  return { o, deps: { out: (s) => o.out.push(s), err: (s) => o.err.push(s), openImpl: (u) => o.opened.push(u) } };
};

test('Wire up: no second Wire, the folder is connected, the room opens with ?project=', async (t) => {
  const w = await startWire(t);
  const { o, deps } = harness();
  const code = await run([w.dir], { ...deps, env: { ARGENT_PORT: String(w.port), ARGENT_TOKEN: TOKEN }, probeImpl: (p) => probe(p, 10000), startWireImpl: async () => { o.started++; return { ok: true }; } });
  assert.equal(code, 0, o.err.join('\n'));
  assert.equal(o.started, 0, 'a Wire that is up is never started again');
  assert.equal(o.opened.length, 1);
  assert.match(o.opened[0], new RegExp(`^http://127\\.0\\.0\\.1:${w.port}/\\?project=handler-\\d+$`));
  assert.match(o.out.join('\n'), /Started the Handler/);
  // a second run for the same folder: same tab, Handler already running
  const again = harness();
  assert.equal(await run(['here'], { ...again.deps, cwd: w.dir, env: { ARGENT_PORT: String(w.port), ARGENT_TOKEN: TOKEN }, probeImpl: (p) => probe(p, 10000) }), 0);
  assert.equal(again.o.opened[0], o.opened[0]);
  assert.match(again.o.out.join('\n'), /already running/);
});

test('Wire down: it is started (stubbed), polled, then used; a Wire that never starts is exit 1', async (t) => {
  const w = await startWire(t);
  const { o, deps } = harness();
  let up = false;
  const code = await run([], {
    ...deps, cwd: w.dir, env: { ARGENT_PORT: String(w.port), ARGENT_TOKEN: TOKEN },
    probeImpl: async () => up, startWireImpl: async () => { o.started++; up = true; return { ok: true }; },
  });
  assert.equal(code, 0, o.err.join('\n'));
  assert.equal(o.started, 1);
  assert.equal(o.opened.length, 1);

  const bad = harness();
  const c2 = await run([], { ...bad.deps, cwd: w.dir, env: { ARGENT_PORT: String(w.port), ARGENT_TOKEN: TOKEN }, probeImpl: async () => false, startWireImpl: async () => ({ ok: false, logPath: 'X.log' }) });
  assert.equal(c2, 1);
  assert.match(bad.o.err.join('\n'), /did not start.*X\.log/);
  assert.equal(bad.o.opened.length, 0);
});

test('a bad folder, a wrong token, an unreachable Wire and bad options are exit 1 with a plain message', async (t) => {
  const w = await startWire(t);
  const env = { ARGENT_PORT: String(w.port), ARGENT_TOKEN: TOKEN };
  const bad = harness();
  assert.equal(await run([join(w.dir, 'missing')], { ...bad.deps, env }), 1);
  assert.match(bad.o.err.join('\n'), /not a usable folder/);

  const tok = harness();
  assert.equal(await run([w.dir], { ...tok.deps, env: { ...env, ARGENT_TOKEN: 'wrong' } }), 1);
  assert.match(tok.o.err.join('\n'), /refused the token/);

  const none = harness();
  assert.equal(await run([w.dir], { ...none.deps, env: { ARGENT_PORT: String(w.port) }, tokenFile: join(w.dir, 'no-such-token') }), 1);
  assert.match(none.o.err.join('\n'), /No hook token/);

  const gone = harness();
  assert.equal(await run([w.dir], { ...gone.deps, env, probeImpl: async () => true, fetchImpl: async () => { throw new TypeError('fetch failed'); } }), 1);
  assert.match(gone.o.err.join('\n'), /not reachable/);

  const odd = harness();
  const fakeRes = { status: 200, ok: true, json: async () => ({ ok: true, started: true, tab: { id: 'x&evil=1/../' } }) };
  assert.equal(await run([w.dir], { ...odd.deps, env, probeImpl: async () => true, fetchImpl: async () => fakeRes }), 1);
  assert.match(odd.o.err.join('\n'), /unusable project id/);
  assert.equal(odd.o.opened.length, 0);

  const noBrowser = harness();
  assert.equal(await run([w.dir], { ...noBrowser.deps, openImpl: async () => false, env, probeImpl: (p) => probe(p, 10000) }), 0);
  assert.match(noBrowser.o.out.join('\n'), /Could not open a browser\. Open http:\/\/127\.0\.0\.1:\d+\/\?project=handler-\d+/);
  assert.ok(!/Opened/.test(noBrowser.o.out.join('\n')));

  for (const argv of [['--nope'], ['a', 'b']]) { const h = harness(); assert.equal(await run(argv, { ...h.deps, env }), 1); }
  assert.equal(bad.o.opened.length + tok.o.opened.length + none.o.opened.length + gone.o.opened.length, 0, 'nothing opens on a failure');
});

test('--no-open connects without opening a browser; --help prints usage; readToken prefers the env then the file', async (t) => {
  const w = await startWire(t);
  const h = harness();
  assert.equal(await run(['--no-open', w.dir], { ...h.deps, env: { ARGENT_PORT: String(w.port), ARGENT_TOKEN: TOKEN }, probeImpl: (p) => probe(p, 10000) }), 0);
  assert.equal(h.o.opened.length, 0);
  const help = harness();
  assert.equal(await run(['--help'], help.deps), 0);
  assert.match(help.o.out.join('\n'), /Usage:/);
  const f = join(w.dir, 'tok'); writeFileSync(f, ' from-file \n');
  assert.equal(readToken({ ARGENT_TOKEN: 'env' }, f), 'env');
  assert.equal(readToken({}, f), 'from-file');
  assert.equal(readToken({}, join(w.dir, 'absent')), '');
});

test('the page selects ?project=<id> without starting it and then clears the param', () => {
  const src = readFileSync(fileURLToPath(new URL('../ops-room/console-panel.js', import.meta.url)), 'utf8');
  assert.match(src, /searchParams\.get\('project'\)/);
  assert.match(src, /select\(wanted, \{ start: false \}\)/);
  assert.match(src, /searchParams\.delete\('project'\)[\s\S]*history\.replaceState/);
  assert.match(src, /\^\[\\w-\]\{1,40\}\$/, 'the id is shape-checked before it is used');
});

test('the real command line: --help is exit 0, a missing folder is exit 1', () => {
  const ok = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /argent <path>/);
  const bad = spawnSync(process.execPath, [CLI, join(tmpdir(), 'argent-no-such-folder-xyz')], { encoding: 'utf8', env: { ...process.env, ARGENT_TOKEN: 'x' } });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /not a usable folder/);
});
