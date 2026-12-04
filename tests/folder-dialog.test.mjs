import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import * as mod from '../wire/folder-dialog.mjs';

const { normalizeFolder } = mod;
const yes = () => true;

test('the native folder dialog is gone: only normalizeFolder is exported', () => {
  assert.deepEqual(Object.keys(mod), ['normalizeFolder']);
});

test('normalizeFolder returns the resolved path: dotted forms of one folder are one project', () => {
  const yes2 = () => true;
  assert.equal(normalizeFolder('C:\\x\\.', yes2, 'win32'), 'C:\\x');
  assert.equal(normalizeFolder('C:\\y\\..\\x', yes2, 'win32'), 'C:\\x');
  assert.equal(normalizeFolder('C:/x/', yes2, 'win32'), 'C:\\x');
  assert.equal(normalizeFolder('/a/b/../c/.', yes2, 'linux'), '/a/c');
});

test('normalizeFolder accepts only absolute existing local directories', () => {
  const dir = tmpdir();
  assert.equal(normalizeFolder(dir), dir);
  assert.equal(normalizeFolder(undefined), null);
  assert.equal(normalizeFolder(42), null);
  assert.equal(normalizeFolder(''), null);
  assert.equal(normalizeFolder('relative/path'), null);
  assert.equal(normalizeFolder('\\\\server\\share'), null);
  assert.equal(normalizeFolder('//server/share'), null);
  assert.equal(normalizeFolder(`${dir}\\no-such-dir-xyz-123`), null);
  assert.equal(normalizeFolder(dir + '/'.repeat(1100)), null);
  if (process.platform === 'win32') assert.equal(normalizeFolder('\\foo', yes), null, 'root-relative path');
});
