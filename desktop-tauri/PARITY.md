# Tauri shell parity (ARG-085, roadmap R1)

Checklist against `blueprint/architecture-design.md` section 12 (the Electron shell in `desktop/`), plus the two
Electron changes made after that section was written: ARG-086 (b221dc6, c1e3954, 396ff35: restart the Wire from the
Ops Room and on every fresh launch; a startup error shows a message and quits) and ARG-087 (223017a: a launch that had
to keep the running Wire always says why and what to do).

Legend: [x] done and checked, [~] done but not checked live, [ ] gap. "Checked" names the check.

**Live check (2026-12-03, debug build, ARGENT_PORT=7796, ARGENT_TEST=1, scratch ARGENT_HOME; the Wire on 7717 was never
touched):** run 1 with the Wire down: the app started it (new `logs/wire.pid` on 7796, `/news` 200), the watcher helper
ran, WebView2 connected to the room. A second launch exited at once and left the Wire alone. Killing the app (with its
process tree) left the Wire answering. Run 3 with the Wire up: the app stopped and restarted it (pid 20572 -> 28540) and
loaded "Argent Safehouse · Ops Room". Over CDP (WebView2 debug port set from outside the app, test only):
`argentDesktop` has the four calls and is frozen; `openTerminal('claude','rm -rf')` -> bad tool or action;
`notify('<x>','claude')` -> false; `restartWire()` -> ok without stopping the Wire (same pid), a second call within 5 s
-> busy; a raw `plugin:opener|open_url` and `plugin:event|emit` are refused by the ACL; `plugin:event|listen` is allowed.
The helper's `stop` then stopped the test Wire. Not seen (no screen access): the window itself, tray menu clicks,
dialogs and notification toasts.

How it is built: `src-tauri/src/main.rs` is the thin native layer (window, tray, dialogs, notifications, bridge,
spawning). Every decision about the Wire, the payload copy and setup is made by the Electron app's own modules, run
unchanged on Node through `helper.mjs` (`desktop/shell-core.mjs`, `payload.mjs`, `setup.mjs`, `wire-control.mjs`,
`bin/launch.mjs`). Tests: `tests/desktop-tauri.test.mjs` (helper and bridge) and `cargo test` (URL, port, decode,
gate checks in `main.rs`).

## Section 12

| | Item | Tauri | Check |
|---|---|---|---|
| [x] | **Two modes**: checkout runs the Wire from the checkout on the system Node | `build_shell`: repo root from the crate path, `where node` like `findNode` | launch on test port 7796 |
| [~] | **Two modes**: packaged keeps `~/argent-safehouse` and runs on the shipped Node | `build_shell` detects `resources/payload`, `prepare_packaged` runs helper `sync` | unit tests only; the bundle layout is R2 |
| [x] | **Startup**: single-instance lock, a second launch only brings the window forward | `tauri-plugin-single-instance`, registered first, calls `show_window` | second launch on 7796 |
| [x] | **Startup**: permission handler that allows only clipboard writes from the room | `on_permission_request` -> `permission_response`: every kind refused; clipboard `writeText` needs no permission in WebView2 | `cargo test`; see gap 1 (closed) |
| [x] | **Startup**: account IPC bridge | `initialization_script` (`bridge.js`) + 3 commands + open-accounts event | bridge tests, launch |
| [~] | **Startup**: packaged `preparePackaged` (sync, setup offer) | `prepare_packaged` + helper `sync` / `setup` | helper tests; not run live (R2) |
| [x] | **Startup**: Wire start through `startWire` (detached, hidden, log to `logs/wire-DATE.log`) | helper `fresh` -> `freshStart` -> `bin/launch.mjs startWire`; the helper itself is a `std::process::Command` with `CREATE_NO_WINDOW`, no shell plugin | launch on 7796: Wire answers after the app quits |
| [x] | **Startup**: then tray, window and `watchClearance` | `open_ui` then `watch_clearance` thread | launch on 7796 |
| [x] | **Window** 1440x900, min 900x600, `#0b0e14`, loads `http://127.0.0.1:<port>/` | `create_window` | launch on 7796 |
| [x] | **Window**: other URLs to the browser (https only) or dropped | `on_navigation` + `on_new_window` (Deny) + opener, same rules as `isLocalRoom` / `externalUrlOk` | `cargo test` |
| [~] | **Window**: close hides to the tray | `CloseRequested` -> `prevent_close` + `hide`; `ExitRequested` kept alive | built; not clicked (no screen access) |
| [~] | **Window**: a failed load starts the Wire and reloads, at most once per 15 s | `on_page_load` Finished + Rust probe + helper `start` | not forced live |
| [~] | **Tray**: Open Ops Room, Accounts, Open in browser, Restart / Stop the Wire, Quit (the Wire keeps running) | `create_tray`, same labels and order; left click shows the window | built and started without error; items not clicked (no screen access); the Stop and Restart logic is the helper's, tested |
| [x] | **Stop the Wire**: pidfile, port match, answers, kill, wait 5 s | helper `stop` -> `wire-control.mjs stopWire`, same dialog text | helper tests |
| [x] | **Payload sync** rules | helper `sync` -> `payload.mjs syncPayload` unchanged | `desktop-payload.test.mjs` + helper test |
| [~] | **First-run setup**: three-button dialog (Set up, Show what it will change, Not now) | `offer_setup`: `MessageDialogButtons::YesNoCancelCustom`, preview loops back as in Electron | built; not shown live (needs a packaged run) |
| [x] | **Page bridge**: `window.argentDesktop` with `openTerminal`, `notify`, `onOpenAccounts` (+ `restartWire` from ARG-086) | `bridge.js`, frozen, non-writable, main frame and room origin only | bridge tests |
| [x] | **IPC**: `open-terminal` (fixed argv, LAUNCH table) and `notify`, refused unless from the room | `open_terminal`, `notify`, `restart_wire` commands: `from_room` checks label and URL; a runtime capability allows only `http://127.0.0.1:<port>/*` | helper tests, launch |
| [x] | **Clearance notifications**: token from the meta tag, `/stream` with Origin, notify when not in front, backoff 2 s -> 30 s | helper `watch` (same `SseParser`, `ClearanceNotifier`, `backoffMs`); Rust shows it when the window is not in front | helper test against a local SSE server |
| [ ] | **Notification click** opens the window / Accounts | `tauri-plugin-notification` has no click callback on desktop | gap, see below |
| [ ] | **Build**: NSIS installer with Node and the payload | `tauri.conf.json` has NSIS and the icons; no `externalBin` / `resources` yet | R2 |

