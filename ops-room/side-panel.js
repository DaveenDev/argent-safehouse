// The right-hand panel: a tab strip (Comms Hub, Roster, Activity) and a drag handle on its left edge.
// Pure rules live in side-state.js. The selected tab and the width are remembered in localStorage.
import { clampPanelWidth, normalizeTab, nextTab, SIDE_MIN, SIDE_DEFAULT } from './side-state.js';

const LS_TAB = 'argent.side.tab2';   // a remembered "briefing" (the old default) falls back to Comms Hub (ARG-083)
const LS_W = 'argent.side.w';
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode: fine */ } };

export function mountSidePanel(doc = document) {
  const win = doc.defaultView;
  const side = doc.getElementById('side');
  const grip = doc.getElementById('side-grip');
  const tabEls = [...side.querySelectorAll('[role="tab"]')];
  const subs = new Set();
  let tab = normalizeTab(lsGet(LS_TAB));
  let want = Number(lsGet(LS_W)) || SIDE_DEFAULT;     // what the boss asked for; the window may cap what is shown
  let shown = clampPanelWidth(want, win.innerWidth);

  function paintTabs() {
    for (const b of tabEls) {
      const on = b.dataset.tab === tab;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      const pane = doc.getElementById(b.getAttribute('aria-controls'));
      if (pane) pane.hidden = !on;
    }
  }
  function select(next, { focus = false, save = true } = {}) {
    const t = normalizeTab(next);
    const changed = t !== tab;
    tab = t;
    paintTabs();
    if (save) lsSet(LS_TAB, tab);
    if (focus) tabEls.find((b) => b.dataset.tab === tab)?.focus();
    if (changed) for (const cb of subs) { try { cb(tab); } catch { /* a bad listener must not break the tabs */ } }
  }
  const names = tabEls.map((b) => b.dataset.tab);
  side.querySelector('[role="tablist"]').addEventListener('click', (ev) => {
    const b = ev.target.closest('[role="tab"]');
    if (b) select(b.dataset.tab);
  });
  side.querySelector('[role="tablist"]').addEventListener('keydown', (ev) => {
    const to = nextTab(tab, ev.key, names);
    if (!to) return;
    ev.preventDefault();
    select(to, { focus: true });      // automatic activation: four tabs, and switching is cheap
  });

  function setWidth(w, save) {
    if (w !== undefined) want = w;
    shown = clampPanelWidth(want, win.innerWidth);
    if (w !== undefined) want = shown;       // a drag or key press becomes the new wish
    doc.documentElement.style.setProperty('--side-w', `${shown}px`);
    grip.setAttribute('aria-valuenow', String(shown));
    grip.setAttribute('aria-valuemax', String(clampPanelWidth(1e6, win.innerWidth)));
    if (save) lsSet(LS_W, String(shown));
  }
  win.addEventListener('resize', () => setWidth(undefined, false));

  let drag = null;
  grip.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    drag = { x: ev.clientX, w: shown };
    grip.setPointerCapture(ev.pointerId);
    side.classList.add('resizing');
    ev.preventDefault();
  });
  grip.addEventListener('pointermove', (ev) => { if (drag) setWidth(drag.w + (drag.x - ev.clientX), false); });
  const endDrag = () => { if (!drag) return; drag = null; side.classList.remove('resizing'); lsSet(LS_W, String(shown)); };
  grip.addEventListener('pointerup', endDrag);
  grip.addEventListener('pointercancel', endDrag);
  grip.addEventListener('keydown', (ev) => {
    const step = ev.shiftKey ? 96 : 24;
    if (ev.key === 'ArrowLeft') setWidth(shown + step, true);
    else if (ev.key === 'ArrowRight') setWidth(shown - step, true);
    else if (ev.key === 'Home') setWidth(1e6, true);     // widest allowed
    else if (ev.key === 'End') setWidth(SIDE_MIN, true);
    else return;
    ev.preventDefault();
  });

  grip.setAttribute('aria-valuemin', String(SIDE_MIN));
  paintTabs();
  setWidth(undefined, false);
  return {
    current: () => tab,
    select,
    onChange: (cb) => { subs.add(cb); return () => subs.delete(cb); },
  };
}
