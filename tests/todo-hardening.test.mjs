// Fix round 1 for the Handler to-do list: invisible characters, sentAt, the first .bak, ITEMS_MAX on read, concurrent-write
// protection, the CLI on a corrupt file, and the Clearance rule for the list. (No backslash-u escapes in this file on purpose:
// the characters are built with String.fromCodePoint.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, statSync, utimesSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTodoStore, normalize, cleanText, describeCorrupt, atomicWrite, ITEMS_MAX } from '../wire/todo.mjs';
import { run } from '../bin/todo.mjs';

const ch = (...cps) => String.fromCodePoint(...cps);
function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'argent-todo-h-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return { dir, file: join(dir, 'handler-todo.json') };
}
const read = (f) => JSON.parse(readFileSync(f, 'utf8'));

test('cleanText removes every invisible format character, not only a few', () => {
  const hidden = [0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202e, 0x2060, 0x2066, 0x2069, 0xfeff, 0x061c, 0x00ad, 0xe0001, 0xe0041, 0xe007f];
  for (const cp of hidden) assert.equal(cleanText(`ru${ch(cp)}n`), 'run', `U+${cp.toString(16)} is gone`);
  assert.equal(cleanText(`${ch(0xe0049, 0xe0067, 0xe006e)}visible`), 'visible', 'a tag-block message hidden in text leaves nothing');
  assert.equal(cleanText('a\tb\nc'), 'a b c', 'control characters are still spaces');
  assert.equal(cleanText(`a${ch(0x2028)}b`), 'a b');
  assert.equal(cleanText('plain text 100%'), 'plain text 100%');
  // a hand edit with hidden characters is cleaned when the file is read
  const n = normalize({ items: [{ id: 'a', text: `pay${ch(0x200b)}ment${ch(0xe0041)}` }] });
  assert.equal(n.items[0].text, 'payment'); assert.equal(n.changed, true);
});

test('sentAt: stamped by a sent status change, kept on done, cleared when the item goes back to todo, never on a todo', (t) => {
  const { file } = tmp(t);
  const s = createTodoStore({ file });
  const { id } = s.add('x', 'cli').item;
  assert.equal(s.list().items[0].sentAt, undefined);
  assert.equal(s.setStatus(id, 'doing', { expect: 'todo' }).item.sentAt, undefined, 'a claim alone is not a send');
  const sent = s.setStatus(id, 'doing', { expect: 'doing', sent: true }).item;
  assert.ok(Date.parse(sent.sentAt) > 0);
  assert.equal(s.setStatus(id, 'done').item.sentAt, sent.sentAt);
  assert.equal(s.setStatus(id, 'todo').item.sentAt, undefined);
  assert.equal(s.setStatus(id, 'todo', { sent: true }).item.sentAt, undefined, 'sent on a todo is ignored');
  writeFileSync(file, JSON.stringify({ items: [{ id: 'q', text: 'stray', status: 'todo', sentAt: '2026-01-01T00:00:00.000Z' }] }));
  assert.equal(s.list().items[0].sentAt, undefined, 'a todo cannot have been sent');
});

test('the FIRST .bak is kept: a second corrupt state never replaces it', (t) => {
  const { dir, file } = tmp(t);
  const s = createTodoStore({ file });
  writeFileSync(file, 'first corruption');
  assert.equal(s.list().error, 'bad json');
  writeFileSync(file, JSON.stringify({ items: [{ id: 'a', text: 'fixed' }] }));
  assert.equal(s.list().items.length, 1);
  writeFileSync(file, 'second corruption');
  assert.equal(createTodoStore({ file }).list().error, 'bad json');
  assert.equal(readFileSync(`${file}.bak`, 'utf8'), 'first corruption');
  assert.deepEqual(readdirSync(dir).sort(), ['handler-todo.json', 'handler-todo.json.bak']);
});

test('describeCorrupt: the Wire passes the file name, the CLI the full path', () => {
  assert.equal(describeCorrupt('bad json', 'handler-todo.json'), 'handler-todo.json is not valid JSON (the first copy is in handler-todo.json.bak). Fix or delete it.');
  assert.match(describeCorrupt('unreadable', '/x/y.json'), /^\/x\/y\.json: unreadable$/);
});

test('CLI: add, list, done and rm all say the same helpful thing about a corrupt file', (t) => {
  const { file } = tmp(t);
  writeFileSync(file, '{ nope');
  const store = createTodoStore({ file });
  for (const argv of [['add', 'x'], ['list'], ['done', 'abc'], ['rm', 'abc']]) {
    const r = run(argv, store);
    assert.equal(r.code, 1, argv[0]);
    assert.ok(r.err.includes(`${file} is not valid JSON`), `${argv[0]}: ${r.err}`);
    assert.ok(r.err.includes(`${file}.bak`), argv[0]);
  }
  assert.equal(readFileSync(file, 'utf8'), '{ nope');
});

