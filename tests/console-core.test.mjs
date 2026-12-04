import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeEnv, Scrollback, Tickets, resolveClaude, AwaitTracker, isPermissionNote } from '../wire/console-core.mjs';

test('sanitizeEnv strips boss token, hook token and Claude session vars', () => {
  const input = { ARGENT_BOSS_TOKEN: 'b', ARGENT_CONSOLE: '1', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', ARGENT_TOKEN: 't', ARGENT_PORT: '7717', PATH: 'p' };
  const copy = { ...input };
  const out = sanitizeEnv(input, 'abc');
  assert.deepEqual(out, { ARGENT_PORT: '7717', PATH: 'p', ARGENT_CONSOLE_ID: 'abc' });
  assert.deepEqual(input, copy);
  const more = sanitizeEnv({ CLAUDE_CODE_SSE_PORT: '1', CLAUDE_CODE_EXECPATH: 'x', CLAUDE_CODE_SESSION_ID: 'y', claudecode: '1', Argent_Boss_Token: 'b', claude_code_foo: '1', ARGENT_TOKEN: 't', ARGENT_PORT: '1', PATH: 'p' }, 'z');
  assert.deepEqual(more, { ARGENT_PORT: '1', PATH: 'p', ARGENT_CONSOLE_ID: 'z' });
});

test('Scrollback keeps the newest 256 KB', () => {
  const s = new Scrollback();
  const last = 'z'.repeat(1024);
  for (let i = 0; i < 299; i++) s.push('a'.repeat(1024));
  s.push(last);
  assert.ok(s.text().length <= 262144);
  assert.ok(s.text().endsWith(last));
  const b = new Scrollback();
  b.push('x'.repeat(300000));
  assert.equal(b.text().length, 262144);
});

test('Tickets are one-time and expire', () => {
  let t = 1000;
  const k = new Tickets(30000, () => t);
  const id = k.issue('handler');
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.equal(k.consume(id), 'handler');
  assert.equal(k.consume(id), null);
  const id2 = k.issue('x');
  t += 30001;
  assert.equal(k.consume(id2), null);
  assert.equal(k.consume('nope'), null);
});

test('resolveClaude prefers exe, wraps cmd', () => {
  assert.deepEqual(resolveClaude('C:\\a\\claude\r\nC:\\a\\claude.cmd\r\n'), { file: 'cmd.exe', args: ['/d', '/c', 'C:\\a\\claude.cmd'] });
  assert.deepEqual(resolveClaude('C:\\a\\claude.cmd\r\nC:\\b\\claude.exe\r\n'), { file: 'C:\\b\\claude.exe', args: [] });
  assert.equal(resolveClaude(''), null);
});

test('AwaitTracker tracks permission waits', () => {
  const a = new AwaitTracker();
  a.onEvent({ event: 'Notification', session: 's', note: 'Claude needs your permission to use Bash' });
  assert.equal(a.waiting('s'), true);
  assert.equal(a.waiting('other'), false);
  a.onEvent({ event: 'PreToolUse', session: 's', tool: 'Bash' });
  assert.equal(a.waiting('s'), true);
  a.onEvent({ event: 'PostToolUse', session: 's', tool: 'Read' });
  assert.equal(a.waiting('s'), true);
  a.onEvent({ event: 'PostToolUse', session: 's', tool: 'Bash' });
  assert.equal(a.waiting('s'), false);
  a.onEvent({ event: 'Notification', session: 's', note: 'Claude needs your permission to use Edit' });
  a.onEvent({ event: 'Stop', session: 's' });
  assert.equal(a.waiting('s'), false);
  a.onEvent({ event: 'Notification', session: 's', note: 'Claude is waiting for your input' });
  assert.equal(a.waiting('s'), false);
  a.onEvent({ event: 'Notification', session: 's', perm: true });
  assert.equal(a.waiting('s'), true);
  a.onEvent({ event: 'PostToolUseFailure', session: 's', tool: 'Anything' });
  assert.equal(a.waiting('s'), false);
  a.onEvent({ event: 'Notification', session: 's', perm: true });
  a.onEvent({ event: 'SessionEnd', session: 's' });
  assert.equal(a.waiting('s'), false);
});

test('isPermissionNote', () => {
  assert.equal(isPermissionNote({ perm: true }), true);
  assert.equal(isPermissionNote({ note: 'Claude needs your permission' }), true);
  assert.equal(isPermissionNote({ note: 'idle' }), false);
  assert.equal(isPermissionNote({}), false);
});
