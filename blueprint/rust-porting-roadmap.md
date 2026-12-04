# Rust porting roadmap: Electron shell to Tauri v2

> **Plan, not implemented.** Nothing in this file exists in the code yet. It is kept in `blueprint/` at the boss's request
> (2026-12-02, boss-log B-226), beside the as-built [architecture-design.md](architecture-design.md). Every phase below ends
> at a decision the boss takes. Where this plan and the code disagree, the code wins.

**Written:** 2026-12-02 by Forger (mission M-033). **Sources:** the "Electron vs Rust/Tauri" section of
`project-rust-migration.md` (repo root); the Tauri spike findings `spike/tauri-shell/FINDINGS.md` (branch
`mission/forger/tauri-spike`, commit 04c31df, mission M-032); board item ARG-072; `dossier/decisions.md` (2026-12-02, Tauri
spike dependencies); boss-log B-220 (run the spike, keep Electron), B-223 (Rust and build tools install), B-224 (Tauri
dependencies in the spike folder only).

**Status (2026-12-03):** R0 is done. The spike was built and measured (section 1, `spike/tauri-shell/FINDINGS.md`
section 5; Sweeper verified, Counterintel MERGE-OK). Numbers marked "measured" come from that build; numbers for a full
Tauri app with Node bundled are still **expected, not measured**.

---

## 1. Why

The desktop shell (architecture-design.md section 12) is a thin window around the Wire, but Electron ships its own
Chromium and Node. The Wire never runs on Electron's Node (it runs on a separately shipped `node.exe`), so the app carries
two runtimes and the shell is most of the weight.

| Item | Electron today (measured 2026-12-02) | Tauri v2 spike (measured 2026-12-02/03 unless marked) |
|---|---|---|
| Installer | 139 MB | 1.10 MiB NSIS, shell only, no Node (measured); with Node mostly compressed Node (expected, not measured) |
| Unpacked app | 444 MB | 3.06 MiB, one exe, no Node (measured); about 86 MiB with Node (expected, not measured) |
| Shell executable | 239 MB (`Argent Safehouse.exe`) | 3.06 MiB on the system WebView2 (measured) |
| Node runtime shipped | 84 MB (`resources/runtime`), `node.exe` 83 MiB | Same Node, about 83 MiB: this is the floor (not bundled in the spike) |
| Cold start to page loaded | not measured (ARG-081) | 8.6-21.7 s over 3 warm runs, machine at 99-100% CPU (measured; re-measure idle) |
| Idle RAM, HD-3D, 30 s | not measured (ARG-081) | about 405 MB private over 7 processes, mostly WebView2 (measured) |

All three views (2D, 3D, HD-3D) render in WebView2 against the live Wire, with no console errors and no Wire change.

Measured numbers come from the main checkout's `desktop/dist` (spike findings section 2). An earlier figure of 582 MB was the
whole `dist` folder (installer plus unpacked), not the app.

Other reasons from `project-rust-migration.md`: a lighter shell, the web UI stays, the Node runtime stays, Rust handles
only desktop integration, and the move can be incremental. That file calls it "a direction to evaluate, not a command to
rewrite the application immediately". The file is an untracked handoff brief in the main checkout, not in git.

## 2. Target architecture

```
                 ARGENT DESKTOP (Tauri v2 app)
                          │
          ┌───────────────┴────────────────┐
          │                                │
   Web UI (unchanged)               Rust shell (new, thin)
   ops-room/ plain ES modules       window, tray, menu, dialogs,
   served by the Wire,              notifications, single instance,
   loaded as an external URL        open_terminal / notify commands,
   (http://127.0.0.1:<port>/)       Clearance watcher, Wire start/stop
          │                                │
          └───────────────┬────────────────┘
                          │ HTTP + SSE on 127.0.0.1 (as today)
                          ▼
                Argent runtime: Node.js (unchanged)
   wire/ (the Wire), hooks/, bin/ (argent, work, install, launch),
   payload sync and setup helpers, on the shipped node.exe
```

Note: `project-rust-migration.md` draws the web UI as React/TypeScript. The Ops Room is plain ES modules with no framework
or bundler (architecture-design.md section 4); this plan keeps it as it is.

## 3. What stays Node, and why

