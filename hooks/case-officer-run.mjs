// Runs the Case Officer's write check under a deadline (used by case-officer-guard.mjs, the PreToolUse hook).
// The check runs in a worker thread (case-officer-worker.mjs), so a check that never ends, even a tight loop that
// never yields to a timer, cannot stop this thread from answering. Anything but a clear "allowed" from the worker is a
// denial: a crash, a missing answer, a worker that cannot start, and running out of time.
// Why an explicit deadline: whether Claude Code lets a write through when a hook times out is not verified, so the guard
// must give its own answer first. The deadline is below the hook's `timeout:` in agents/case-officer.md (a test checks it).
import { Worker } from 'node:worker_threads';

export const GUARD_TIMEOUT_MS = 8000;
const DEFAULT_WORKER = new URL('./case-officer-worker.mjs', import.meta.url);

/** null when the write may go ahead, otherwise the reason it may not. `raw` is the hook's stdin text. */
export function guardedCheck(raw, { timeoutMs = GUARD_TIMEOUT_MS, worker = DEFAULT_WORKER } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let w = null;
    const finish = (why) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (w) w.terminate().catch(() => {});
      resolve(why);
    };
    const timer = setTimeout(() => finish(`the check timed out after ${timeoutMs} ms, so the write is denied.`), timeoutMs);
    try { w = new Worker(worker, { workerData: raw }); } catch (e) { finish(`the write could not be checked (${e.message}).`); return; }
    w.once('message', (answer) => finish(answer && answer.ok === true ? null : String(answer?.why ?? 'the check gave no reason.')));
    w.once('error', (e) => finish(`the write could not be checked (${e?.message ?? e}).`));
    w.once('exit', () => finish('the write could not be checked (the check ended without an answer).'));
  });
}
