// The only native powers the Ops Room page gets in the desktop app. Each one is a fixed request that desktop/main.mjs
// checks again (sender must be the Wire's own room; tool and action must be in the Wire's LAUNCH table).
// Sandboxed preloads are CommonJS and can only use contextBridge and ipcRenderer.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('argentDesktop', Object.freeze({
  /** Open a terminal window of the user's own running a login or logout. -> Promise<{ ok, error? }> */
  openTerminal: (tool, action) => ipcRenderer.invoke('argent:open-terminal', String(tool), String(action)),
  /** Ask for a desktop notification about an account event (fixed kinds; the text is written by the app, not the page). */
  notify: (kind, tool) => ipcRenderer.invoke('argent:notify', String(kind), String(tool)),
  /** Restart the Wire (stop it if it runs, start it, reload the room). Takes no arguments. -> Promise<{ ok, error? }> */
  restartWire: () => ipcRenderer.invoke('argent:restart-wire'),
  /** The tray or a notification asks the room to open the Accounts panel. */
  onOpenAccounts: (cb) => { if (typeof cb === 'function') ipcRenderer.on('argent:open-accounts', () => cb()); },
}));
