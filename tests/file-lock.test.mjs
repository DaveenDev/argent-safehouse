// bin/file-lock.mjs: the lock file and the safe write shared by bin/board.mjs, bin/mission.mjs and the Wire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync, renameSync, mkdirSync, utimesSync, lstatSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STALE_LOCK_MS, lockPath, withLock, withLockAsync, writeSafely, writeSafelyAsync, unchangedContent } from '../bin/file-lock.mjs';

const setup = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'argent-lock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'x.md');
  writeFileSync(file, 'one\r\n');
  return { dir, file };
};
const busyError = (code) => Object.assign(new Error(code), { code });

test('both forms hold .<name>.lock while fn runs and remove it, also when fn throws', async (t) => {
  const { file } = setup(t);
  const lock = lockPath(file);
  assert.ok(lock.endsWith('.x.md.lock'));
  assert.equal(withLock(file, 0, () => existsSync(lock)), true);
  assert.equal(await withLockAsync(file, 0, async () => existsSync(lock)), true);
  assert.throws(() => withLock(file, 0, () => { throw new Error('boom'); }), /boom/);
  await assert.rejects(withLockAsync(file, 0, async () => { throw new Error('boom'); }), /boom/);
  assert.ok(!existsSync(lock));
});

test('a lock that cannot be removed is logged: it replaces neither the result nor the first error', async (t) => {
  const { file } = setup(t);
  const lock = lockPath(file);
  const logged = t.mock.method(console, 'warn', () => {});
  // a folder at the lock's name makes the removal (a plain rmSync) fail on every platform
  const jam = () => { rmSync(lock); mkdirSync(lock); };
  const free = () => rmSync(lock, { recursive: true, force: true });
  assert.equal(withLock(file, 0, () => { jam(); return 'written'; }), 'written'); free();
  assert.equal(await withLockAsync(file, 0, async () => { jam(); return 'written'; }), 'written'); free();
  assert.throws(() => withLock(file, 0, () => { jam(); throw new Error('boom'); }), /boom/); free();
  await assert.rejects(withLockAsync(file, 0, async () => { jam(); throw new Error('boom'); }), /boom/);
  assert.equal(logged.mock.callCount(), 4);
  assert.match(logged.mock.calls[0].arguments[0], /could not remove the lock .*\.x\.md\.lock/);
});

test('the lock records its writer, and only that writer removes it: another writer\'s lock is left in place and logged', async (t) => {
  const { file } = setup(t);
  const lock = lockPath(file);
  const logged = t.mock.method(console, 'warn', () => {});
  assert.match(withLock(file, 0, () => readFileSync(lock, 'utf8')), /^\d+ \S+\n$/, 'pid and a random token');
  const tokens = new Set([withLock(file, 0, () => readFileSync(lock, 'utf8')), withLock(file, 0, () => readFileSync(lock, 'utf8'))]);
  assert.equal(tokens.size, 2, 'each hold has its own token');
  // the first writer's lock is taken over (say, by hand) and another writer holds it: the first must not delete it
  const other = () => writeFileSync(lock, '4242 other\n');
  assert.equal(withLock(file, 0, () => { other(); return 'written'; }), 'written');
  assert.equal(readFileSync(lock, 'utf8'), '4242 other\n');
  rmSync(lock);
  assert.equal(await withLockAsync(file, 0, async () => { other(); return 'written'; }), 'written');
  assert.equal(readFileSync(lock, 'utf8'), '4242 other\n');
  assert.equal(logged.mock.callCount(), 2);
  assert.match(logged.mock.calls[0].arguments[0], /another writer/);
  rmSync(lock);
  withLock(file, 0, () => rmSync(lock));   // the lock is already gone: nothing to remove, nothing to log
  assert.equal(logged.mock.callCount(), 2);
});

test('a held lock is "busy" in both forms, is left in place, and the message names it', async (t) => {
  const { file } = setup(t);
  writeFileSync(lockPath(file), '');
  const busy = (e) => e.code === 'busy' && e.message.includes('.x.md.lock') && /run again/.test(e.message);
  assert.throws(() => withLock(file, 0, () => assert.fail('ran')), busy);
  await assert.rejects(withLockAsync(file, 0, () => assert.fail('ran')), busy);
  assert.ok(existsSync(lockPath(file)));
});

test('the async form waits without blocking the event loop, and takes the lock once it is free', async (t) => {
  const { file } = setup(t);
  writeFileSync(lockPath(file), '');
  let ticks = 0;
  const timer = setInterval(() => { ticks++; if (ticks === 3) rmSync(lockPath(file)); }, 20);
  t.after(() => clearInterval(timer));
  assert.equal(await withLockAsync(file, 5000, () => 'got it'), 'got it');
  assert.ok(ticks >= 3, 'timers ran while it waited');
});

