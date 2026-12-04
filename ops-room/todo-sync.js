// The Handler to-do list, live in the Ops Room (no DOM; the Wire client, the clock and the Handler's status are injected,
// so the whole loop is tested in node with fakes: tests/todo-state.test.mjs).
// It polls the Wire (the file may be edited from outside at any time), captures @handler orders, and hands the oldest
// item to the Handler when it is quiet, one at a time. A dispatch is claimed on the Wire first (todo -> doing, only if it
// is still todo), so a second tab or a page reload can never send the same item twice; sentAt is stamped once the text has
// really been written, so a claim that never got sent goes back to the list instead of being counted as done.
import { WireRestartedError } from './console-api.js';
import { cleanItems, dispatchDecision, dispatchText, trackStep, adoptStep, staleClaim, COOLDOWN_MS } from './todo-state.js';

export const POLL_MS = 2000;
export const POLL_HIDDEN_MS = 10000;
export const TICK_MS = 500;

/**
 * @param api         todoApi(...): list / add / setStatus / remove
 * @param handler     () => { running, waiting, s, queued, probable }  the Handler's state right now
 * @param send        async (text) => { mode }  the Handler's terminal path (hold / permission rules apply). 'sent' is success.
 * @param onChange    (items, { error }) when the list (or the file's error) changes
 * @param canDispatch () => bool  only the tab that holds the dispatch lock acts on the list (todo-leader.js); the others just show it
 */
export function createTodoSync({ api, handler, send, onChange, visible = () => true, canDispatch = () => true, onStop, now = Date.now, setTimer = setInterval, clearTimer = clearInterval } = {}) {
  let items = [], error = null, sig = '';
  let lastFetch = -Infinity, busy = false, dead = false, timer = null;
  let tracked = null;                       // id of the item this page handed to the Handler and is waiting on
  let startedWork = false;                  // the status line showed Working or Done since that item went out
  let cooldownUntil = 0, runningSince = 0, idleSince = 0;

  const emit = () => {
    const k = JSON.stringify([items, error]);
    if (k !== sig) { sig = k; onChange?.(items.slice(), { error }); }
  };
  const set = (list, err = null) => { items = cleanItems(list); error = err; emit(); };
  const patch = (item) => {                 // one item came back from a POST: merge it without waiting for the next poll
    const [clean] = cleanItems(item ? [item] : []);
    if (!clean) return;
    const i = items.findIndex((x) => x.id === clean.id);
    items = i < 0 ? [...items, clean] : items.map((x, n) => (n === i ? clean : x));
    emit();
  };
  const gone = (err) => { if (err instanceof WireRestartedError) stop(); };   // new token: the page needs a reload

  async function refresh() {
    try { const r = await api.list(); set(r?.items, typeof r?.error === 'string' ? r.error : null); }
    catch (err) { gone(err); }
  }
  async function mark(id, status, expect, sent = false) {
    try { patch((await api.setStatus(id, status, expect, sent))?.item); return true; }
    catch (err) { gone(err); lastFetch = -Infinity; return false; }       // look again at the next tick
  }

  async function dispatch(next) {
    try { patch((await api.setStatus(next.id, 'doing', 'todo'))?.item); }   // the claim: only one page can win it
    catch (err) {                            // lost the claim (409, 404): look at the list again; the Wire is down: wait a little
      gone(err);
      if (err?.status) lastFetch = -Infinity; else cooldownUntil = now() + 5000;
      return;
    }
    tracked = next.id; startedWork = false;
    let r;
    try { r = await send(dispatchText(next)); } catch { r = { mode: 'error' }; }
    if (r?.mode !== 'sent') {                // held by a dialog that just opened, Handler off, write failed: back to the list
      tracked = null;
      cooldownUntil = now() + COOLDOWN_MS;
      await mark(next.id, 'todo');
      return;
    }
    await mark(next.id, 'doing', undefined, true);   // it is in the Handler's terminal now: stamp sentAt
  }

  async function step() {
    const h = handler() ?? {}, t = now();
    if (h.running) runningSince ||= t; else runningSince = 0;
    if (tracked) {
      const it = items.find((i) => i.id === tracked);
      if (!it || it.status !== 'doing') { tracked = null; return; }       // removed or changed from outside: let go
      if (!it.sentAt) await mark(it.id, 'doing', undefined, true);         // the stamp did not get through the first time
      if (h.s === 'working' || h.s === 'done') startedWork = true;
      const a = trackStep(h, startedWork);
      if (a === 'wait') return;
      tracked = null;
      if (a === 'revert') cooldownUntil = t + COOLDOWN_MS;                 // never started (Sent fell back to Idle) or the Handler stopped: not done
      await mark(it.id, a === 'done' ? 'done' : 'todo');
      return;
    }
    if (!canDispatch()) { idleSince = 0; return; }                         // another tab owns the list's actions
    const doing = items.find((i) => i.status === 'doing');
    if (doing) {
      if (staleClaim(doing, t)) { await mark(doing.id, 'todo'); return; }  // claimed, never sent, the claimer is gone: back on the list
      if (!doing.sentAt) return;                                           // a fresh claim: its owner is still writing
      // sent by an earlier page: finished once the Handler has been quiet a while
      const a = adoptStep({ handler: h, idleSince, now: t });
      idleSince = a.idleSince;
      if (a.done) { idleSince = 0; await mark(doing.id, 'done'); }
      return;
    }
    idleSince = 0;
    const next = dispatchDecision({ items, handler: h, now: t, runningSince, cooldownUntil });
    if (next) await dispatch(next);
  }

  async function tick() {
    if (busy || dead) return;
    busy = true;
    try {
      const t = now();
      if (t - lastFetch >= (visible() ? POLL_MS : POLL_HIDDEN_MS)) { lastFetch = t; await refresh(); }
      if (!dead) await step();
    } catch { /* never stop the loop */ }
    finally { busy = false; }
  }

  function stop() { dead = true; if (timer) clearTimer(timer); timer = null; try { onStop?.(); } catch { /* ignore */ } }

  return {
    start() { if (timer || dead) return; timer = setTimer(tick, TICK_MS); timer?.unref?.(); tick(); },
    stop, tick,
    items: () => items.slice(),
    /** A message for the Handler becomes a to-do. true when the Wire took it (the caller then does not send it itself). */
    async capture(text) {
      if (dead) return false;
      try { patch((await api.add(text))?.item); }
      catch (err) { gone(err); return false; }
      tick();                                // idle Handler: it goes out right away (from the tab that owns dispatching)
      return true;
    },
    async remove(id) {
      if (tracked === id) tracked = null;
      items = items.filter((i) => i.id !== id); emit();
      try { await api.remove(id); } catch (err) { gone(err); lastFetch = -Infinity; }
    },
  };
}