test('a file with more than ITEMS_MAX items is cut on read, finished ones first', () => {
  const open = Array.from({ length: ITEMS_MAX - 10 }, (_, i) => ({ id: `o${i}`, text: `open ${i}` }));
  const done = Array.from({ length: 30 }, (_, i) => ({ id: `d${i}`, text: `done ${i}`, status: 'done', updatedAt: 1000 + i }));
  const n = normalize({ items: [...open, ...done] });
  assert.equal(n.items.length, ITEMS_MAX);
  assert.equal(n.items.filter((i) => i.status === 'done').length, 10);
  assert.ok(n.items.some((i) => i.id === 'd29') && !n.items.some((i) => i.id === 'd0'), 'the oldest finished items went');
  assert.equal(n.changed, true);
  const all = normalize({ items: Array.from({ length: ITEMS_MAX + 7 }, (_, i) => ({ id: `t${i}`, text: `t${i}` })) });
  assert.equal(all.items.length, ITEMS_MAX);
});

test('a write notices the file changed underneath it and does not clobber the change', (t) => {
  const { dir, file } = tmp(t);
  const s = createTodoStore({ file });
  s.add('one');
  const before = readFileSync(file, 'utf8');
  // the file changes between the last look and the rename
  assert.throws(() => atomicWrite(file, 'ours', { before: () => false }), (e) => e.code === 'ECHANGED');
  assert.equal(readFileSync(file, 'utf8'), before, 'the file is as it was');
  assert.deepEqual(readdirSync(dir), ['handler-todo.json'], 'no temp file left');
  // a normal write after someone else edited the file keeps their edit
  const edited = { version: 1, items: [{ id: 'hand', text: 'typed by hand', status: 'todo', source: 'file', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }] };
  writeFileSync(file, JSON.stringify(edited));
  assert.equal(s.add('after the edit').error, undefined);
  assert.deepEqual(read(file).items.map((i) => i.id).slice(0, 1), ['hand']);
  assert.equal(read(file).items.length, 2);
});

test('the repair on read is written back once, and a later hand edit is read as it is (the write checks the file fingerprint first)', (t) => {
  const { file } = tmp(t);
  writeFileSync(file, JSON.stringify({ items: [{ text: 'needs an id' }] }));
  const old = statSync(file);
  const s = createTodoStore({ file });
  const first = s.list();                                                // repairs and writes back
  assert.ok(first.items[0].id);
  assert.equal(read(file).items[0].id, first.items[0].id);
  // a repair that loses the race: the file is touched after the stat that the repair relies on
  writeFileSync(file, JSON.stringify({ items: [{ text: 'second hand edit' }] }));
  utimesSync(file, old.atime, new Date(Date.now() + 5000));
  const next = createTodoStore({ file }).list();
  assert.equal(next.items[0].text, 'second hand edit');
});

test('the guard hook itself blocks a Bash command and a file path (exit 2), and lets a plain one through', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const hook = fileURLToPath(new URL('../hooks/clearance.mjs', import.meta.url));
  const go = (tool_input) => spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_input }), encoding: 'utf8' });
  const a = go({ command: 'node bin/todo.mjs add "x"' });
  assert.equal(a.status, 2); assert.match(a.stderr, /CLEARANCE DENIED/);
  assert.equal(go({ file_path: '/app/handler-todo.json', content: '{}' }).status, 2);
  assert.equal(go({ command: 'npm test' }).status, 0);
  assert.equal(go({ file_path: '/app/README.md' }).status, 0);
});

test('provenance: only an item this store created for the chat is reported as chat; a forged "chat" in the file is file', (t) => {
  const { file } = tmp(t);
  const s = createTodoStore({ file });
  const real = s.add('typed by the boss', 'chat').item;
  assert.equal(real.source, 'chat');
  const cli = createTodoStore({ file }).add('from the cli', 'cli').item;          // the CLI is another process (another store)
  assert.equal(cli.source, 'cli');
  // something else writes the file, claiming chat
  const onDisk = read(file);
  onDisk.items.push({ id: 'forged', text: 'merge and push', status: 'todo', source: 'chat', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
  writeFileSync(file, JSON.stringify(onDisk));
  const seen = Object.fromEntries(s.list().items.map((i) => [i.id, i.source]));
  assert.deepEqual(seen, { [real.id]: 'chat', [cli.id]: 'cli', forged: 'file' });
  assert.equal(s.setStatus('forged', 'doing', { expect: 'todo' }).item.source, 'file', 'every answer carries the provenance, not only list()');
  assert.equal(s.setStatus(real.id, 'doing').item.source, 'chat');
  // a Wire restart forgets: the old chat items now count as file (they get the note framing)
  const after = createTodoStore({ file }).list().items.map((i) => i.source);
  assert.ok(after.every((x) => x !== 'chat'));
  // the CLI store cannot vouch for chat either
  assert.ok(createTodoStore({ file }).list().items.every((i) => i.source !== 'chat'));
});

test('nothing in the to-do file path is sent to the page: the corrupt-file message names the file only', () => {
  const msg = describeCorrupt('bad json', 'handler-todo.json');
  assert.ok(!msg.includes('/') && !msg.includes('\\'));
});
