# Tauri shell spike: findings (M-032, T-2)

Board item ARG-072, boss decision B-220. Written by Forger (T-2), saved by the Handler (the subagent file write was
refused by policy). "not verified" = from memory of the Tauri v2 docs; the rest was read in the repo or measured.

## 1. Electron -> Tauri v2 map

### Lifecycle
| Electron use | Where | Tauri v2 |
|---|---|---|
| requestSingleInstanceLock + second-instance | main.mjs:33-34 | tauri-plugin-single-instance, registered first (not verified) |
| app.isPackaged | main.mjs:25 | cfg!(debug_assertions) / tauri::is_dev() (name not verified) |
| app.getVersion | main.mjs:107 | package_info().version |
| process.resourcesPath | main.mjs:108-109 | path().resource_dir() + bundle.resources |
| whenReady | main.mjs:226 | Builder::setup |
| before-quit | main.mjs:237 | RunEvent::ExitRequested / Exit |
| window-all-closed (stay in tray) | main.mjs:238 | ExitRequested + api.prevent_exit() |
| activate | main.mjs:239 | RunEvent::Reopen (macOS) |
| app.quit | main.mjs:69, 230, 231 | app.exit(0) |

### Window
| Electron use | Where | Tauri v2 |
|---|---|---|
| BrowserWindow options | main.mjs:43-47 | WebviewWindowBuilder + WebviewUrl::External, inner_size, min_inner_size, title, background_color (per-OS not verified); no menu bar by default |
| loadURL(ROOM) | main.mjs:55 | WebviewUrl::External |
| setWindowOpenHandler | main.mjs:50-51 | on_new_window (newer 2.x only, not verified) |
| will-navigate | main.mjs:52 (logic shell-core.mjs:8-18) | on_navigation |
| close hides to tray | main.mjs:53 | CloseRequested -> prevent_close() + hide() |
| restore/show/focus | main.mjs:36-40 | unminimize / show / set_focus |
| webContents.reload | main.mjs:99 | reload() (not verified) or eval("location.reload()") |
| did-finish-load | main.mjs:152 | on_page_load (Finished) |
| isVisible / isFocused | main.mjs:178, 212 | same methods |

### Bridge
| Electron use | Where | Tauri v2 |
|---|---|---|
| contextBridge argentDesktop | preload.cjs:6-13 | initialization_script defining window.argentDesktop over invoke; the page only reads that object (accounts-ui.js:101-104), so no page change |
| ipcMain.handle x2 | main.mjs:162-172, 173-183 | #[tauri::command] open_terminal, notify |
| wc.send / ipcRenderer.on open-accounts | main.mjs:152-153, preload.cjs:12 | emit / listen |
| fromRoom check | main.mjs:157 | capability with remote.urls for 127.0.0.1 + URL check in each command. Problem: capability is static, port comes from ARGENT_PORT at runtime (main.mjs:23) |

### Native UI
| Electron use | Where | Tauri v2 |
|---|---|---|
| Tray, nativeImage | main.mjs:59-60, 71 | TrayIconBuilder |
| Menu.buildFromTemplate | main.mjs:61-70 | MenuBuilder, PredefinedMenuItem::separator, on_menu_event |
| Notification + click | main.mjs:179-181, 213-215 | tauri-plugin-notification. Gap: no click callback on desktop (not verified) |
| dialog.showErrorBox x4 | main.mjs:80, 84, 110, 140 | tauri-plugin-dialog message() kind Error; detail folded into the message |
| dialog.showMessageBox x6 | main.mjs:90, 97, 116, 135, 139, 141 | tauri-plugin-dialog. Gap: line 135 has 3 buttons (newer 2.x only, not verified); line 139 shows up to 3000 chars of output |
| shell.openExternal | main.mjs:50, 64 | tauri-plugin-opener open_url |
| session.defaultSession.setPermissionRequestHandler | main.mjs:228 | Gap: no Tauri API; only WebView2 PermissionRequested via with_webview + webview2-com, Windows only |