| Stays Node | Why |
|---|---|
| The Wire (`wire/`) | It is the product's core: routes, guards, redaction, Work Registry, board routes, PTY console. The shell only shows it. Zero-dependency Node is a project constraint |
| Hooks (`hooks/`) | Claude Code runs them on every event; they point at the runtime Node path, which must stay stable (`desktop/main.mjs:28`) |
| CLI (`bin/`) | `argent`, `work`, `install`, `launch`, `pending` work with or without the desktop app |
| Ops Room (`ops-room/`) | The web UI is the same in the browser and in the app; loaded from the Wire, so it needs no change |
| Payload sync, setup, Wire stop (`desktop/payload.mjs`, `setup.mjs`, `wire-control.mjs`, `shell-core.mjs` logic) | They import nothing from Electron and have tests; the preferred design (R1) runs them as a Node helper instead of porting them to Rust |

## 4. Phases

Each phase ends at a **boss decision gate**. READY on a board item is not Clearance; new dependencies need the boss's OK
and a line in `decisions.md`.

### R0: Spike (ARG-072, mission M-032, done 2026-12-03, merged 3fa015f)

Gate result (boss-log B-235): spike merged; R1 is decided after the 1.0.0 launch, once Electron's cold start and idle RAM
are measured the same way (ARG-081). Counterintel Lows L1, L2, L4 (spike FINDINGS) must be fixed in R1.

- **Deliverables:** a throwaway Tauri v2 window in `spike/tauri-shell/` that loads the Wire URL (`WebviewUrl::External`);
  measured installer size, unpacked size, cold start and idle RAM; a check of the 2D, 3D and HD-3D views in WebView2; the
  Electron-to-Tauri map (done: spike findings section 1). Electron and `desktop/` are not touched.
- **Exit criteria:** real numbers from a `tauri build` on this machine replace the expected ones in section 1; the three
  views render in WebView2, or the failures are written down.
- **Gate:** the boss decides go or no-go on the numbers. Merging the spike into `main` is also the boss's call (decisions.md
  2026-12-02).

### R1: Shell parity