test('a safe write refuses when the content changed, and leaves no temp file', async (t) => {
  const { dir, file } = setup(t);
  const opts = { unchanged: unchangedContent(file, 'something else\n') };
  assert.throws(() => writeSafely(file, 'two', opts), (e) => e.code === 'changed' && /x\.md changed while editing/.test(e.message));
  await assert.rejects(writeSafelyAsync(file, 'two', opts), (e) => e.code === 'changed');
  assert.equal(readFileSync(file, 'utf8'), 'one\r\n');
  assert.deepEqual(readdirSync(dir), ['x.md']);
});

test('a busy rename is retried in both forms; one that stays busy is "locked" and leaves no temp file', async (t) => {
  const { dir, file } = setup(t);
  const flaky = (n) => ({ renameSync: (a, b) => { if (n-- > 0) throw busyError('EPERM'); renameSync(a, b); } });
  writeSafely(file, 'two', { unchanged: unchangedContent(file, 'one\r\n'), io: flaky(2) });
  assert.equal(readFileSync(file, 'utf8'), 'two');
  await writeSafelyAsync(file, 'three', { unchanged: unchangedContent(file, 'two'), io: flaky(2) });
  assert.equal(readFileSync(file, 'utf8'), 'three');
  await assert.rejects(writeSafelyAsync(file, 'four', { unchanged: unchangedContent(file, 'three'), io: flaky(1e9) }), (e) => e.code === 'locked');
  assert.equal(readFileSync(file, 'utf8'), 'three');
  assert.deepEqual(readdirSync(dir), ['x.md']);
});

test('the async write path never blocks: Atomics.wait is only reached through the blocking forms', async (t) => {
  const { file } = setup(t);
  const real = Atomics.wait;
  Atomics.wait = () => assert.fail('Atomics.wait was called');
  t.after(() => { Atomics.wait = real; });
  let n = 3;
  await withLockAsync(file, 100, () => writeSafelyAsync(file, 'two', {
    unchanged: unchangedContent(file, 'one\r\n'), io: { renameSync: (a, b) => { if (n-- > 0) throw busyError('EBUSY'); renameSync(a, b); } },
  }));
  writeFileSync(lockPath(file), '');
  await assert.rejects(withLockAsync(file, 60, () => {}), (e) => e.code === 'busy');
});

const ago = (path, ms) => { const at = new Date(Date.now() - ms); utimesSync(path, at, at); };

test('a lock older than STALE_LOCK_MS is taken over in both forms; its leftovers are gone', async (t) => {
  const { dir, file } = setup(t);
  const lock = lockPath(file);
  assert.equal(STALE_LOCK_MS, 60_000);
  writeFileSync(lock, '4242 killed\n'); ago(lock, STALE_LOCK_MS + 5000);
  assert.equal(withLock(file, 0, () => readFileSync(lock, 'utf8').startsWith('4242')), false, 'the lock is ours now');
  assert.ok(!existsSync(lock));
  writeFileSync(lock, '4242 killed\n'); ago(lock, STALE_LOCK_MS + 5000);
  assert.equal(await withLockAsync(file, 0, async () => 'got it'), 'got it');
  assert.deepEqual(readdirSync(dir), ['x.md']);
});

test('a lock younger than the age is never taken over, and its owner still removes only its own lock', async (t) => {
  const { file } = setup(t);
  const lock = lockPath(file);
  writeFileSync(lock, '4242 live\n'); ago(lock, STALE_LOCK_MS - 10_000);
  assert.throws(() => withLock(file, 0, () => assert.fail('ran')), (e) => e.code === 'busy' && /60 s/.test(e.message));
  await assert.rejects(withLockAsync(file, 0, () => assert.fail('ran')), (e) => e.code === 'busy');
  assert.equal(readFileSync(lock, 'utf8'), '4242 live\n');
  // the age can be set: a lock older than the given staleMs is taken over, a younger one is not
  assert.equal(withLock(file, 0, () => 'got it', { staleMs: 1000 }), 'got it');
});

