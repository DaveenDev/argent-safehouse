// Stop the Wire. It runs hidden and detached, so it has no window to close. The Wire writes logs/wire.pid when it starts
// (wire/server.mjs); this reads it and ends that one process. Nothing else is ever signalled.
import { readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** { pid, port, started } from <appRoot>/logs/wire.pid, or null when missing or malformed. */
export function readWirePid(appRoot) {
  try {
    const j = JSON.parse(readFileSync(join(appRoot, 'logs', 'wire.pid'), 'utf8'));
    return Number.isInteger(j.pid) && j.pid > 1 && Number.isInteger(j.port) ? j : null;
  } catch { return null; }
}

/**
 * Stop the Wire on `port`. It only signals the pid in the pidfile, and only if that pid is alive, the pidfile names this
 * port, and something answers on the port: a stale pidfile whose number was reused by another program is left alone.
 * Resolves { stopped: true } or { stopped: false, reason: 'no-pidfile' | 'other-port' | 'not-running' | 'not-answering' | 'still-running' }.
 */
export async function stopWire({ appRoot, port, probeImpl, kill = (pid) => process.kill(pid), alive = isAlive, waitMs = 5000, pollMs = 150 }) {
  const info = readWirePid(appRoot);
  if (!info) return { stopped: false, reason: 'no-pidfile' };
  if (info.port !== port) return { stopped: false, reason: 'other-port' };
  if (!alive(info.pid)) return { stopped: false, reason: 'not-running' };
  if (!(await probeImpl(port))) return { stopped: false, reason: 'not-answering' };
  try { kill(info.pid); } catch { return { stopped: false, reason: 'not-running' }; }
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await sleep(pollMs);
    if (!(await probeImpl(port))) { try { unlinkSync(join(appRoot, 'logs', 'wire.pid')); } catch { /* already gone */ } return { stopped: true }; }   // a killed process runs no exit handler
  }
  return { stopped: false, reason: 'still-running' };
}

/**
 * What a fresh app launch does about the Wire: one that answers is stopped and started again (so it runs this app's code),
 * one that does not is started. If the stop fails (no pidfile, other port, ...) the running Wire is kept and the app still
 * opens. A Wire is never stopped when it could not be started again (`canStart()` false: no Node): it is kept with
 * reason 'node-missing'. If the stop fails but the Wire has gone away meanwhile, it is started.
 * `stop()` -> { stopped, reason? }, `start()` -> { ok, error? }. Resolves { ok, kept?, reason?, error? }.
 */
export async function freshStart({ probe, stop, start, canStart = () => true }) {
  if (await probe()) {
    if (!canStart()) return { ok: true, kept: true, reason: 'node-missing' };
    const r = await stop();
    if (!r.stopped && await probe()) return { ok: true, kept: true, reason: r.reason };
  }
  const s = await start();
  return s.ok ? { ok: true } : { ok: false, error: s.error };
}

/** A restart from the tray: like freshStart, but a failed stop is an error, since the user asked for it. */
export async function restartNow({ probe, stop, start, canStart = () => true }) {
  if (await probe()) {
    if (!canStart()) return { ok: false, error: describeStop('node-missing') };
    const r = await stop();
    if (!r.stopped && await probe()) return { ok: false, error: describeStop(r.reason) };
  }
  const s = await start();
  return s.ok ? { ok: true } : { ok: false, error: s.error };
}

/** What the Ops Room button does: never stops a running Wire. Up -> nothing to do (the caller reloads the room, which
 *  cures a stale token); down -> start it. Resolves { ok, error? }. */
export async function recoverFromPage({ probe, start }) {
  if (await probe()) return { ok: true };
  const s = await start();
  return s.ok ? { ok: true } : { ok: false, error: s.error };
}

/** One Wire job at a time (launch, load recovery, tray, page): a job asked for while another runs is not run and gets
 *  { ok: false, error: 'busy' }. */
export function createLock() {
  let busy = false;
  return { async run(fn) {
    if (busy) return { ok: false, error: 'busy' };
    busy = true;
    try { return await fn(); } finally { busy = false; }
  } };
}

/**
 * The handler for the page's restart request. `fromRoom(e)` checks the sender; the page passes nothing that is used.
 * `gate.allow('restart')` is a short cooldown; `recover()` -> { ok, error? }; `reload()` runs after the answer is sent.
 */
export function makeRestartHandler({ fromRoom, recover, reload, gate, schedule = (f) => setTimeout(f, 100) }) {
  return async (e) => {
    if (!fromRoom(e)) return { ok: false, error: 'refused' };
    if (!gate.allow('restart')) return { ok: false, error: 'busy' };
    const r = await recover();
    if (r.ok) schedule(reload);
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  };
}

/**
 * What to tell the user when a fresh launch kept the running Wire instead of restarting it (freshStart's `kept`).
 * `changed`: the app was updated, so that Wire is the previous version. -> { message, detail } for a dialog.
 */
export function keptNotice({ reason, changed = false }) {
  return {
    message: changed ? 'The Wire is still the previous version.' : 'The Wire was not restarted.',
    detail: `${changed ? 'Argent was updated, but the' : 'The'} Wire that is already running could not be restarted. ${describeStop(reason)}\n\n`
      + 'The Ops Room may be out of date until that Wire is replaced. Stop it by hand (close the terminal it runs in, or end its node process in Task Manager), then choose Restart the Wire in the tray menu.',
  };
}

/** Plain words for a failed stop. */
export function describeStop(reason) {
  switch (reason) {
    case 'no-pidfile': return 'This Wire was not started by the app (no logs/wire.pid), so the app cannot tell which process it is. Stop it from the terminal or Task Manager.';
    case 'other-port': return 'The Wire that wrote logs/wire.pid used a different port than this one.';
    case 'not-running': return 'The Wire from logs/wire.pid is not running any more.';
    case 'node-missing': return 'Node.js 20 or newer was not found, so the app could not start the Wire again after stopping it. The Wire was left running.';
    case 'not-answering': return 'Nothing answers on the Wire port, so there is nothing to stop.';
    default: return 'The Wire did not stop in time.';
  }
}
