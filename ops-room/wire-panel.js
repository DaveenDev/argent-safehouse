// The Wire in the right panel's Activity tab (ARG-075; it was a disclosure in a report panel under the office): the
// "Technical activity" list of raw Wire events, seen only while that tab is chosen, and the "i" info popover.
// The ticker's content and aria-live are main.js's business and are not touched here.

/** `side` is the right panel (side-panel.js). onOpen() runs each time the Activity tab is chosen: main.js mutes the live region,
 *  so opening the tab never reads the list's history out. */
export function mountWirePanel(doc = document, { side, onOpen } = {}) {
  const win = doc.defaultView;
  side?.onChange((tab) => { if (tab === 'activity') onOpen?.(); });

  // "i" popover: shows on hover and on keyboard focus, stays while the pointer is over it, a click pins it (touch), Esc closes.
  const wrap = doc.getElementById('wire-info-wrap');
  const btn = doc.getElementById('wire-info');
  const tip = doc.getElementById('wire-info-tip');
  let pinned = false;
  const show = (on) => { tip.hidden = !on; btn.setAttribute('aria-expanded', String(on)); if (!on) pinned = false; };
  wrap.addEventListener('mouseenter', () => show(true));
  wrap.addEventListener('mouseleave', () => { if (!pinned && !wrap.contains(doc.activeElement)) show(false); });
  btn.addEventListener('focus', () => show(true));
  btn.addEventListener('blur', () => { if (!pinned) show(false); });
  btn.addEventListener('click', () => { const on = !pinned; show(on); pinned = on; });      // click pins it open (touch has no hover)
  doc.addEventListener('click', (ev) => { if (pinned && !wrap.contains(ev.target)) show(false); });
  win.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || tip.hidden) return;
    show(false);
    ev.preventDefault();                                // main.js ignores a handled Esc, so the Tactical room stays open
  });
  show(false);
}