test('a taken-over lock is not removed by its old owner: only the holder of the token removes it', async (t) => {
  const { file } = setup(t);
  const lock = lockPath(file);
  const logged = t.mock.method(console, 'warn', () => {});
  // the first writer is slower than the age: another takes the lock over, and the first must leave that one alone
  withLock(file, 0, () => {
    ago(lock, 5000);
    assert.equal(withLock(file, 0, () => { writeFileSync(file, 'second'); return 'second got it'; }, { staleMs: 1000 }), 'second got it');
    writeFileSync(lock, '4242 third\n');
  });
  assert.equal(readFileSync(lock, 'utf8'), '4242 third\n');
  assert.equal(logged.mock.callCount(), 1);
});

test('two breakers on one stale lock: only one takes it, the other is busy, and the winner\'s lock survives', async (t) => {
  const { dir, file } = setup(t);
  const lock = lockPath(file);
  writeFileSync(lock, '4242 killed\n'); ago(lock, STALE_LOCK_MS + 5000);
  let rival = null;
  // the second breaker comes in while the first is inside its turn (after its first look at the lock)
  const io = { lstatSync: (p, ...rest) => {
    const st = lstatSync(p, ...rest);
    if (p === lock && rival === null) {
      rival = 'tried';
      try { withLock(file, 0, () => assert.fail('the rival must not get the lock')); } catch (e) { rival = e.code; }
    }
    return st;
  } };
  const held = withLock(file, 0, () => readFileSync(lock, 'utf8'), { io });
  assert.equal(rival, 'busy');
  assert.match(held, /^\d+ \S+\n$/, 'the winner held its own lock, not removed by the rival');
  assert.deepEqual(readdirSync(dir), ['x.md'], 'no lock and no break file left');
});

test('a young lock that arrives between the two looks is not removed', async (t) => {
  const { file } = setup(t);
  const lock = lockPath(file);
  writeFileSync(lock, '4242 killed\n'); ago(lock, STALE_LOCK_MS + 5000);
  let looks = 0;
  const io = { lstatSync: (p, ...rest) => {
    const st = lstatSync(p, ...rest);
    if (p === lock && ++looks === 1) { rmSync(lock); writeFileSync(lock, '5151 live\n'); }   // the old holder left, a new one came
    return st;
  } };
  assert.throws(() => withLock(file, 0, () => assert.fail('ran'), { io }), (e) => e.code === 'busy');
  assert.equal(readFileSync(lock, 'utf8'), '5151 live\n');
  assert.ok(!existsSync(`${lock}.break`), 'the breaker\'s turn is released');
});

test('a folder or a link at the lock name is never taken over, however old; an old break file is removed', async (t) => {
  const { dir, file } = setup(t);
  const lock = lockPath(file);
  mkdirSync(lock); ago(lock, STALE_LOCK_MS + 5000);
  assert.throws(() => withLock(file, 0, () => assert.fail('ran')), (e) => e.code === 'busy');
  assert.ok(existsSync(lock) && lstatSync(lock).isDirectory());
  rmSync(lock, { recursive: true });
  try { symlinkSync(join(dir, 'x.md'), lock); } catch { symlinkSync(dir, lock, 'junction'); }
  assert.throws(() => withLock(file, 0, () => assert.fail('ran')), (e) => e.code === 'busy');
  assert.ok(lstatSync(lock).isSymbolicLink());
  assert.ok(existsSync(file), 'what the link pointed at is untouched');
  rmSync(lock);
  // a break file left by a killed breaker blocks takeover only until it is older than the age
  writeFileSync(lock, '4242 killed\n'); ago(lock, STALE_LOCK_MS + 5000);
  writeFileSync(`${lock}.break`, ''); ago(`${lock}.break`, STALE_LOCK_MS + 5000);
  assert.throws(() => withLock(file, 0, () => assert.fail('ran')), (e) => e.code === 'busy');   // this call removed the old break file
  assert.equal(withLock(file, 0, () => 'got it'), 'got it');
});

test('an old break file that is replaced by a fresh one between the two looks is kept', async (t) => {
  const { file } = setup(t);
  const lock = lockPath(file);
  const brk = `${lock}.break`;
  writeFileSync(lock, '4242 killed\n'); ago(lock, STALE_LOCK_MS + 5000);
  writeFileSync(brk, ''); ago(brk, STALE_LOCK_MS + 5000);
  let looks = 0;
  const io = { lstatSync: (p, ...rest) => {
    const st = lstatSync(p, ...rest);
    if (p === brk && ++looks === 1) { rmSync(brk); writeFileSync(brk, 'fresh'); }   // the stalled breaker is replaced by a live one
    return st;
  } };
  assert.throws(() => withLock(file, 0, () => assert.fail('ran'), { io }), (e) => e.code === 'busy' && /\.break/.test(e.message));
  assert.equal(readFileSync(brk, 'utf8'), 'fresh');
});
