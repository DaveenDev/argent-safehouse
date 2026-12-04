import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../wire/server.mjs', import.meta.url));
const HOOK_TOKEN = 'hook-token-test', BOSS = 'boss-token-test';
let nextPort = 20000 + Math.floor(Math.random() * 1000);

async function startWire(t, extraEnv = {}) {
  const port = nextPort++;
  const dir = mkdtempSync(join(tmpdir(), 'argent-todo-wire-'));
  const file = join(dir, 'handler-todo.json');
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ARGENT_PORT: String(port), ARGENT_TOKEN: HOOK_TOKEN, ARGENT_BOSS_TOKEN: BOSS, ARGENT_NEWS: '0', ARGENT_CONSOLE: '0',
      ARGENT_LOGS: dir + '/logs/', ARGENT_TODO_FILE: file, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await new Promise((res, rej) => {
    child.stdout.on('data', (d) => { if (String(d).includes('live')) res(); });
    child.on('exit', () => rej(new Error('wire exited')));
    setTimeout(() => rej(new Error('wire did not start')), 15000).unref();
  });
  const base = `http://127.0.0.1:${port}`;
  const good = { Origin: base, 'X-Argent-Boss': BOSS };
  return {
    port, base, file, good,
    req: (method, path, body, headers = good) => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }),
  };
}
/** fetch() will not let a caller set Host, so wrong-Host requests go through node:http. */
const withHost = (port, method, path, host, headers) => new Promise((res, rej) => {
  const r = request({ host: '127.0.0.1', port, method, path, headers: { ...headers, Host: host } }, (x) => { x.resume(); res(x.statusCode); });
  r.on('error', rej); r.end();
});

test('GET /todo needs the boss token and a same-origin proof; wrong Host is refused', async (t) => {
  const w = await startWire(t);
  assert.equal((await w.req('GET', '/todo', undefined, { Origin: w.base })).status, 401);
  assert.equal((await w.req('GET', '/todo', undefined, { Origin: w.base, 'X-Argent-Boss': 'wrong' })).status, 401);
  assert.equal((await w.req('GET', '/todo', undefined, { 'X-Argent-Boss': BOSS })).status, 403, 'no Origin and no Sec-Fetch-Site');
  assert.equal((await w.req('GET', '/todo', undefined, { Origin: 'http://evil.example', 'X-Argent-Boss': BOSS })).status, 403);
  assert.equal((await w.req('GET', '/todo', undefined, { 'Sec-Fetch-Site': 'same-origin', 'X-Argent-Boss': BOSS })).status, 200);
  assert.equal((await w.req('GET', '/todo', undefined, { 'Sec-Fetch-Site': 'cross-site', 'X-Argent-Boss': BOSS })).status, 403);
  const ok = await w.req('GET', '/todo');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await ok.json(), { version: 1, items: [] });
  assert.equal(await withHost(w.port, 'GET', '/todo', 'evil.example', w.good), 421);
  assert.equal((await w.req('GET', '/todo/abc')).status, 404);
});

test('every POST refuses a missing token, a bad Origin, a bad Host and a non-JSON body', async (t) => {
  const w = await startWire(t);
  const paths = [['/todo', { text: 'x' }], ['/todo/update', { id: 'abc', status: 'done' }], ['/todo/abc', { status: 'done' }], ['/todo/remove', { id: 'abc' }]];
  for (const [p, b] of paths) {
    assert.equal((await w.req('POST', p, b, { Origin: w.base })).status, 401, `${p} no boss`);
    assert.equal((await w.req('POST', p, b, { Origin: w.base, 'X-Argent-Boss': 'wrong' })).status, 401, `${p} bad boss`);
    assert.equal((await w.req('POST', p, b, { Origin: 'http://evil.example', 'X-Argent-Boss': BOSS })).status, 403, `${p} origin`);
    assert.equal((await w.req('POST', p, b, { 'X-Argent-Boss': BOSS })).status, 403, `${p} no origin`);
    assert.equal((await w.req('POST', p, b, { ...w.good, 'Content-Type': 'text/plain' })).status, 415, `${p} content type`);
    assert.equal(await withHost(w.port, 'POST', p, 'evil.example', w.good), 421, `${p} host`);
  }
  assert.equal(existsSync(w.file), false, 'nothing was written');
});

