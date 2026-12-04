// Range settings: on the Settings page (Training Range on/off, Idle after 10/20/60 s), kept in localStorage.
import { IDLE_AFTER_MS } from './range.js';
import { reducedMotion } from './motion.js';

const KEY = 'argent.rangeSettings';
const CHOICES = [10, 20, 60];

/** Training is decorative movement: off by default under reduced motion (a saved choice still wins). */
export function loadRangeSettings(calm = reducedMotion()) {
  const out = { enabled: !calm, idleAfterMs: IDLE_AFTER_MS };
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (o && typeof o.enabled === 'boolean') out.enabled = o.enabled;
    if (o && CHOICES.includes(o.idleAfterMs / 1000)) out.idleAfterMs = o.idleAfterMs;
  } catch { /* no storage or bad JSON: defaults */ }
  return out;
}

function save(range) {
  try { localStorage.setItem(KEY, JSON.stringify({ enabled: range.enabled, idleAfterMs: range.idleAfterMs })); } catch { /* private mode: fine */ }
}

/** Wire the Settings page's checkbox and select (ids: range-on, range-idle). The checkbox also switches the pickleball court (court.js, 1v1 games) when `court` is given. */
export function mountRangeSettings(range, $, court = null) {
  const on = $('range-on'), idle = $('range-idle');
  on.checked = range.enabled;
  idle.value = String(range.idleAfterMs / 1000);
  on.addEventListener('change', () => { range.setEnabled(on.checked); court?.setEnabled(on.checked); save(range); });
  idle.addEventListener('change', () => { range.setIdleAfter(Number(idle.value) * 1000); save(range); });
}
