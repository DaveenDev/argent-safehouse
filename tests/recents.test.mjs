import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listRecentSessions, isSessionId } from '../wire/recents.mjs';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'recents-'));
  const root = join(base, 'projects');
  const a = join(base, 'projA');
  const b = join(base, 'projB');
  mkdirSync(a);
  mkdirSync(b);
  const put = (dir, name, lines, secs) => {
    mkdirSync(join(root, dir), { recursive: true });
    const p = join(root, dir, name);
    writeFileSync(p, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    utimesSync(p, secs, secs);
  };
  return { base, root, a, b, put };
}

test('isSessionId accepts uuids only', () => {
  assert.equal(isSessionId(U1), true);
  assert.equal(isSessionId('not-a-uuid'), false);
  assert.equal(isSessionId(''), false);
});

const uid = (n) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;

test('distinctFolders: one entry per folder, folder and time only, scans past 20 sessions of one folder', () => {
  const { base, root, a, b, put } = setup();
  try {
    for (let n = 1; n <= 30; n++) put('enc-a', `${uid(n)}.jsonl`, [{ cwd: a, text: 'PROMPT-TEXT' }], 5000 + n);   // 30 newer sessions in one folder
    put('enc-b', `${uid(99)}.jsonl`, [{ cwd: b }], 1000);
    const r = listRecentSessions({ root, limit: 12, distinctFolders: true });
    assert.deepEqual(r, [{ folder: a, lastActive: 5030 * 1000 }, { folder: b, lastActive: 1000 * 1000 }]);
    assert.ok(!JSON.stringify(r).includes('PROMPT-TEXT'));
    assert.equal(listRecentSessions({ root, limit: 12 }).length, 12, 'the default listing is unchanged: sessions, not folders');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('distinctFolders: at most the limit; the same folder in another case is one entry on Windows', () => {
  const { base, root, put } = setup();
  try {
    for (let n = 1; n <= 15; n++) { const d = join(base, `p${n}`); mkdirSync(d); put(`enc-${n}`, `${uid(n)}.jsonl`, [{ cwd: d }], 1000 + n); }
    const r = listRecentSessions({ root, limit: 12, distinctFolders: true });
    assert.equal(r.length, 12);
    assert.deepEqual(r.map((x) => x.lastActive), [...r.map((x) => x.lastActive)].sort((x, y) => y - x), 'newest first');
    if (process.platform === 'win32') {
      const d = join(base, 'CaseDir'); mkdirSync(d);
      put('enc-x', `${uid(50)}.jsonl`, [{ cwd: d }], 9000);
      put('enc-y', `${uid(51)}.jsonl`, [{ cwd: d.toLowerCase() }], 8000);
      const w = listRecentSessions({ root, limit: 12, distinctFolders: true, platform: 'win32' });
      assert.equal(w.filter((x) => x.folder.toLowerCase() === d.toLowerCase()).length, 1);
    }
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('sorted by mtime desc, limit honoured, exact keys, no prompt text', () => {
  const { base, root, a, b, put } = setup();
  try {
    put('enc-a', `${U1}.jsonl`, [{ type: 'user', message: 'prompt SECRET' }, { cwd: a }], 1000);
    put('enc-b', `${U2}.jsonl`, [{ cwd: b, text: 'prompt SECRET' }], 2000);
    const r = listRecentSessions({ root });
    assert.deepEqual(r.map((x) => x.sessionId), [U2, U1]);
    assert.deepEqual(r.map((x) => x.folder), [b, a]);
    assert.equal(r[0].lastActive, 2000 * 1000);
    for (const x of r) assert.deepEqual(Object.keys(x).sort(), ['folder', 'lastActive', 'sessionId']);
    assert.ok(!JSON.stringify(r).includes('prompt SECRET'));
    assert.equal(listRecentSessions({ root, limit: 1 }).length, 1);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('skips non-uuid names, files without cwd, and cwd that is not a directory', () => {
  const { base, root, a, put } = setup();
  try {
    put('enc', 'notes.jsonl', [{ cwd: a }], 1000);
    put('enc', `${U1}.jsonl`, [{ type: 'x' }], 1000);
    put('enc', `${U2}.jsonl`, [{ cwd: join(base, 'missing') }], 1000);
    put('enc', `${U3}.jsonl`, [{ type: 'x' }, { cwd: a }], 1000);
    const r = listRecentSessions({ root });
    assert.deepEqual(r.map((x) => x.sessionId), [U3]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('limit is coerced to a positive integer; equal mtimes sort by session id', () => {
  const { base, root, a, put } = setup();
  try {
    put('enc', `${U3}.jsonl`, [{ cwd: a }], 1000);
    put('enc', `${U1}.jsonl`, [{ cwd: a }], 1000);
    put('enc', `${U2}.jsonl`, [{ cwd: a }], 1000);
    assert.deepEqual(listRecentSessions({ root }).map((x) => x.sessionId), [U1, U2, U3]);
    for (const bad of [0, -3, NaN, 'x', 1.5, null, Infinity]) assert.equal(listRecentSessions({ root, limit: bad }).length, 3, String(bad));
    assert.equal(listRecentSessions({ root, limit: 2 }).length, 2);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('missing root gives an empty list', () => {
  assert.deepEqual(listRecentSessions({ root: join(tmpdir(), 'no-such-recents-root') }), []);
});
