#!/usr/bin/env node
// The Handler's to-do list from the command line. Edits the JSON file directly (same atomic write as the Wire),
// so it works with the Wire down. The Ops Room shows changes within a couple of seconds.
//   node bin/todo.mjs add "text"      add an item (it waits in the Briefed column until the Handler is free)
//   node bin/todo.mjs list [--all]    open items (--all: finished ones too)
//   node bin/todo.mjs done <id>       mark an item done
//   node bin/todo.mjs rm <id>         remove an item
// <id> may be a unique prefix of the short id. File: handler-todo.json at the app root, or ARGENT_TODO_FILE.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTodoStore, describeCorrupt, TEXT_MAX } from '../wire/todo.mjs';

const USAGE = 'usage: node bin/todo.mjs add "text" | list [--all] | done <id> | rm <id>';

/** Runs one command. Returns { code, out, err } so tests need no process spawn. */
export function run(argv, store = createTodoStore()) {
  const [cmd, ...rest] = argv;
  const fail = (err, code = 1) => ({ code, out: '', err: `${err}\n` });
  const ok = (out) => ({ code: 0, out: out ? `${out}\n` : '', err: '' });
  const reason = (r) => r.error === 'corrupt' ? describeCorrupt(r.reason, store.file) : r.message ?? ({ empty: 'nothing to add', 'too long': `text is over ${TEXT_MAX} characters`, 'not found': 'no such item', full: 'the list is full', ambiguous: 'that id matches several items' }[r.error] ?? r.error);
  const line = (i) => `${i.id}  ${i.status.padEnd(5)}  ${i.text}`;

  if (cmd === 'add') {
    const r = store.add(rest.join(' '), 'cli');
    return r.error ? fail(reason(r)) : ok(`added ${r.item.id}  ${r.item.text}`);
  }
  if (cmd === 'list' || cmd === 'ls') {
    const all = rest.includes('--all') || rest.includes('-a');
    const l = store.list();
    if (l.error) return fail(describeCorrupt(l.error, store.file));
    const items = l.items.filter((i) => all || i.status !== 'done');
    return ok(items.length ? items.map(line).join('\n') : 'nothing to do');
  }
  if (cmd === 'done' || cmd === 'rm' || cmd === 'remove') {
    if (!rest[0]) return fail(USAGE, 2);
    const id = store.resolve(rest[0]);
    if (id.error) return fail(reason(id));
    const r = cmd === 'done' ? store.setStatus(id.id, 'done') : store.remove(id.id);
    return r.error ? fail(reason(r)) : ok(`${cmd === 'done' ? 'done' : 'removed'} ${id.id}`);
  }
  return fail(USAGE, 2);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = run(process.argv.slice(2));
  if (r.out) process.stdout.write(r.out);
  if (r.err) process.stderr.write(r.err);
  process.exitCode = r.code;
}