## ARG-086 and ARG-087

| | Item | Tauri | Check |
|---|---|---|---|
| [x] | A fresh launch restarts a running Wire, starts a stopped one | helper `fresh` (`freshStart`) | helper test, launch on 7796 with a Wire already up |
| [x] | A Wire is never stopped when it could not be started again (no Node) | `freshStart canStart`; with no Node at all Rust never calls the helper and keeps the Wire | helper test |
| [x] | One Wire job at a time (launch, load recovery, tray, page) | `Shell::wire_job` (atomic flag, `busy`) | code review |
| [x] | The window opens only after the restart; a second launch meanwhile does nothing | `ready` flag in `show_window` | code review |
| [x] | Ops Room "Restart the Wire": never stops a running Wire, one per 5 s, reload after the answer | `restart_wire` command: gate 5 s, helper `recover` (`recoverFromPage`), reload after 100 ms | helper and bridge tests |
| [x] | Tray Restart: a failed stop is an error with plain words | helper `restart` (`restartNow`) + `restartDetail` | helper test |
| [x] | A startup error shows "Argent could not start" and quits | `start_up` Err -> `error_box` -> `exit(0)` | code review |
| [x] | ARG-087: a launch that kept the running Wire says why (`keptNotice`, warning when the app was updated) | helper `fresh` returns `keptNotice` text; shown after the window opens | helper test |

## Counterintel Lows from the spike (FINDINGS.md)

- **L1** (unchecked `ARGENT_SPIKE_PATH` in the URL): fixed. No path variable exists; the URL is built only from a port
  parsed as `u16` (`parse_port`, `room_url`), and the bridge script gets only that number.
- **L2** (unparsed debug port in WebView2 flags, built into release): fixed. There is no remote-debugging option at all.
- **L4** (unchecked `ARGENT_PORT` in a URL): fixed for the shell. Rust parses it as `u16`; the helper refuses a port that
  is not an integer 1-65535 (`parseArgs`). `spike/tauri-shell/scripts/measure.mjs` itself is left as it is (spike only).

## Static capability vs runtime port

Settled by not having a static capability for the room. `start_up` adds one at runtime with `CapabilityBuilder`:
remote `http://127.0.0.1:<port>/*` for the parsed port, window `main`, local pages off, and only
`allow-open-terminal`, `allow-notify`, `allow-restart-wire` (generated from the app manifest in `build.rs`) plus
`core:event:allow-listen` / `allow-unlisten` for the open-accounts event. With the app manifest, Tauri checks the ACL on
every app command, so no other origin or port reaches them. Each command also checks the webview's URL (`from_room`).
Counterintel reviews this (R1 gate).

## Gaps, plainly

1. **Permission handler: closed** (boss decision B-270, 2026-12-03). `create_window` sets Tauri's own
   `on_permission_request` (in 2.13, WebView2 `PermissionRequested` on Windows), and `permission_response` refuses
   every kind with no prompt; `cargo test every_permission_is_refused` covers all 16 kinds. Electron allows only
   `clipboard-sanitized-write` from the room; WebView2 never asks for clipboard writes (the Ops Room only calls
   `navigator.clipboard.writeText`, which needs no permission there), so the Copy buttons keep working and nothing else
   is allowed. `webview2-com` was allowed for this but turned out not to be needed: no new dependency was added.
2. **Notification click.** Clicking a notification does nothing (Electron: shows the window, or opens Accounts for a
   logged-out notice). `tauri-plugin-notification` has no desktop click event.
3. **Main-frame check.** Electron checks the sender is the room's main frame. Here the bridge only exists in the main
   frame and the capability only matches the room's origin, but a same-origin iframe could reach
   `__TAURI_INTERNALS__` directly. The room has no iframes today.
4. **Packaged mode** (sync, setup dialog, shipped Node, helper location `resources/app/desktop-tauri/`) is written but
   not run: the bundle layout and `externalBin` are R2.
5. **Accounts while loading.** Electron waits for `did-finish-load`; here a request made while the page loads is sent
   again 400 ms after the load finishes.
6. **Indirect dependency** (allowed, B-270). `tauri-plugin-dialog` pulls in `tauri-plugin-fs` as its own dependency
   (Cargo.lock). It is not in `Cargo.toml` and is not registered with `.plugin(...)`. No capability grants the page any
   `fs` permission: there is no `capabilities/` folder (`gen/schemas/capabilities.json` is empty), and the only
   capability is the runtime one in `start_up`, which grants exactly `allow-open-terminal`, `allow-notify`,
   `allow-restart-wire`, `core:event:allow-listen` and `core:event:allow-unlisten`. The live check showed other plugin
   commands refused by the ACL.

Icons: `brand/icons/` holds the real brand icons from main (ARG-088); the temporary copies are gone.
