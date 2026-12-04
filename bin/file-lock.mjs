// The lock file and the safe write for a dossier file (board.md, M-NNN.md), shared by bin/board.mjs, bin/mission.mjs and
// wire/board-routes.mjs. Two forms of each: the blocking one is for the CLIs; the Async one is for the Wire, which must
// never stop its event loop. Both run the same steps; a step that has to wait yields the milliseconds.
// A lock left by a killed process is taken over by AGE only: one whose file is older than STALE_LOCK_MS (no liveness check).
// A younger lock is never touched; the busy error names it. Errors have a code: busy (another writer holds the lock), locked (read-only or in use), changed (edited in between).
import { readFileSync, writeFileSync, renameSync, rmSync, lstatSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { randomBytes } from 'node:crypto';

// Windows answers EPERM or EACCES while a file is still being deleted, or while another process has it open.
const BUSY = ['EPERM', 'EACCES', 'EBUSY'];

export class FileLockError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.code = code;
  }
}

export const lockPath = (file) => join(dirname(file), `.${basename(file)}.lock`);

// A lock is held for one read-modify-write: milliseconds, and about a second at most while a busy rename is retried. 60 s
// is far above that, so a holder is not normally taken over, and a lock left by a killed process waits at most a minute.
// Known limits (documented, not closed): the age is read from the file's mtime, so a clock that jumps or differs between
// machines on a share can make a live lock look old; and a holder that is itself stalled for over the age loses its lock
// (it notices at release and logs it). A takeover is age only: there is no check that the owner is still alive.
export const STALE_LOCK_MS = 60_000;

/**
 * Takes over a lock file older than staleMs (age only). Waiters that break a lock take turns: the one that creates
 * "<lock>.break" (exclusive) is the only breaker. Inside that turn the lock is checked twice and removed only if it is a
 * plain file that is still the same old file; normal acquirers never move or remove a lock, so no young lock is moved and
 * nothing has to be put back. A break file left by a killed breaker is removed once it is older than staleMs.
 * Returns true when a stale lock was removed. Any doubt (another breaker, a folder or link at the name, a busy file, a
 * lock that changed) leaves the lock alone and the caller waits as before. Known gap: a holder that releases between the
 * second check and the removal, with a new holder creating the lock in that instant, can lose the new lock (a few
 * microseconds, and only after a lock was already over the age). The same gap exists when an old break file is removed:
 * the second look narrows it but cannot close it (a break file over the age means a breaker stalled or crashed).
 * `io` replaces file functions in tests.
 */
function takeOverStale(lock, staleMs, io = {}) {
  const fs = { writeFileSync, lstatSync, rmSync, ...io };
  const brk = `${lock}.break`;
  const old = (st) => st.isFile() && Date.now() - st.mtimeMs > staleMs;
  try { fs.writeFileSync(brk, '', { flag: 'wx' }); } catch (e) {
    if (e.code === 'EEXIST') {
      try {
        const seen = fs.lstatSync(brk);
        const now = old(seen) && fs.lstatSync(brk);   // looked at twice: a fresh break file made in between is kept
        if (now && now.ino === seen.ino && now.mtimeMs === seen.mtimeMs) fs.rmSync(brk, { force: true });
      } catch { /* it is gone or busy: wait */ }
    }
    return false;   // another breaker has its turn (or the folder is not writable): wait as before
  }
  try {
    const first = fs.lstatSync(lock);
    if (!old(first)) return false;   // a young lock, or a folder or link at the name: not ours to remove
    const again = fs.lstatSync(lock);
    if (!old(again) || again.ino !== first.ino || again.mtimeMs !== first.mtimeMs) return false;   // replaced in between
    fs.rmSync(lock);
    return true;
  } catch { return false; } finally { try { fs.rmSync(brk, { force: true }); } catch { /* an old break file is removed by the next breaker */ } }
}

function runSync(steps) {
  for (let s = steps.next(); ; s = steps.next()) {
    if (s.done) return s.value;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s.value);
  }
}

async function runAsync(steps) {
  for (let s = steps.next(); ; s = steps.next()) {
    if (s.done) return s.value;
    await new Promise((resolve) => setTimeout(resolve, s.value));
  }
}

