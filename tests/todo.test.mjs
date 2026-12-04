import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createTodoStore, normalize, cleanText, atomicWrite, TEXT_MAX, ITEMS_MAX, DONE_KEEP, todoFile } from '../wire/todo.mjs';
import { run } from '../bin/todo.mjs';

const CLI = fileURLToPath(new URL('../bin/todo.mjs', import.meta.url));
function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'argent-todo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return { dir, file: join(dir, 'handler-todo.json') };
}
const read = (f) => JSON.parse(readFileSync(f, 'utf8'));

test('add, list, status, remove round-trip through the file', (t) => {
  const { file } = tmp(t);
  const s = createTodoStore({ file });
  assert.deepEqual(s.list(), { version: 1, items: [] });
  assert.equal(existsSync(file), false, 'reading never creates the file');
  const a = s.add('write the docs', 'chat').item;
  assert.match(a.id, /^[0-9a-f]{6}$/);
  assert.equal(a.status, 'todo'); assert.equal(a.source, 'chat');
  const b = s.add('second', 'cli').item;
  assert.notEqual(a.id, b.id);
  assert.equal(s.setStatus(a.id, 'doing').item.status, 'doing');
  assert.equal(read(file).items.length, 2);
  assert.equal(read(file).version, 1);
  assert.equal(s.remove(b.id).item.id, b.id);
  assert.deepEqual(s.list().items.map((i) => i.id), [a.id]);
  assert.equal(s.remove('nope00').error, 'not found');
  assert.equal(s.setStatus('nope00', 'done').error, 'not found');
  assert.equal(s.setStatus(a.id, 'weird').error, 'bad status');
});

test('setStatus with expect is a claim: the second one loses', (t) => {
  const { file } = tmp(t);
  const s = createTodoStore({ file });
  const { id } = s.add('x').item;
  assert.equal(s.setStatus(id, 'doing', { expect: 'todo' }).item.status, 'doing');
  const lost = s.setStatus(id, 'doing', { expect: 'todo' });
  assert.equal(lost.error, 'conflict');
  assert.equal(lost.item.status, 'doing');
});

test('text: control characters stripped, one line, empty refused, cap enforced', (t) => {
  const { file } = tmp(t);
  assert.equal(cleanText('a\u0000b\u001b[31m\nc\t d\u202e'), 'a b [31m c d');   // control and bidi-override characters become spaces
  const s = createTodoStore({ file });
  assert.equal(s.add('   \n\t ').error, 'empty');
  assert.equal(s.add('x'.repeat(TEXT_MAX + 1)).error, 'too long');
  assert.equal(s.add('x'.repeat(TEXT_MAX)).item.text.length, TEXT_MAX);
  // a hand edit past the cap is cut, not rejected
  writeFileSync(file, JSON.stringify({ items: [{ id: 'big', text: 'y'.repeat(TEXT_MAX + 500) }] }));
  assert.equal(s.list().items[0].text.length, TEXT_MAX);
});

test('hand edits are tolerated and repaired: ids, statuses, strings, dates', (t) => {
  const { file } = tmp(t);
  writeFileSync(file, JSON.stringify({ items: [
    'a bare string', { text: 'no id', status: 'nonsense', source: 'martian' }, { id: 'dup', text: 'one' }, { id: 'dup', text: 'two' },
    { id: 'bad id!', text: 'weird id', createdAt: 'not a date' }, { id: 'ok', text: '' }, 42, null, { id: 'z', text: 'done one', status: 'done' },
  ] }));
  const { items } = createTodoStore({ file }).list();
  assert.equal(items.length, 6);
  assert.deepEqual(items.map((i) => i.text), ['a bare string', 'no id', 'one', 'two', 'weird id', 'done one']);
  assert.ok(items.every((i) => /^[\w-]{1,40}$/.test(i.id)));
  assert.equal(new Set(items.map((i) => i.id)).size, 6, 'ids are unique');
  assert.equal(items[1].status, 'todo'); assert.equal(items[1].source, 'file');
  assert.equal(items[5].status, 'done');
  assert.ok(items.every((i) => Number.isFinite(Date.parse(i.createdAt)) && Number.isFinite(Date.parse(i.updatedAt))));
  const onDisk = read(file);                                                // the repairs were written back, so ids are stable
  assert.deepEqual(onDisk.items.map((i) => i.id), items.map((i) => i.id));
  assert.equal(onDisk.version, 1);
  assert.deepEqual(createTodoStore({ file }).list().items, items, 'and a second read changes nothing');
});

test('a top-level array, a BOM and an empty file are all fine', (t) => {
  const { file } = tmp(t);
  const s = createTodoStore({ file });
  writeFileSync(file, '');
  assert.deepEqual(s.list().items, []);
  writeFileSync(file, '\ufeff' + JSON.stringify([{ text: 'from an array' }]));
  assert.equal(s.list().items[0].text, 'from an array');
  assert.equal(normalize('nope').error !== undefined, true);
  assert.equal(normalize(null).error !== undefined, true);
  assert.deepEqual(normalize({}).items, []);
});

