// Issues tray: the status line and the outbox, pure (no DOM, injected clock). Tested in tests/issues-flow.test.mjs.
//
// Status line: idle -> Sent (message went to the Handler terminal) -> Working (the Handler's UserPromptSubmit hook
// event arrived) -> Done (its Stop event arrived) -> idle. Messages are queued while a turn runs and are sent when it is
// done. A message queued while a permission dialog is open, or when the boss pressed Stop, is HELD: it never goes out
// on its own. The boss presses Send or Discard / Clear queue. Nothing here answers a permission dialog.
export const DONE_HOLD_MS = 2500;
export const DONE_HOLD_QUEUED_MS = 900;
export const STOP_WAIT_MS = 2000;           // longest Stop waits for an in-flight write before it sends Esc anyway
export const WRITE_WAIT_MS = 10000;         // longest a new write waits for the previous one before it goes anyway
export const SENT_TIMEOUT_MS = 20000;     // no hook event and no terminal output came back: last resort, stop showing "Sent"
export const ECHO_MS = 800;               // terminal output this soon after our write is the echo of what we typed, not the Handler working
export const HOOK_SILENCE_MS = 30000;    // hooks drove the turn but nothing (no hook event, no terminal output) arrived this long: the Stop was lost, finish as "Probably done"
export const QUIET_MS = 3000;             // fallback only: the Handler terminal was silent this long, so the turn is over

/** Wait for `p` (a promise, or anything) at most `ms`; never rejects. */
async function settle(p, ms) {
  let timer;
  const cap = new Promise((r) => { timer = setTimeout(r, ms); });
  try { await Promise.race([Promise.resolve(p).catch(() => {}), cap]); } finally { clearTimeout(timer); }
}

/**
 * @param send      async (text) -> { mode: 'sent' | 'disabled' | 'error' | ... } (the prompt bar's raw send path)
 * @param interrupt  async () -> void (Esc into the Handler terminal)
 * @param onDelivered(effects) / onDone(effects)   status changes for the issues a message was about
 * @param onChange(view)
 */