function* acquire(file, waitMs, writer, staleMs, io) {
  const lock = lockPath(file);
  const token = `${process.pid} ${randomBytes(8).toString('hex')}\n`;   // who holds the lock: only this holder removes it
  for (const deadline = Date.now() + waitMs; ;) {
    try {
      writeFileSync(lock, token, { flag: 'wx' });
      return { lock, token };
    } catch (e) {
      if (e.code !== 'EEXIST' && !BUSY.includes(e.code)) throw e;
      if (e.code === 'EEXIST' && takeOverStale(lock, staleMs, io)) continue;   // a lock left by a killed process: try again at once
      if (Date.now() >= deadline) {
        if (e.code !== 'EEXIST') throw new FileLockError('locked', `cannot create the lock file ${lock}: the folder is read-only or in use`, { cause: e });
        throw new FileLockError('busy', `another ${writer} is writing ${basename(file)}, run again. A lock older than ${Math.round(staleMs / 1000)} s is taken over by itself (after a breaker crashed, its ${basename(lock)}.break file can delay that by up to ${Math.round(staleMs / 1000)} s more); if no other session is running, delete the leftover lock ${lock}`);
      }
      yield 25;
    }
  }
}

/** Runs in a finally: a failure here is only logged, so it never replaces fn's result (the write may be done) or its error. */
function release({ lock, token }) {
  try {
    // Known limit: the token read and the rmSync below are two steps, so another writer taking over the lock in that gap
    // (after someone deleted this lock by hand, or an age take-over of a lock older than staleMs) can still lose it. The
    // owner-only check below leaves a new holder's lock in place whenever the take-over came before the read.
    let held;
    try { held = readFileSync(lock, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return; throw e; }   // already gone: nothing to do
    if (held !== token) {
      console.warn(`the lock ${lock} now belongs to another writer; left in place`);
      return;
    }
    rmSync(lock, { force: true });
  } catch (e) {
    console.warn(`could not remove the lock ${lock} (${e.code ?? e.message}); if no other session is running, delete it by hand`);
  }
}

/** Runs fn while holding the lock of `file`, waiting up to waitMs (blocking) for another writer. */
export function withLock(file, waitMs, fn, { writer = 'checkpoint', staleMs = STALE_LOCK_MS, io } = {}) {
  const lock = runSync(acquire(file, waitMs, writer, staleMs, io));
  try { return fn(); } finally { release(lock); }
}

/** The same without blocking the event loop; fn may be async. */
export async function withLockAsync(file, waitMs, fn, { writer = 'checkpoint', staleMs = STALE_LOCK_MS, io } = {}) {
  const lock = await runAsync(acquire(file, waitMs, writer, staleMs, io));
  try { return await fn(); } finally { release(lock); }
}

/** A check for writeSafely: throws unless the file still holds the text that was read. */
export const unchangedContent = (file, was) => () => {
  let now;
  try { now = readFileSync(file, 'utf8'); } catch { now = null; }
  if (now !== was) throw new FileLockError('changed', `${basename(file)} changed while editing, run again`);
};

/**
 * Writes a temp file next to the target and renames it over. unchanged() runs before the write and before every retry;
 * it throws to refuse. A busy rename (a reader, a virus scan) is tried again for about a second.
 */
function* write(file, text, { unchanged, io = {}, inUse = `${basename(file)} is read-only or in use` }) {
  const fs = { writeFileSync, renameSync, ...io };
  unchanged();
  const tmp = join(dirname(file), `.${basename(file)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx' });   // wx: never writes through something already at that name
    for (let tries = 1; ; tries++) {
      try { fs.renameSync(tmp, file); return; } catch (e) {
        if (!BUSY.includes(e.code) || tries >= 20) throw e;
        yield Math.min(10 * tries, 100);
        unchanged();
      }
    }
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* report the first error */ }
    if (BUSY.includes(e.code)) throw new FileLockError('locked', `${inUse}: ${file}`, { cause: e });
    throw e;
  }
}

export const writeSafely = (file, text, options) => runSync(write(file, text, options));
export const writeSafelyAsync = (file, text, options) => runAsync(write(file, text, options));
