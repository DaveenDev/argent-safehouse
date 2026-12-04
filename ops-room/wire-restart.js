// "Restart the Wire" button for the header, desktop app only. The desktop shell (desktop/preload.cjs) offers one fixed
// request, argentDesktop.restartWire(); in a plain browser there is no bridge, so the button never shows.
// The core (wireRestartView, restartReason) is pure; mountWireRestart builds the button from JS.

/** Plain words for a failed restart (the shell's error codes). */
export function restartReason(error) {
  switch (error) {
    case 'busy': return 'A restart is already running.';
    case 'refused': return 'The app refused the request.';
    case 'node-missing': return 'Node.js 20 or newer was not found on this computer.';
    case 'start-failed': return 'The Wire did not start. Its log in the logs folder says why.';
    default: return typeof error === 'string' && error ? error : 'The Wire could not be restarted.';
  }
}

/** What the button shows. { show, disabled, label, title } */
export function wireRestartView({ live, hasBridge, busy = false, error = '' }) {
  if (live || !hasBridge) return { show: false, disabled: false, label: 'Restart the Wire', title: hasBridge || live ? '' : 'The Wire is offline. Start it again with the argent command in a terminal.' };
  if (busy) return { show: true, disabled: true, label: 'Restarting…', title: 'Restarting the Wire' };
  return { show: true, disabled: false, label: 'Restart the Wire', title: error ? `Last try failed: ${error}` : 'Starts the Wire if it is down, then reloads the room' };
}

/**
 * Put the button next to `anchor` (the connection badge). Returns { setLive(live) }.
 * `bridge` is window.argentDesktop (may be undefined); `doc` is the document.
 */
export function mountWireRestart({ doc, anchor, bridge, onError = () => {} }) {
  const hasBridge = typeof bridge?.restartWire === 'function';
  let live = true, busy = false, error = '';
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.id = 'wire-restart';
  btn.hidden = true;
  const note = doc.createElement('span');                        // the reason a restart failed, in plain words
  note.id = 'wire-restart-note'; note.setAttribute('role', 'status'); note.hidden = true;
  anchor?.after?.(btn, note);
  const paint = () => {
    const v = wireRestartView({ live, hasBridge, busy, error });
    btn.hidden = !v.show; btn.disabled = v.disabled; btn.textContent = v.label; btn.title = v.title;
    note.textContent = v.show && !busy ? error : ''; note.hidden = !note.textContent;
    if (!hasBridge && anchor) anchor.title = v.title;          // plain browser: a hint on the badge, no button
  };
  btn.addEventListener('click', async () => {
    if (busy) return;
    busy = true; error = ''; paint();
    try {
      const r = await bridge.restartWire();
      if (!r?.ok) { error = restartReason(r?.error); onError(error); }
    } catch { error = restartReason(''); onError(error); }
    busy = false; paint();
  });
  paint();
  return { setLive(v) { live = !!v; paint(); } };
}