export function createFlow({ send, interrupt, clearInput, onDelivered, onDone, onAbandon, onChange, now = Date.now } = {}) {
  let s = 'idle', t0 = 0, doneAt = 0, current = null, waiting = false, lastSent = '';
  let queue = [], inflight = null, stopping = null;
  let sendingQueued = false;
  let probable = false, dirtyInput = 0;                    // probable: the Done was guessed from silence; dirtyInput: Esc may have left text in the input box
  let writeDoneAt = -1, lastOutput = 0, lastHook = 0, viaOutput = false;   // terminal-activity fallback (see onOutput); -1: no write finished yet
  const clearActivity = () => { writeDoneAt = -1; lastOutput = 0; lastHook = 0; viaOutput = false; };
  const lines = (m) => String(m ?? '').split('\n').length;
  const view = () => ({
    s, t0, waiting, lastSent, probable: probable && s === 'done',
    queued: queue.length,
    canStop: s === 'sent' || s === 'working',
    // never while a permission dialog is open: Send is for after it is answered
    canSendQueued: queue.length > 0 && !waiting && !stopping && !sendingQueued && !(inflight && s !== 'idle') && (queue[0].held || s === 'idle' || s === 'done'),
    canClear: queue.length > 0,
  });
  const emit = () => onChange?.(view());
  const abandon = (job) => { if (job) onAbandon?.(job.effects ?? []); };      // the turn never ran: undo "in progress"

  async function deliver(job) {
    if (current && current !== job) abandon(current);   // a turn we were tracking is replaced: it must not stay "in progress" forever
    clearActivity();                                 // a new turn: the quiet timer starts over
    s = 'sent'; t0 = now(); current = job;           // claimed before the await: a second submit queues instead of racing
    emit();
    const prev = inflight;                           // writes are serialized: text, pause and Enter of one message never mix with the next
    const p = (async () => {
      if (prev) await settle(prev, WRITE_WAIT_MS);
      if (dirtyInput) { const n = dirtyInput; dirtyInput = 0; await settle(clearInput?.(n), STOP_WAIT_MS); }   // after a Stop: wipe the prompt Claude Code put back
      try { return await send(job.msg); } catch { return { mode: 'error' }; }
    })();
    inflight = p;
    const r = await p;
    if (inflight === p) inflight = null;
    if (current !== job) { emit(); return r; }       // Stop was pressed meanwhile: its Esc came after the write finished
    if (r?.mode === 'sent') { writeDoneAt = now(); lastSent = job.msg; onDelivered?.(job.effects ?? []); }
    else { s = 'idle'; current = null; }
    emit();
    return r;
  }

  /** The turn is over (a Stop event or the quiet timer, whichever comes first: once only). */
  function finish(fromOutput = false) {
    if (s !== 'working') return;
    const job = current; current = null; s = 'done'; t0 = 0; doneAt = now(); clearActivity();
    probable = fromOutput;
    // A Done guessed from a quiet terminal may be a dialog waiting for the boss: it never releases the queue on its own,
    // an Enter typed into a dialog could answer it. Only a hook Stop does that.
    if (fromOutput) hold();
    onDone?.(job?.effects ?? []);
    emit();
  }
  const busy = () => s === 'sent' || s === 'working';
  const hold = () => { for (const j of queue) j.held = true; };

  return {
    /** job = { msg, effects: [{ n, verb }] }. Resolves { mode: 'queued' } or the send result. */
    async submit(job) {
      if (!job?.msg) return { mode: 'empty' };
      if (job.msg === current?.msg || queue.some((j) => j.msg === job.msg)) return { mode: 'duplicate' };   // a double click
      // while "Probably done" shows, the quiet terminal may be a dialog: a direct send is held too, the boss presses Send
      if (waiting || stopping || (probable && s === 'done')) { queue.push({ ...job, held: true }); emit(); return { mode: 'queued' }; }   // while Esc is on its way, nothing goes out
      if (busy()) { queue.push({ ...job, held: false }); emit(); return { mode: 'queued' }; }
      const r = await deliver(job);
      if (r?.mode === 'hold') { queue.push({ ...job, held: true }); emit(); return { mode: 'queued' }; }   // the dialog opened a moment ago
      return r;
    },
    /** `waiting`: the Handler sits on a permission dialog. Opening one holds everything already queued. */
    setWaiting(w) {
      w = !!w; if (w === waiting) return;
      waiting = w; if (w) hold(); else if (s === 'working') lastOutput = now();   // answered: the quiet timer starts fresh
      emit();
    },
    /** The Handler is not running: nothing is in flight any more. */
    reset() { const job = current; s = 'idle'; current = null; t0 = 0; clearActivity(); abandon(job); emit(); },
    /** kind: 'prompt' (UserPromptSubmit of the Handler's session) or 'stop' (its Stop). */
    onEvent(kind) {
      if (kind === 'prompt' && s === 'sent') { s = 'working'; t0 = now(); viaOutput = false; lastHook = t0; emit(); }
      else if (kind === 'activity') { if (s === 'working') lastHook = now(); }     // any other hook event of the Handler's session: the turn is alive
      else if (kind === 'prompt' && s === 'working') { viaOutput = false; lastHook = now(); }      // hooks do work: they decide when the turn ends, not the quiet timer
      // a Stop while the turn is tracked by output only may be the late Stop of the previous turn: the quiet timer ends this one
      else if (kind === 'stop' && s === 'working' && !viaOutput) finish();
    },
    /**
     * Fallback signal for when the hook events never reach the Wire: the Handler terminal printed something.
     * Output while no turn is tracked, while the write is still going, or in the first ECHO_MS after it (our own echo and
     * the redraw of the input box) does not count. The first output after that is Working; every later one keeps it alive.
     */
    onOutput() {
      const t = now();
      if (s === 'working') { lastOutput = t; return; }
      if (s !== 'sent' || inflight || writeDoneAt < 0 || t - writeDoneAt < ECHO_MS) return;
      s = 'working'; t0 = t; lastOutput = t; viaOutput = true; emit();
    },
    /** Called every few hundred ms: Done fades to idle, the next queued message goes out, a silent Sent expires. */
    tick() {
      const t = now();
      if (s === 'working' && viaOutput && !waiting && t - lastOutput >= QUIET_MS) finish(true);     // quiet for a while: the turn is over
      else if (s === 'working' && !viaOutput && !waiting && t - Math.max(t0, lastHook, lastOutput) >= HOOK_SILENCE_MS) finish(true);   // the hook Stop was lost: never auto-sends the queue
      else if (s === 'done') {
        const next = queue[0] && !queue[0].held && !waiting;
        if (t - doneAt >= (next ? DONE_HOLD_QUEUED_MS : DONE_HOLD_MS)) {
          if (next) { const job = queue.shift(); deliver(job).then((r) => { if (r?.mode !== 'sent' && s === 'idle') { queue.unshift({ ...job, held: true }); emit(); } }); }
          else { s = 'idle'; emit(); }
        }
      } else if (s === 'sent' && t - t0 >= SENT_TIMEOUT_MS) { const job = current; s = 'idle'; current = null; abandon(job); emit(); }
    },
    /** Stop: Esc to the Handler. What is queued is held, the boss decides (Send / Clear queue). */
    async stop() {
      if (!busy()) return;
      const job = current, wait = inflight;
      s = 'idle'; current = null; t0 = 0; clearActivity(); hold(); abandon(job); emit();
      const mine = stopping = (async () => {
        try {
          if (wait) await settle(wait, STOP_WAIT_MS);   // the text and its Enter are two writes: Esc must not land between them, but a hung request must not block Stop
          await settle(interrupt?.(), STOP_WAIT_MS);    // ...and a hung Esc must not wedge the tray either
          dirtyInput = lines(job?.msg) + 1;             // Claude Code puts an interrupted prompt back in its input box: one Ctrl+U per line (+1 spare) wipes it before the next message
        } catch { /* the Handler terminal is gone: nothing to interrupt */ }
      })();
      await mine;
      if (stopping === mine) { stopping = null; emit(); }
    },
    /** Send the first queued message now, whatever the Handler is doing (the boss asked). */
    async sendQueued() {
      if (sendingQueued || (inflight && s !== 'idle')) return { mode: 'busy' };      // a write is already on its way: one click, one message
      sendingQueued = true;
      try {
        if (stopping) await stopping;
        const job = queue.shift();
        if (!job) return { mode: 'empty' };
        const r = await deliver(job);
        if (r?.mode !== 'sent') { queue.unshift({ ...job, held: true }); emit(); }     // could not send (Handler off): keep it
        return r;
      } finally { sendingQueued = false; emit(); }
    },
    clearQueue() { queue = []; emit(); },
    /** Take back the queued jobs with exactly this message (the to-do dispatcher's held send); every other queued job stays. Returns how many. */
    dropQueued(msg) { const n = queue.length; queue = queue.filter((j) => j.msg !== msg); if (queue.length !== n) emit(); return n - queue.length; },
    view,
    queued: () => queue.map((j) => j.msg),
  };
}

/** Seconds shown next to "Handler working". */
export const elapsedSeconds = (t0, t) => Math.max(0, Math.floor((t - t0) / 1000));