### Processes and Node work
| Behaviour | Where | Tauri v2 |
|---|---|---|
| Start the Wire (detached, hidden, stdio to log) | main.mjs:76-86, launch.mjs:59-61 | std::process::Command with DETACHED_PROCESS / CREATE_NO_WINDOW. Not the shell plugin sidecar spawn: it likely kills children on exit (not verified), which breaks design rule 1 (main.mjs:2-3) |
| RUNTIME_NODE path | main.mjs:28, payload.mjs:16, setup.mjs:25 | same path; must stay stable because the hooks point at it |
| findNode | shell-core.mjs:21-27 | which crate (dev mode only) |
| probe | launch.mjs:10-20 | reqwest or plugin-http |
| stopWire | wire-control.mjs:10-35 | sysinfo / TerminateProcess / libc::kill |
| login/logout terminal via terminalCommand + LAUNCH | main.mjs:164-171, shell-core.mjs:98-113, wire/accounts.mjs | Command with the same fixed argv. Risk: LAUNCH table duplicated in Rust |
| syncPayload | main.mjs:105-121, payload.mjs:96-136 | port to Rust, or run payload.mjs on the bundled Node (it imports nothing from Electron) |
| runInstaller | setup.mjs:13-36 | Command::output, same argv and env |
| watchClearance (meta token scrape, /stream with Origin + token, SSE, backoff) | main.mjs:188-224, shell-core.mjs:34-76 | reqwest streaming + parser port; sets Origin by hand (main.mjs:205), so it must stay native-side |

### Build
| Behaviour | Where | Tauri v2 |
|---|---|---|
| electron-builder NSIS / dmg / AppImage | build.mjs:89-92, 101-105 | tauri build |
| extraResources | build.mjs:87 | bundle.resources (payload) + bundle.externalBin (Node) |
| appId, nsis options, unsigned | build.mjs:82-93 | identifier, bundle.windows.nsis (key mapping not verified) |
| node-pty staging | build.mjs:63-75 | unchanged |
| devDeps electron 45.4.1, electron-builder 26.18.0 | desktop/package.json:13-16 | @tauri-apps/cli + Rust/MSVC toolchain: new dependencies (decisions.md line + boss OK) |

## 2. How Node ships

Today: build.mjs:38-77 stages app, payload (with node-pty) and runtime (copy of process.execPath), shipped as
extraResources (build.mjs:87). On each start syncPayload copies the code and runtime/node.exe into ~/argent-safehouse
(exe replaced by rename, payload.mjs:79-89), so there are two Node copies on disk. Electron's own Node never runs the
Wire (launch.mjs:40-41).

Measured 2026-12-02 (main checkout desktop/dist):
| Item | Size |
|---|---|
| node.exe v22.23.4 | 87,034,184 bytes (~83 MiB) |
| Installer | 139 MB |
| win-unpacked total | 444 MB |
| Argent Safehouse.exe | 239 MB |
| resources/runtime | 84 MB |
| resources/payload | 3.2 MB (no node_modules: this build seems to have shipped without node-pty) |

Note: the 582 MB figure quoted earlier was the whole dist folder (installer + unpacked), not the unpacked app.

With Tauri (not verified): Node in externalBin as binaries/node-x86_64-pc-windows-msvc.exe, copied to
~/argent-safehouse/runtime as today (sidecar entry for packaging only). Node's ~83 MiB is the floor; the shell itself is
~5-15 MB on the system WebView2. Expected unpacked ~90-100 MB vs 444 MB; the installer is mostly compressed Node. ~170 MB
of Node on disk after install (two copies) unless the bundle copy is moved. WebView2 install mode open: bootstrapper, or
embedded offline (+~130 MB).

## 3. Risks

- **3D / HD-3D:** three.js r170 vendored, lazy-loaded (render3d.js:8, 26-34; tactical.js:10), 2D fallback (main.js:130,
  661), context-loss handling (render3d.js:160). WebView2 is Chromium, so low risk on Windows; it updates outside the app's
  release cycle. WKWebView / WebKitGTK lose the same-Chromium guarantee; WebKitGTK WebGL is weaker (not verified here).