test('bad JSON is reported, backed up, and never overwritten', (t) => {
  const { file } = tmp(t);
  const bad = '{ "items": [ oops';
  writeFileSync(file, bad);
  const s = createTodoStore({ file });
  assert.equal(s.list().error, 'bad json');
  assert.equal(readFileSync(`${file}.bak`, 'utf8'), bad, 'a copy is kept');
  for (const r of [s.add('x'), s.setStatus('a', 'done'), s.remove('a')]) {
    assert.equal(r.error, 'corrupt'); assert.equal(r.reason, 'bad json');
  }
  assert.equal(readFileSync(file, 'utf8'), bad, 'the file itself is untouched');
  writeFileSync(file, JSON.stringify({ items: [] }));
  assert.equal(s.add('after the fix').item.text, 'after the fix');
});

test('writes are atomic: no temp file left behind, and a failed write keeps the old file', (t) => {
  const { dir, file } = tmp(t);
  const s = createTodoStore({ file });
  for (let i = 0; i < 5; i++) s.add(`item ${i}`);
  assert.deepEqual(readdirSync(dir), ['handler-todo.json']);
  const before = readFileSync(file, 'utf8');
  assert.throws(() => atomicWrite(join(dir, 'missing-dir', 'x.json'), 'x'));
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.deepEqual(readdirSync(dir), ['handler-todo.json']);
});

test('limits: the list is capped, old finished items are dropped', (t) => {
  const { file } = tmp(t);
  const items = Array.from({ length: ITEMS_MAX }, (_, i) => ({ id: `i${i}`, text: `t${i}`, status: 'todo' }));
  writeFileSync(file, JSON.stringify({ version: 1, items }));
  const s = createTodoStore({ file });
  assert.equal(s.add('one too many').error, 'full');
  const many = Array.from({ length: DONE_KEEP + 20 }, (_, i) => ({ id: `d${i}`, text: `d${i}`, status: 'done', createdAt: 1000 + i, updatedAt: 1000 + i }));
  writeFileSync(file, JSON.stringify({ version: 1, items: [...many, { id: 'keep', text: 'open', status: 'todo' }] }));
  s.add('trigger a write');
  const after = read(file).items;
  assert.equal(after.filter((i) => i.status === 'done').length, DONE_KEEP);
  assert.ok(after.some((i) => i.id === 'keep'));
  assert.ok(!after.some((i) => i.id === 'd0'), 'the oldest finished item went first');
});

test('todoFile honours ARGENT_TODO_FILE and otherwise sits at the app root', () => {
  assert.equal(todoFile({ ARGENT_TODO_FILE: '/x/y.json' }), '/x/y.json');
  assert.match(todoFile({}).replace(/\\/g, '/'), /\/handler-todo\.json$/);
  assert.ok(!todoFile({}).replace(/\\/g, '/').includes('/wire/'));
});

test('CLI: add, list, done, rm with short ids and a prefix', (t) => {
  const { file } = tmp(t);
  const store = createTodoStore({ file });
  const add = run(['add', 'fix', 'the', 'login'], store);
  assert.equal(add.code, 0);
  const id = /^added (\w+)/.exec(add.out)[1];
  assert.equal(read(file).items[0].source, 'cli');
  assert.match(run(['list'], store).out, new RegExp(`${id}\\s+todo\\s+fix the login`));
  run(['add', 'second thing'], store);
  assert.equal(run(['done', id.slice(0, 3)], store).code, 0);
  assert.doesNotMatch(run(['list'], store).out, /fix the login/);
  assert.match(run(['list', '--all'], store).out, new RegExp(`${id}\\s+done`));
  assert.equal(run(['rm', id], store).code, 0);
  assert.doesNotMatch(run(['list', '--all'], store).out, /login/);
  assert.equal(run(['rm', 'zzzzzz'], store).code, 1);
  assert.equal(run(['done'], store).code, 2);
  assert.equal(run(['frobnicate'], store).code, 2);
  assert.equal(run([], store).code, 2);
  assert.equal(run(['add', '   '], store).code, 1);
  assert.equal(run(['add', 'x'.repeat(TEXT_MAX + 1)], store).code, 1);
});

test('CLI: an ambiguous prefix and a corrupt file are refused', (t) => {
  const { file } = tmp(t);
  writeFileSync(file, JSON.stringify({ items: [{ id: 'abc111', text: 'one' }, { id: 'abc222', text: 'two' }] }));
  const store = createTodoStore({ file });
  assert.match(run(['done', 'abc'], store).err, /several/);
  assert.equal(run(['done', 'abc1'], store).code, 0);
  writeFileSync(file, 'not json');
  const r = run(['add', 'x'], store);
  assert.equal(r.code, 1); assert.match(r.err, /not valid JSON/);
  assert.match(run(['list'], store).err, /not valid JSON/);
});

test('CLI as a real process: works with no Wire, honours ARGENT_TODO_FILE', (t) => {
  const { file } = tmp(t);
  const go = (...args) => spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, ARGENT_TODO_FILE: file }, encoding: 'utf8' });
  const a = go('add', 'from the shell');
  assert.equal(a.status, 0, a.stderr);
  assert.equal(read(file).items[0].text, 'from the shell');
  assert.match(go('list').stdout, /from the shell/);
  assert.equal(go('nonsense').status, 2);
  assert.match(go('nonsense').stderr, /usage/);
});