- **Deliverables:** a new `desktop-tauri/` beside `desktop/` with: single instance, tray and menu, close-to-tray, dialogs,
  opener, the two commands (`open_terminal`, `notify`) plus the open-accounts event, notifications, and the Clearance
  watcher on the native side. An `initialization_script` defines `window.argentDesktop` over `invoke`, so the Ops Room needs
  no change (the page only reads that object). The Wire is started detached with `std::process::Command` (not the shell
  plugin's sidecar spawn, which likely kills children on exit, not verified, and would break design rules 1 and 11 of the architecture file). Payload sync and setup stay
  on the bundled Node as a helper (thin Rust shell plus Node helper), keeping `shell-core`, `payload`, `setup`,
  `wire-control` and their tests.
- **Gaps to settle:** the three-button setup dialog; notification click; the Windows-only permission handler; a static
  capability against a runtime `ARGENT_PORT`.
- **Exit criteria:** a parity checklist against section 12 of the architecture file, all passing; `npm test` green; the
  Electron app still works.
- **Gate:** Counterintel reviews the capability file and the IPC surface (no open High or Medium finding), then the boss
  decides whether to package it.

### R2: Packaging and switch-over

- **Deliverables:** an NSIS installer from `tauri build`; Node shipped as `externalBin`; a WebView2 install mode
  (bootstrapper or offline, about +130 MB offline, expected, not measured); build from source in v1 with no signing (as
  ARG-062). Both shells ship side by side for one release.
- **Exit criteria:** the Tauri installer works on a clean machine; measured sizes recorded; expected unpacked size about
  90-100 MB against 444 MB today (expected, not measured).
- **Gate:** retiring Electron and removing `desktop/` replaces a subsystem: the boss decides.

### R3: Optional native helpers (only with a measured need)

- **Candidates:** a Wire supervisor, the Clearance stream watcher, the file lock. Each only if a measurement shows a
  problem the Node version cannot fix.
- **Gate:** the boss decides each one on its own evidence.

**Cross-cutting:** macOS and Linux use WKWebView and WebKitGTK, not Chromium: WebGL is a risk there, so HD-3D is tested
per OS. Rust and the MSVC tool chain become build requirements (a `decisions.md` line per new dependency). The local-first
constraint does not change.

## 5. Electron to Tauri map (short)

Full table with file:line references: spike findings section 1 (`git show 04c31df:spike/tauri-shell/FINDINGS.md`).

| Electron | Tauri v2 |
|---|---|
| `requestSingleInstanceLock` | `tauri-plugin-single-instance` |
| `BrowserWindow` + `loadURL` | `WebviewWindowBuilder` + `WebviewUrl::External` |
| `will-navigate`, `setWindowOpenHandler` | `on_navigation`, `on_new_window` (newer 2.x only, not verified) |
| close hides to tray | `CloseRequested`: `prevent_close()` + `hide()` |
| `contextBridge` preload | `initialization_script` defining `window.argentDesktop` over `invoke` |
| `ipcMain.handle` x2 | `#[tauri::command]` `open_terminal`, `notify` |
| `Tray`, `Menu` | `TrayIconBuilder`, `MenuBuilder` |
| `Notification` + click | `tauri-plugin-notification` (no click callback on desktop, not verified) |
| `dialog.*` | `tauri-plugin-dialog` (three-button dialog only in newer 2.x, not verified) |
| `shell.openExternal` | `tauri-plugin-opener` |
| `setPermissionRequestHandler` | no Tauri API; WebView2 `PermissionRequested`, Windows only |
| `startWire` (detached) | `std::process::Command` with detached, no-window flags |
| electron-builder NSIS | `tauri build`; `bundle.resources` and `bundle.externalBin` |

## 6. Risks

- **3D and HD-3D:** WebView2 is Chromium, so low risk on Windows, but it updates outside the app's release cycle. WebKit on
  macOS and Linux loses that guarantee.
- **Security model:** loading the Wire as an external URL keeps the Host, Origin and boss-token checks unchanged. A local
  frontend (`tauri.localhost`) would make every write 403 and break the token flow; fixing that changes the security
  model, so this plan does not do it. A remote-URL capability gives the Wire's own pages IPC, the same reach as today's
  preload: keep the URL check and the fixed LAUNCH argv, and have Counterintel review the capability file.
- **Port:** the capability is static, the port comes from `ARGENT_PORT` at runtime.
- **CSP:** none today; `app.security.csp` likely does not apply to external pages (not verified).
- **Terminal keys:** WebView2 accelerator keys (Ctrl+R, F5, Ctrl+F) may reach the browser before xterm (not verified).
- **Duplication:** the LAUNCH table and shell logic would exist in Rust and Node unless the Node-helper design holds.
- **Disk:** two copies of Node after install (about 170 MB) unless the bundle copy is moved (expected, not measured).
- **Behaviour gaps:** notification click and the three-button setup dialog may need newer Tauri 2.x or a different UI.

## 7. Open questions

From the spike findings section 4; each is for the boss or for R0 to answer.

1. Load the Wire URL directly (recommended) or serve a local frontend?
2. Which Tauri 2.x to pin (decides `on_new_window`, the three-button dialog, notification click)?
3. Shell logic in Rust, or a thin Rust shell plus a Node helper (recommended above)?
4. Does the sidecar kill children on exit (then use a detached `std::process::Command`)?
5. Where does the LAUNCH table live for the terminal fallback?
6. Can a remote capability follow `ARGENT_PORT`, or should the desktop app fix the port?
7. First-run setup: a native dialog sequence or an in-page screen?
8. Is losing the notification click acceptable?
9. Is the WebView2 default permission policy acceptable, or is a Windows permission handler required?
10. Copy Node into `~/argent-safehouse/runtime` (two copies) or move it?
11. WebView2 install mode: bootstrapper or offline?
12. Are macOS and Linux in scope?

## 8. Non-goals

- **No Rust rewrite of the Wire, the hooks, the CLI or the Ops Room.** They stay Node and plain ES modules
  (`project-rust-migration.md`: keep the Node runtime; zero-dependency Node core is a project constraint).
- No change to the security model: Host, Origin, boss token and hook token stay as they are.
- No framework or bundler for the Ops Room as part of this work.
- No removal of Electron or `desktop/` without the boss's decision at the R2 gate.
- No new dependency outside `spike/tauri-shell/` without the boss's OK and a `decisions.md` line.

## 9. Links

- Board: ARG-072 (Tauri shell spike), mission M-032.
- `dossier/decisions.md` 2026-12-02: Tauri spike dependencies allowed in `spike/tauri-shell/` only.
- `dossier/boss-log.md` B-220 (run the spike, keep Electron), B-223, B-224, B-226 (this roadmap).
- Spike findings: `spike/tauri-shell/FINDINGS.md` at commit 04c31df on branch `mission/forger/tauri-spike`.
- As-built desktop shell: [architecture-design.md](architecture-design.md) section 12.