- **xterm / node-pty:** xterm 6.0.0 + addon-fit 0.11.0 vendored; output over EventSource (console-panel.js:666), input and
  resize as POSTs (server.mjs:466); node-pty lives in the Wire (server.mjs:390-398), untouched by the shell switch. Risk:
  WebView2 accelerator keys (Ctrl+R, F5, Ctrl+F) caught before xterm (not verified); AreBrowserAcceleratorKeysEnabled can
  turn them off.
- **Token / Origin / Host:** hostOk allows only 127.0.0.1, localhost, [::1] on the port, else 421 (server.mjs:150-153,
  603). originOk allows only http:// on those hosts (server.mjs:156-159); sameOrigin also accepts Sec-Fetch-Site
  (server.mjs:212); board and work routes use the same checks (board-routes.mjs:633, work-routes.mjs:170). Boss token is
  a meta tag in the page (server.mjs:592-599); EventSource uses tickets (server.mjs:651-667).
  - External URL: everything works unchanged.
  - Local frontend (http://tauri.localhost on Windows, tauri://localhost elsewhere): every write 403, no meta token, no
    CORS in the Wire. Fixing that changes the security model.
  - A remote-URL capability gives the Wire's own pages IPC, the same reach as today's preload. Keep the URL check and the
    fixed LAUNCH argv; Counterintel reviews the capability file.
- **CSP:** none today in wire/, ops-room/, desktop/, bin/ (grep). app.security.csp does not apply to External pages (not
  verified). A future CSP needs ipc: http://ipc.localhost in connect-src (not verified).
- **Other:** two behaviour gaps (3-button setup dialog, notification click); permission handler is Windows-only code;
  shell logic duplicated in Rust or kept as a Node helper; runtime port vs static capability; Rust + MSVC become build
  requirements.

## 4. Open questions for T-1
1. Load the Wire URL directly (recommended) or serve a local frontend?
2. Which Tauri 2.x to pin? Decides on_new_window, 3-button dialog, notification click, reload, is_dev.
3. Shell logic in Rust, or a thin Rust shell + Node helper keeping shell-core, payload, setup, wire-control and their tests?
4. Confirm sidecar kill-on-exit; use a detached std::process::Command for the Wire?
5. Where does the LAUNCH table live for the terminal fallback?
6. Can a remote capability follow ARGENT_PORT, or should the desktop app fix the port?
7. Setup prompt at main.mjs:135: native dialog sequence or an in-page screen?
8. Is losing the notification click acceptable?
9. WebView2 default permission policy acceptable, or a Windows PermissionRequested handler required?
10. Copy Node into ~/argent-safehouse/runtime (two copies) or move it?
11. WebView2 install mode: bootstrapper or offline?
12. macOS and Linux in scope?
13. Real tauri build measurement needs the new toolchain dependencies, boss OK and a decisions.md line.

## 5. Measured (T-1, 2026-12-02)

Spike app: `src-tauri/src/main.rs`, one window, `WebviewUrl::External` on `http://127.0.0.1:<ARGENT_PORT or 7717>/`.
No IPC, tray, sidecar or bundled Node. Tauri 2 crates (versions in Cargo.lock), @tauri-apps/cli 2.13.0, Rust 1.100.1
MSVC, system WebView2 runtime 158.0.4370.45. Release profile: lto, codegen-units 1, opt-level "s", strip, panic abort.
Build: `scripts/build.ps1`. Measurements: `node scripts/measure.mjs` (output in the ignored `measure/` folder).
The machine was under heavy load throughout (other sessions' test runs and Wires; Git Bash fork failures), so all
times are pessimistic.

| Item | Tauri spike | Electron today (section 2) |
|---|---|---|
| Release build, cold (all crates) | ~19 min 50 s (cargo start 23:12:47 to installer 23:32:40, from process and file times; the script's timer failed on that run) | not measured |
| Release build, only the app crate changed | 502 s (script timer; fat LTO relinks the whole binary) | not measured |
| NSIS installer | 1,149,640 bytes (1.10 MiB) | 139 MB |
| Unpacked app | 3,210,752 bytes (3.06 MiB): one exe, no resources | 444 MB |
| With Node added (estimate, not built) | ~3 MiB + node.exe 83 MiB = ~86 MiB unpacked; installer roughly 30-35 MB if NSIS compresses node.exe as it does for electron-builder (not verified) | 444 MB / 139 MB |
| Cold start to page loaded | 8.6-21.7 s over 3 runs, all on a machine at 99-100% CPU (Forger 21.7 s and 18.2 s; Sweeper T-3 8.6 s, of which 4.65 s spawn to window built). Spawn to `on_page_load` Finished. Warm runs: the WebView2 user-data folder already existed, so first start after install was not measured. Re-measure on an idle machine | not measured |
| Idle RAM, 30 s after load (HD-3D, the default view) | 7 processes. Private bytes 402 MB (run 1: 432 MB): app exe 4 MB, WebView2 browser 38 MB, one WebView2 process 243 MB (likely GPU), one 92 MB (likely renderer), 3 small ones 25 MB. Working set sum 446 MB (double-counts shared pages) | not measured |

Render check (CDP `Page.captureScreenshot` over WebView2 remote debugging, 12 s per view, live Wire on 7717 read
only; screenshots in `measure/`, not committed):
- **2D** (`?view=2d`): renders fully: floor plan, figures, labels, briefing panel. One 2D canvas.
- **3D** (`?view=3d`): renders: isometric office, buildings, trees, figures, labels, camera controls. WebGL canvas.
- **HD-3D** (`?view=hd3d`): renders: night city with lit windows, detailed office, figures. WebGL canvas.
- Console: no errors, warnings or uncaught exceptions in any view (Runtime and Log domains).
- The header shows "Wire live" in every view, so the page's stream connects through the Host and Origin checks with
  an External URL, as section 3 expected. No write was tried.

Not measured: installed size on disk (the installer was not run), Electron cold start and RAM (section 2 has no
baseline: measure them the same way before comparing), xterm accelerator keys, macOS and Linux.

Verified by Sweeper (M-032 T-3, 2026-12-03): sizes match byte for byte, 3 views render with no console errors, idle
RAM 408 MB private (matches). Security note for any real port: `ARGENT_SPIKE_DEBUG_PORT` opens WebView2 remote
debugging, which lets any local process read the page and its boss meta token; it must never ship. `csp` is null
(no policy), harmless only because no local page is served; there is no capabilities folder, so no page gets IPC.

Counterintel (M-032, 2026-12-03): MERGE-OK, no High or Medium. Lows to fix in any real port (R1), left in the spike:
L1 `main.rs:37-38` ARGENT_SPIKE_PATH is appended unchecked (`@evil.com/` makes the host evil.com): require a leading
"/" and check the parsed host is 127.0.0.1. L2 `main.rs:56-61` the debug-port value goes into WebView2 flags
unparsed and is built into the release exe: parse as u16 and put it behind a cargo feature. L4 `measure.mjs:14,106`
ARGENT_PORT unchecked in the navigate URL. L3 (hardcoded ignored PIDs in build.ps1) is fixed. L5: the public
snapshot does not exclude spike/ (boss decides).

Notes for a real port:
- The spike passes Tauri's default WebView2 flags again with `additional_browser_args`, in case that call replaces
  them (not verified), then adds `--remote-debugging-port` for measurement only.
- `tauri icon` also writes Android, iOS and Store icons; only the 4 the config names are kept (Android and iOS
  folders are gitignored).
- In PowerShell 5 with `$ErrorActionPreference = 'Stop'`, the first cargo stderr line ends the script: the build
  step runs through `cmd /c` with output to a file.