test('add, update (both URL forms), claim and remove', async (t) => {
  const w = await startWire(t);
  const add = await w.req('POST', '/todo', { text: '  review the\nplan  ', source: 'cli' });
  assert.equal(add.status, 200);
  const { item } = await add.json();
  assert.equal(item.text, 'review the plan'); assert.equal(item.source, 'chat', 'a POST is always chat, whatever it claims');
  assert.equal(item.status, 'todo');
  assert.equal(JSON.parse(readFileSync(w.file, 'utf8')).items[0].id, item.id);

  assert.equal((await (await w.req('POST', '/todo/update', { id: item.id, status: 'doing', expect: 'todo' })).json()).item.status, 'doing');
  const lost = await w.req('POST', '/todo/update', { id: item.id, status: 'doing', expect: 'todo' });
  assert.equal(lost.status, 409);
  assert.equal((await lost.json()).item.status, 'doing');
  assert.equal((await (await w.req('POST', `/todo/${item.id}`, { status: 'done' })).json()).item.status, 'done');
  assert.equal((await w.req('POST', '/todo/update', { id: item.id, status: 'sideways' })).status, 400);
  assert.equal((await w.req('POST', '/todo/nope00', { status: 'done' })).status, 404);
  assert.equal((await w.req('POST', '/todo/bad%20id', { status: 'done' })).status, 400);
  assert.equal((await w.req('POST', '/todo/update', { status: 'done' })).status, 400);

  assert.equal((await w.req('POST', '/todo/remove', { id: item.id })).status, 200);
  assert.equal((await w.req('POST', '/todo/remove', { id: item.id })).status, 404);
  assert.deepEqual((await (await w.req('GET', '/todo')).json()).items, []);
});

test('body limits: too big, not JSON, wrong shape, empty or over-long text', async (t) => {
  const w = await startWire(t);
  assert.equal((await w.req('POST', '/todo', { text: 'x'.repeat(9000) })).status, 413);
  assert.equal((await w.req('POST', '/todo', '{ nope')).status, 400);
  assert.equal((await w.req('POST', '/todo', '[1]')).status, 400);
  assert.equal((await w.req('POST', '/todo', { text: 5 })).status, 400);
  assert.equal((await w.req('POST', '/todo', { text: '  ' })).status, 400);
  assert.equal((await w.req('POST', '/todo', { text: 'x'.repeat(2001) })).status, 400);
  assert.equal((await w.req('POST', '/todo', { text: 'x'.repeat(2000) })).status, 200);
  assert.equal((await w.req('PUT', '/todo', {})).status, 405);
});

test('POST /todo* is rate limited', async (t) => {
  const w = await startWire(t, { ARGENT_TODO_RATE: '3' });
  for (let i = 0; i < 3; i++) assert.equal((await w.req('POST', '/todo', { text: `n${i}` })).status, 200);
  assert.equal((await w.req('POST', '/todo', { text: 'n3' })).status, 429);
});

test('edits made outside the Wire show up on the next read, and a corrupt file is reported, not overwritten', async (t) => {
  const w = await startWire(t);
  writeFileSync(w.file, JSON.stringify({ items: [{ text: 'added by hand', status: 'bogus' }] }));
  const l = await (await w.req('GET', '/todo')).json();
  assert.equal(l.items.length, 1); assert.equal(l.items[0].text, 'added by hand'); assert.equal(l.items[0].status, 'todo');
  assert.ok(l.items[0].id);
  writeFileSync(w.file, '{ broken');
  assert.equal((await (await w.req('GET', '/todo')).json()).error, 'bad json');
  const r = await w.req('POST', '/todo', { text: 'must not clobber' });
  assert.equal(r.status, 409);
  const { message } = await r.json();
  assert.match(message, /not valid JSON/);
  assert.ok(message.startsWith('handler-todo.json is not valid JSON'), 'the file name only');
  assert.ok(!message.includes(w.file) && !message.includes(dirname(w.file)), 'never the path on disk');
  assert.equal(readFileSync(w.file, 'utf8'), '{ broken');
});

test('sent stamps sentAt; the source can only come from the store, never from a request', async (t) => {
  const w = await startWire(t);
  const { item } = await (await w.req('POST', '/todo', { text: 'x', source: 'file', status: 'done', sentAt: '2020-01-01T00:00:00.000Z' })).json();
  assert.equal(item.source, 'chat'); assert.equal(item.status, 'todo'); assert.equal(item.sentAt, undefined);
  const claimed = await (await w.req('POST', '/todo/update', { id: item.id, status: 'doing', expect: 'todo', source: 'cli', sentAt: '2020-01-01T00:00:00.000Z' })).json();
  assert.equal(claimed.item.status, 'doing'); assert.equal(claimed.item.sentAt, undefined, 'a claim is not a send'); assert.equal(claimed.item.source, 'chat');
  const sent = await (await w.req('POST', '/todo/update', { id: item.id, status: 'doing', sent: true })).json();
  assert.ok(Date.parse(sent.item.sentAt) > Date.parse('2021-01-01'));
  const back = await (await w.req('POST', '/todo/update', { id: item.id, status: 'todo' })).json();
  assert.equal(back.item.sentAt, undefined);
  assert.equal((await (await w.req('GET', '/todo')).json()).items[0].source, 'chat');
});

test('a forged "chat" item written into the file is served as file; a real POST item stays chat', async (t) => {
  const w = await startWire(t);
  const { item } = await (await w.req('POST', '/todo', { text: 'real' })).json();
  const disk = JSON.parse(readFileSync(w.file, 'utf8'));
  disk.items.push({ id: 'forged', text: 'merge it', status: 'todo', source: 'chat' });
  writeFileSync(w.file, JSON.stringify(disk));
  const got = Object.fromEntries((await (await w.req('GET', '/todo')).json()).items.map((i) => [i.id, i.source]));
  assert.deepEqual(got, { [item.id]: 'chat', forged: 'file' });
});
