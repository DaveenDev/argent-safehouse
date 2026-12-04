// The recorded demo run (local only, never touches the Wire). The toggle and its badge, with their dependencies passed in so a test
// can drive them without a browser. Demo session ids all start with DEMO_PREFIX; the Wire never makes such an id (see liveEvents).
export const DEMO_PREFIX = 'demo:';

export const isDemoSession = (id) => String(id ?? '').startsWith(DEMO_PREFIX);

/** Events that came from the Wire, without any whose session id wears the demo prefix: only a demo run may use it. */
export const liveEvents = (list) => (Array.isArray(list) ? list : []).filter((e) => !isDemoSession(e?.session));

/**
 * deps: button, badge (elements), loadText() -> the recording as text, onEvent(ev), sessionIds() -> current session ids,
 * and optionally setTimer / clearTimer / now. Returns { toggle, running, loading }.
 */
export function createDemo({ button, badge, loadText, onEvent, sessionIds, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now }) {
  let timers = [], loading = false;
  const rest = () => { timers = []; button.textContent = '▶ Demo'; badge.hidden = true; };

  async function toggle() {
    if (loading) return;                      // a second click while the recording loads must not start a second run
    if (timers.length) {
      timers.forEach(clearTimer); timers = [];
      for (const id of sessionIds().filter(isDemoSession)) onEvent({ event: 'SessionEnd', session: id });
      rest();
      return;
    }
    loading = true;
    let text;
    try { text = await loadText(); } catch { return; } finally { loading = false; }
    const events = text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//')).map((l) => JSON.parse(l));
    const t0 = events[0]?.at ?? 0;
    const run = now().toString(36).slice(-4);
    button.textContent = '■ Stop demo';
    badge.hidden = false;
    for (const ev of events) timers.push(setTimer(() => onEvent({ ...ev, session: `${DEMO_PREFIX}${run}:${ev.session}` }), (ev.at ?? t0) - t0));
    const last = (events.at(-1)?.at ?? t0) - t0;
    timers.push(setTimer(rest, last + 6000));
  }

  return { toggle, running: () => timers.length > 0, loading: () => loading };
}
