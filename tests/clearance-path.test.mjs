import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkPath } from '../hooks/clearance-rules.mjs';

const denied = (p) => assert.match(checkPath(p) ?? '', /to-do list/, `should deny: ${p}`);

test('checkPath denies Windows name variants of the to-do file', () => {
  denied('C:\\app\\handler-todo.json::$DATA');
  denied('C:\\app\\handler-todo.json:stream');
  denied('C:\\app\\handler-todo.json.');
  denied('C:\\app\\handler-todo.json...');
  denied('C:\\app\\handler-todo.json ');
  denied('C:\\app\\handler-todo.json.bak::$DATA');
  denied('/app/handler-todo.json.123.tmp.');
  denied('/app/handler-todo.json.a:b.tmp');   // main denied this raw name; the stripped name alone would have let it through
  denied('C:\\app\\HANDLE~1.JSO');
  denied('C:\\app\\handle~2.js');
});

test('checkPath still allows other files and still denies the plain names', () => {
  denied('/app/handler-todo.json');
  denied('C:\\app\\handler-todo.json.bak');
  for (const ok of ['/app/docs/handler-todo.md', '/app/wire/todo.mjs', '/app/handler.json', '/app/handler-todo.jsonx', '/app/handler-todo.json.keep', 'C:\\app\\notes.txt::$DATA', '', undefined]) assert.equal(checkPath(ok), null, String(ok));
});

test('checkPath follows a junction and a symlink to the to-do file', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'argent-cp-')));
  t.after(() => {
    if (process.platform === 'win32') { try { execFileSync('cmd', ['/c', 'rmdir', join(dir, 'jn')]); } catch { /* none */ } }   // L-08: remove the link first
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  mkdirSync(join(dir, 'real'));
  writeFileSync(join(dir, 'real', 'handler-todo.json'), '[]');
  try { symlinkSync(join(dir, 'real'), join(dir, 'jn'), 'junction'); denied(join(dir, 'jn', 'handler-todo.json')); } catch (e) { if (e?.code !== 'EPERM') throw e; }
  try { symlinkSync(join(dir, 'real', 'handler-todo.json'), join(dir, 'innocent.txt'), 'file'); }
  catch (e) { if (e?.code === 'EPERM' || e?.code === 'EACCES') return t.skip('no symlink privilege'); throw e; }
  denied(join(dir, 'innocent.txt'));
  assert.equal(checkPath(join(dir, 'new-file.txt')), null, 'a new file in a real folder is fine');
});

test('checkPath follows a dangling symlink to a not-yet-existing to-do file', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'argent-cp-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  try { symlinkSync(join(dir, 'handler-todo.json'), join(dir, 'dangling.txt'), 'file'); }
  catch (e) { if (['EPERM', 'EACCES'].includes(e?.code)) return t.skip('this account may not create symlinks, so the dangling-link case cannot run here'); throw e; }
  denied(join(dir, 'dangling.txt'));
  symlinkSync(join(dir, 'other.txt'), join(dir, 'dangling-ok.txt'), 'file');
  assert.equal(checkPath(join(dir, 'dangling-ok.txt')), null, 'a dangling link to another name is fine');
});

test('checkPath: when the file system lookup throws or is skipped, the plain-name decision stands', () => {
  denied('\\\\server\\share\\handler-todo.json');          // network style: no lookup at all, name still denied
  denied('//server/share/handler-todo.json.bak');
  assert.equal(checkPath('\\\\server\\share\\notes.txt'), null);
  assert.equal(checkPath('//server/share/notes.txt'), null);
  denied('Z:\\no\\such\\folder\\handler-todo.json');        // realpath throws (ENOENT): still denied
  assert.equal(checkPath('Z:\\no\\such\\folder\\notes.txt'), null);
  assert.equal(checkPath('notes\u0000.txt'), null, 'a NUL in the path makes realpath throw: no exception, no denial');
});

test('checkPath denies the 8.3 short name of an existing to-do file', (t) => {
  if (process.platform !== 'win32') return t.skip('Windows only');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'argent-cp-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  writeFileSync(join(dir, 'handler-todo.json'), '[]');
  const out = execFileSync('cmd', ['/c', 'dir', '/x', join(dir, 'handler-todo.json')], { encoding: 'utf8' });
  const m = /(\S+~\d\S*)\s+handler-todo\.json/i.exec(out);
  if (!m) return t.skip('8.3 names are off on this volume');
  denied(join(dir, m[1]));
});
