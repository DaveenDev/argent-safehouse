// window.argentDesktop for the Tauri shell: the same four calls as the Electron preload (desktop/preload.cjs), so the
// Ops Room needs no change. main.rs injects this as an initialization script with the Wire port put in for
// __ARGENT_PORT__ (a number it parsed itself). It only runs in the main frame and only defines the bridge on the Wire's
// own room; every command checks the caller again on the native side, and the runtime capability only lets
// http://127.0.0.1:<port>/ reach these commands.
(() => {
  const PORT = '__ARGENT_PORT__';
  const w = window;
  if (w.top !== w || w.location.protocol !== 'http:' || w.location.hostname !== '127.0.0.1' || w.location.port !== PORT) return;
  const t = w.__TAURI_INTERNALS__;
  if (!t || typeof t.invoke !== 'function' || typeof t.transformCallback !== 'function') return;
  const invoke = t.invoke.bind(t);
  const listen = t.transformCallback.bind(t);
  // Commands answer [ok, text]: text is the error, or the command line that open_terminal ran.
  const result = (key) => (pair) => (Array.isArray(pair) && pair[0] === true
    ? (key ? { ok: true, [key]: String(pair[1]) } : { ok: true })
    : { ok: false, error: String(Array.isArray(pair) ? pair[1] : 'refused') });
  Object.defineProperty(w, 'argentDesktop', {
    enumerable: true, configurable: false, writable: false,
    value: Object.freeze({
      /** Open a terminal window of the user's own running a login or logout. -> Promise<{ ok, command?, error? }> */
      openTerminal: (tool, action) => invoke('open_terminal', { tool: String(tool), action: String(action) }).then(result('command')),
      /** Ask for a desktop notification about an account event (fixed kinds; the text is written by the app). -> Promise<boolean> */
      notify: (kind, tool) => invoke('notify', { kind: String(kind), tool: String(tool) }).then((v) => v === true),
      /** Start the Wire if it is down, then reload the room. Takes no arguments. -> Promise<{ ok, error? }> */
      restartWire: () => invoke('restart_wire').then(result(null)),
      /** The tray asks the room to open the Accounts panel. */
      onOpenAccounts: (cb) => {
        if (typeof cb !== 'function') return;
        invoke('plugin:event|listen', { event: 'argent:open-accounts', target: { kind: 'Any' }, handler: listen(() => cb()) }).catch(() => {});
      },
    }),
  });
})();
