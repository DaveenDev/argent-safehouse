// Argent Safehouse desktop shell (Tauri v2, ARG-085 R1). A thin window around the Wire, matching the Electron app in
// desktop/main.mjs: a fresh launch restarts the Wire (stops one that is running, then starts it; if it cannot be stopped
// the running one is kept and the user is told why), shows the Ops Room, and adds a tray icon and Clearance
// notifications. A second launch or the tray only brings the window forward. The Wire is its own detached process, so
// closing this app never stops the agents or the room (design rule 1 and 11).
//
// Every decision about the Wire, the payload copy and setup is made by the Electron app's own tested modules, run on
// Node through desktop-tauri/helper.mjs. This file only spawns that helper (std::process::Command, never the shell
// plugin), shows its answers in native dialogs, and owns the window, tray, bridge and notifications.
//
// Env: ARGENT_PORT (Wire port, default 7717). Nothing else from the environment reaches a URL (Counterintel L1, L2).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::ipc::CapabilityBuilder;
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{NewWindowResponse, PageLoadEvent, PermissionKind, PermissionResponse};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

const BRIDGE: &str = include_str!("bridge.js");
const OPEN_ACCOUNTS: &str = "argent:open-accounts";
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

// ── pure checks (unit tested below) ─────────────────────────────────────────

/** The Wire port: ARGENT_PORT when it is a whole number 1-65535, else 7717 (as desktop/main.mjs). */
fn parse_port(v: Option<&str>) -> u16 {
    v.and_then(|s| s.trim().parse::<u16>().ok()).filter(|p| *p != 0).unwrap_or(7717)
}

fn room_url(port: u16) -> String {
    format!("http://127.0.0.1:{}/", port)
}

/** True only for the Wire's own room: http://127.0.0.1:<port>/... (desktop/shell-core.mjs isLocalRoom). */
fn is_local_room(url: &Url, port: u16) -> bool {
    url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(port)
        && url.username().is_empty()
        && url.password().is_none()
}

/** Links that leave the room go to the user's browser, and only https ones (shell-core.mjs externalUrlOk). */
fn external_url_ok(url: &Url) -> bool {
    url.scheme() == "https"
}

/** The helper's "key<TAB>value" lines -> map (helper.mjs decode). */
fn decode(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for line in text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        let Some((k, v)) = line.split_once('\t') else { continue };
        if k.is_empty() {
            continue;
        }
        let mut val = String::new();
        let mut chars = v.chars();
        while let Some(c) = chars.next() {
            if c != '\\' {
                val.push(c);
                continue;
            }
            match chars.next() {
                Some('n') => val.push('\n'),
                Some('r') => val.push('\r'),
                Some('t') => val.push('\t'),
                Some(o) => val.push(o),
                None => {}
            }
        }
        out.insert(k.to_string(), val);
    }
    out
}

/** The bridge script with the port put in. The port is a parsed u16, so nothing else can reach the script. */
fn bridge_script(port: u16) -> String {
    BRIDGE.replace("__ARGENT_PORT__", &port.to_string())
}

/** The room needs no camera, microphone, location, notifications, clipboard read or the like: every permission the
 *  page asks for is refused, without a prompt (desktop/main.mjs setPermissionRequestHandler). Electron allows one,
 *  `clipboard-sanitized-write`, for the Copy buttons; WebView2 never asks for clipboard writes (`writeText` needs no
 *  permission there), so there is nothing to allow. */
fn permission_response(_kind: PermissionKind) -> PermissionResponse {
    PermissionResponse::Deny
}

/** One event per key per `every` (shell-core.mjs createGate). */
fn gate_allow(map: &Mutex<HashMap<String, Instant>>, key: &str, every: Duration) -> bool {
    let mut m = map.lock().unwrap();
    let now = Instant::now();
    if let Some(t) = m.get(key) {
        if now.duration_since(*t) < every {
            return false;
        }
    }
    m.insert(key.to_string(), now);
    true
}

// ── the shell's state ───────────────────────────────────────────────────────

struct Shell {
    port: u16,
    room: String,
    app_root: PathBuf,       // holds wire/server.mjs and logs/
    helper: PathBuf,         // desktop-tauri/helper.mjs
    node: Option<PathBuf>,   // runs the helper
    wire_node: Option<PathBuf>, // runs the Wire (and the hooks, when packaged)
    packaged: Option<Packaged>,
    ready: AtomicBool,
    quitting: AtomicBool,
    wire_busy: AtomicBool,
    pending_accounts: AtomicBool,
    gates: Mutex<HashMap<String, Instant>>,
}

/** Packaged layout (R2 builds it; not exercised in R1): resources/payload, resources/runtime, resources/app. */
struct Packaged {
    home: PathBuf,
    resources: PathBuf,
}

type Facts = HashMap<String, String>;

impl Shell {
    fn yes(f: &Facts, k: &str) -> bool {
        f.get(k).map(|v| v == "true").unwrap_or(false)
    }

    /** Run the helper once and read its answer. Err when there is no Node or it could not run. */
    fn helper(&self, cmd: &str, extra: &[String]) -> Result<Facts, String> {
        let node = self.node.as_ref().ok_or_else(|| "node-missing".to_string())?;
        let mut c = Command::new(node);
        c.arg(&self.helper).arg(cmd).arg("--port").arg(self.port.to_string()).arg("--root").arg(&self.app_root);
        if let Some(w) = &self.wire_node {
            c.arg("--wire-node").arg(w);
        }
        c.args(extra).current_dir(&self.app_root).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(CREATE_NO_WINDOW);
        }
        let out = c.output().map_err(|e| format!("the helper did not run: {e}"))?;
        Ok(decode(&String::from_utf8_lossy(&out.stdout)))
    }

    /** One Wire job at a time (launch, load recovery, tray, page): a job asked for while another runs gets None. */
    fn wire_job<T>(&self, f: impl FnOnce() -> T) -> Option<T> {
        if self.wire_busy.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
            return None;
        }
        let r = f();
        self.wire_busy.store(false, Ordering::SeqCst);
        Some(r)
    }
}

/** Does the Wire answer GET /news with 200 (bin/launch.mjs probe)? std only, 300 ms. */
fn probe(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(300)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_millis(500)));
    let req = format!("GET /news HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if s.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 16];
    let n = s.read(&mut buf).unwrap_or(0);
    String::from_utf8_lossy(&buf[..n]).starts_with("HTTP/1.1 200")
}

/** Absolute path of the system Node (shell-core.mjs findNode), or None. Fixed argv. */
fn find_node() -> Option<PathBuf> {
    let (tool, want) = if cfg!(windows) { ("where", "node.exe") } else { ("which", "node") };
    let mut c = Command::new(tool);
    c.arg("node").stdin(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    let out = c.output().ok()?;
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .find(|l| l.to_ascii_lowercase().ends_with(want))
        .map(PathBuf::from)
}

fn build_shell(app: &AppHandle) -> Shell {
    let port = parse_port(std::env::var("ARGENT_PORT").ok().as_deref());
    let resources = app.path().resource_dir().ok();
    let packaged = resources
        .as_ref()
        .filter(|r| r.join("payload").join("wire").join("server.mjs").is_file())
        .and_then(|r| app.path().home_dir().ok().map(|h| Packaged { home: h.join("argent-safehouse"), resources: r.clone() }));
    let (app_root, helper, node, wire_node) = match &packaged {
        Some(p) => {
            let runtime = p.resources.join("runtime").join(if cfg!(windows) { "node.exe" } else { "node" });
            let synced = p.home.join("runtime").join(if cfg!(windows) { "node.exe" } else { "node" });
            (p.home.clone(), p.resources.join("app").join("desktop-tauri").join("helper.mjs"), Some(runtime).filter(|n| n.is_file()), Some(synced))
        }
        None => {
            // From a checkout: this crate is <repo>/desktop-tauri/src-tauri, the Wire runs from <repo> on the system Node.
            let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().and_then(Path::parent).map(Path::to_path_buf).unwrap_or_default();
            let node = find_node();
            (root.clone(), root.join("desktop-tauri").join("helper.mjs"), node.clone(), node)
        }
    };
    Shell {
        port,
        room: room_url(port),
        app_root,
        helper,
        node,
        wire_node,
        packaged,
        ready: AtomicBool::new(false),
        quitting: AtomicBool::new(false),
        wire_busy: AtomicBool::new(false),
        pending_accounts: AtomicBool::new(false),
        gates: Mutex::new(HashMap::new()),
    }
}

// ── dialogs ─────────────────────────────────────────────────────────────────

fn error_box(app: &AppHandle, title: &str, text: &str) {
    app.dialog().message(text).title(title).kind(MessageDialogKind::Error).blocking_show();
}

fn message_box(app: &AppHandle, kind: MessageDialogKind, message: &str, detail: &str) {
    let text = if detail.is_empty() { message.to_string() } else { format!("{message}\n\n{detail}") };
    app.dialog().message(text).title("Argent Safehouse").kind(kind).blocking_show();
}

// ── window, tray, accounts ──────────────────────────────────────────────────

fn main_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window("main")
}

fn show_window(app: &AppHandle) {
    let shell = app.state::<Arc<Shell>>();
    if !shell.ready.load(Ordering::SeqCst) {
        return; // startup (the Wire restart) is still running: it opens the one window itself
    }
    match main_window(app) {
        Some(w) => {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
        None => {
            let _ = create_window(app);
        }
    }
}

fn window_in_front(app: &AppHandle) -> bool {
    main_window(app).map(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false)).unwrap_or(false)
}

fn reload_room(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        let _ = w.reload();
    }
}

/** Show the window and open its Accounts panel. A page still loading gets it once the load finishes. */
fn open_accounts(app: &AppHandle) {
    show_window(app);
    let shell = app.state::<Arc<Shell>>();
    shell.pending_accounts.store(true, Ordering::SeqCst);
    let _ = app.emit(OPEN_ACCOUNTS, ());
}

fn open_out(app: &AppHandle, url: &Url) {
    if external_url_ok(url) {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn create_window(app: &AppHandle) -> tauri::Result<()> {
    let shell = app.state::<Arc<Shell>>().inner().clone();
    let url: Url = shell.room.parse().expect("room URL");
    let (nav_app, new_app, load_app) = (app.clone(), app.clone(), app.clone());
    let port = shell.port;
    let last_recover: Arc<Mutex<Option<Instant>>> = Arc::new(Mutex::new(None));
    WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title("Argent Safehouse")
        .inner_size(1440.0, 900.0)
        .min_inner_size(900.0, 600.0)
        .background_color(tauri::window::Color(0x0b, 0x0e, 0x14, 0xff))
        .initialization_script(bridge_script(port))
        .on_permission_request(|_webview, kind| permission_response(kind))
        // The window only ever shows the Wire's own room. Everything else opens in the user's browser (https only) or is dropped.
        .on_navigation(move |u| {
            if is_local_room(u, port) {
                return true;
            }
            open_out(&nav_app, u);
            false
        })
        .on_new_window(move |u, _features| {
            open_out(&new_app, &u);
            NewWindowResponse::Deny
        })
        .on_page_load(move |_w, payload| {
            if !matches!(payload.event(), PageLoadEvent::Finished) {
                return;
            }
            let app = load_app.clone();
            let last = last_recover.clone();
            std::thread::spawn(move || after_load(app, last));
        })
        .build()?;
    Ok(())
}

/** After a load: deliver a pending Accounts request, and if the Wire is down start it and reload, at most once per 15 s. */
fn after_load(app: AppHandle, last_recover: Arc<Mutex<Option<Instant>>>) {
    let shell = app.state::<Arc<Shell>>().inner().clone();
    if shell.pending_accounts.swap(false, Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(400)); // the room registers its listener while it loads
        let _ = app.emit(OPEN_ACCOUNTS, ());
    }
    if probe(shell.port) {
        return;
    }
    {
        let mut l = last_recover.lock().unwrap();
        if l.map(|t| t.elapsed() < Duration::from_secs(15)).unwrap_or(false) {
            return;
        }
        *l = Some(Instant::now());
    }
    match shell.wire_job(|| shell.helper("start", &[])) {
        Some(Ok(f)) if Shell::yes(&f, "ok") => reload_room(&app),
        Some(Ok(f)) => eprintln!("the Wire did not start after a failed load: {:?}", f.get("error")),
        Some(Err(e)) => eprintln!("the Wire did not start after a failed load: {e}"),
        None => {} // busy: another Wire job is running, which reloads the room itself
    }
}

fn restart_wire_from_tray(app: AppHandle) {
    let shell = app.state::<Arc<Shell>>().inner().clone();
    let detail = match shell.wire_job(|| shell.helper("restart", &[])) {
        None => "The Wire is being started or restarted right now. Try again in a moment.".to_string(),
        Some(Err(e)) if e == "node-missing" => "Node.js 20 or newer was not found, so the app cannot start the Wire.".to_string(),
        Some(Err(e)) => e,
        Some(Ok(f)) if Shell::yes(&f, "ok") => {
            reload_room(&app);
            return;
        }
        Some(Ok(f)) => f.get("detail").cloned().unwrap_or_default(),
    };
    message_box(&app, MessageDialogKind::Warning, "Could not restart the Wire.", &detail);
}

fn stop_wire_from_tray(app: AppHandle) {
    let shell = app.state::<Arc<Shell>>().inner().clone();
    match shell.helper("stop", &[]) {
        Ok(f) => {
            let kind = if Shell::yes(&f, "stopped") { MessageDialogKind::Info } else { MessageDialogKind::Warning };
            message_box(&app, kind, f.get("message").map(String::as_str).unwrap_or("Could not stop the Wire."), f.get("detail").map(String::as_str).unwrap_or(""));
        }
        Err(e) => message_box(&app, MessageDialogKind::Warning, "Could not stop the Wire.", &e),
    }
}

fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = MenuBuilder::new(app)
        .item(&MenuItemBuilder::with_id("open", "Open Ops Room").build(app)?)
        .item(&MenuItemBuilder::with_id("accounts", "Accounts (log in or out)…").build(app)?)
        .item(&MenuItemBuilder::with_id("browser", "Open in browser").build(app)?)
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&MenuItemBuilder::with_id("restart", "Restart the Wire").build(app)?)
        .item(&MenuItemBuilder::with_id("stop", "Stop the Wire").build(app)?)
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&MenuItemBuilder::with_id("quit", "Quit (the Wire keeps running)").build(app)?)
        .build()?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Argent Safehouse")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, ev| match ev.id().as_ref() {
            "open" => show_window(app),
            "accounts" => open_accounts(app),
            "browser" => {
                let room = app.state::<Arc<Shell>>().room.clone();
                let _ = app.opener().open_url(room, None::<&str>);
            }
            "restart" => {
                let a = app.clone();
                std::thread::spawn(move || restart_wire_from_tray(a));
            }
            "stop" => {
                let a = app.clone();
                std::thread::spawn(move || stop_wire_from_tray(a));
            }
            "quit" => {
                app.state::<Arc<Shell>>().quitting.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                show_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

// ── the page's bridge (bridge.js) ───────────────────────────────────────────

/** Only the Wire's own room may ask (the runtime capability already limits the origin; this checks the page again). */
fn from_room(webview: &tauri::Webview, port: u16) -> bool {
    webview.label() == "main" && webview.url().map(|u| is_local_room(&u, port)).unwrap_or(false)
}

/** A login/logout in a terminal window of the user's own, from the Wire's LAUNCH table (the helper checks tool and action). */
#[tauri::command]
async fn open_terminal(webview: tauri::Webview, shell: State<'_, Arc<Shell>>, tool: String, action: String) -> Result<(bool, String), String> {
    if !from_room(&webview, shell.port) {
        return Ok((false, "refused".into()));
    }
    let shell = shell.inner().clone();
    let r = tauri::async_runtime::spawn_blocking(move || shell.helper("terminal", &[tool, action])).await.map_err(|e| e.to_string())?;
    Ok(match r {
        Ok(f) if Shell::yes(&f, "ok") => (true, f.get("command").cloned().unwrap_or_default()),
        Ok(f) => (false, f.get("error").cloned().unwrap_or_else(|| "spawn failed".into())),
        Err(e) => (false, e),
    })
}

/** A desktop notification about an account event. The text comes from shell-core.mjs accountNotice, never the page. */
#[tauri::command]
async fn notify(webview: tauri::Webview, app: AppHandle, shell: State<'_, Arc<Shell>>, kind: String, tool: String) -> Result<bool, String> {
    if !from_room(&webview, shell.port) {
        return Ok(false);
    }
    let shell = shell.inner().clone();
    let (k, t) = (kind.clone(), tool.clone());
    let f = match tauri::async_runtime::spawn_blocking(move || shell.helper("notice", &[k, t])).await.map_err(|e| e.to_string())? {
        Ok(f) => f,
        Err(_) => return Ok(false),
    };
    let (Some(title), Some(body)) = (f.get("title"), f.get("body")) else { return Ok(false) };
    let st = app.state::<Arc<Shell>>();
    if kind == "logged-out" {
        if !gate_allow(&st.gates, &format!("lost:{tool}"), Duration::from_secs(600)) {
            return Ok(false); // at most once per tool per 10 minutes
        }
    } else if window_in_front(&app) {
        return Ok(false); // already on screen
    }
    Ok(app.notification().builder().title(title).body(body).show().is_ok())
}

/** The Ops Room's "Restart the Wire" button. Never stops a running Wire: up -> reload the room, down -> start it. */
#[tauri::command]
async fn restart_wire(webview: tauri::Webview, app: AppHandle, shell: State<'_, Arc<Shell>>) -> Result<(bool, String), String> {
    if !from_room(&webview, shell.port) {
        return Ok((false, "refused".into()));
    }
    if !gate_allow(&shell.gates, "restart", Duration::from_secs(5)) {
        return Ok((false, "busy".into()));
    }
    let shell = shell.inner().clone();
    let r = tauri::async_runtime::spawn_blocking(move || shell.wire_job(|| shell.helper("recover", &[]))).await.map_err(|e| e.to_string())?;
    Ok(match r {
        None => (false, "busy".into()),
        Some(Ok(f)) if Shell::yes(&f, "ok") => {
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(100)); // after the answer is sent
                reload_room(&app);
            });
            (true, String::new())
        }
        Some(Ok(f)) => (false, f.get("error").cloned().unwrap_or_default()),
        Some(Err(e)) => (false, e),
    })
}

// ── Clearance notifications ─────────────────────────────────────────────────

/** Run the helper's watcher (token from the page, /stream with the Wire's Origin) and raise its notifications.
 *  The helper ends when this app does (its stdin closes); if it ends early it is started again after 5 s. */
fn watch_clearance(app: AppHandle) {
    let shell = app.state::<Arc<Shell>>().inner().clone();
    while !shell.quitting.load(Ordering::SeqCst) {
        let Some(node) = shell.node.clone() else { return };
        let mut c = Command::new(node);
        c.arg(&shell.helper).arg("watch").arg("--port").arg(shell.port.to_string()).arg("--root").arg(&shell.app_root)
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(CREATE_NO_WINDOW);
        }
        if let Ok(mut child) = c.spawn() {
            let _stdin = child.stdin.take(); // held open: dropping it tells the helper to stop
            if let Some(out) = child.stdout.take() {
                let mut block = String::new();
                for line in BufReader::new(out).lines() {
                    let Ok(line) = line else { break };
                    if !line.is_empty() {
                        block.push_str(&line);
                        block.push('\n');
                        continue;
                    }
                    let f = decode(&block);
                    block.clear();
                    if let (Some(t), Some(b)) = (f.get("title"), f.get("body")) {
                        if !window_in_front(&app) {
                            let _ = app.notification().builder().title(t).body(b).show();
                        }
                    }
                }
            }
            let _ = child.kill();
            let _ = child.wait();
        }
        std::thread::sleep(Duration::from_secs(5));
    }
}

// ── startup ─────────────────────────────────────────────────────────────────

/** Packaged only: sync ~/argent-safehouse with the app, and ask once to set up Claude Code. None = quit. */
fn prepare_packaged(app: &AppHandle, shell: &Shell, p: &Packaged) -> Option<bool> {
    let version = app.package_info().version.to_string();
    let extra = vec![
        "--home".into(), p.home.to_string_lossy().into_owned(),
        "--src".into(), p.resources.join("payload").to_string_lossy().into_owned(),
        "--runtime-src".into(), p.resources.join("runtime").join(if cfg!(windows) { "node.exe" } else { "node" }).to_string_lossy().into_owned(),
        "--seed".into(), p.resources.join("app").join("desktop").join("seed").to_string_lossy().into_owned(),
        "--version".into(), version,
    ];
    let f = match shell.helper("sync", &extra) {
        Ok(f) => f,
        Err(e) => {
            error_box(app, "Argent cannot use its folder", &e);
            return None;
        }
    };
    if !Shell::yes(&f, "ok") {
        error_box(app, "Argent cannot use its folder", f.get("message").map(String::as_str).unwrap_or(""));
        return None;
    }
    if !Shell::yes(&f, "hooks") {
        offer_setup(app, shell, &p.home);
    }
    Some(Shell::yes(&f, "changed"))
}

const SETUP_DETAIL: &str = "Argent needs hooks in Claude Code to see your sessions. Setting up will:\n\
• add Argent's hooks and a status line to ~/.claude/settings.json (a backup is made first)\n\
• add a short \"Standing Orders\" block to ~/.claude/CLAUDE.md (also backed up)\n\
• copy the operative agents into ~/.claude/agents (yours are never overwritten)\n\
• create a private token that only the hooks and the Wire share\n\n\
Hooks run on the Node that ships with Argent, so Claude Code needs no Node of its own.";

/** Ask before touching ~/.claude, and offer a preview (desktop/main.mjs offerSetup): Set up, Show what it will change, Not now. */
fn offer_setup(app: &AppHandle, shell: &Shell, home: &Path) {
    let home_arg = vec!["--home".to_string(), home.to_string_lossy().into_owned()];
    loop {
        let answer = app
            .dialog()
            .message(format!("Set up Argent for Claude Code?\n\n{SETUP_DETAIL}"))
            .title("Argent Safehouse")
            .kind(MessageDialogKind::Info)
            .buttons(MessageDialogButtons::YesNoCancelCustom("Set up".into(), "Show what it will change".into(), "Not now".into()))
            .blocking_show_with_result();
        let dry = match answer {
            MessageDialogResult::Yes => false,
            MessageDialogResult::No => true,
            MessageDialogResult::Custom(s) if s == "Set up" => false,
            MessageDialogResult::Custom(s) if s == "Show what it will change" => true,
            _ => return, // Not now, or the dialog was closed
        };
        let mut args = home_arg.clone();
        if dry {
            args.push("--dry".into());
        }
        let f = shell.helper("setup", &args).unwrap_or_default();
        let output = f.get("output").cloned().unwrap_or_default();
        if dry {
            message_box(app, MessageDialogKind::Info, "This is what setting up would change", &output);
            continue;
        }
        if !Shell::yes(&f, "ok") {
            error_box(app, "Setup did not finish", &output);
            return;
        }
        message_box(app, MessageDialogKind::Info, "Argent is set up.", "Restart any Claude Code session that is already running so it picks up the hooks.");
        return;
    }
}

/** Open the tray and the window on the main thread, and wait for it. */
fn open_ui(app: &AppHandle) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let a = app.clone();
    app.run_on_main_thread(move || {
        let r = create_tray(&a).and_then(|_| create_window(&a)).map_err(|e| e.to_string());
        let _ = tx.send(r);
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?
}

/** The fresh launch (desktop/main.mjs whenReady). Err = could not start; the caller says why and quits. */
fn start_up(app: &AppHandle) -> Result<bool, String> {
    let shell = app.state::<Arc<Shell>>().inner().clone();
    // The page bridge: only the Wire's own origin on this port may call the three commands and listen for open-accounts.
    app.add_capability(
        CapabilityBuilder::new("room")
            .remote(format!("http://127.0.0.1:{}/*", shell.port))
            .local(false)
            .window("main")
            .permission("allow-open-terminal")
            .permission("allow-notify")
            .permission("allow-restart-wire")
            .permission("core:event:allow-listen")
            .permission("core:event:allow-unlisten"),
    )
    .map_err(|e| e.to_string())?;

    let mut changed = false;
    if let Some(p) = &shell.packaged {
        match prepare_packaged(app, &shell, p) {
            Some(c) => changed = c,
            None => return Ok(false),
        }
    }

    // A fresh launch restarts a running Wire and starts a stopped one (ARG-086). One that cannot be stopped is kept and
    // the launch says so (ARG-087). The window opens only after this, and show_window does nothing until then.
    let mut kept: Option<(bool, String, String)> = None;
    if shell.node.is_none() {
        if probe(shell.port) {
            kept = Some((changed, "The Wire was not restarted.".into(),
                "Node.js 20 or newer was not found, so the app could not start the Wire again after stopping it. The Wire was left running.".into()));
        } else {
            error_box(app, "Node.js not found", "Argent needs Node.js 20 or newer on this computer to run its Wire (and Claude Code runs its hooks with it too).\n\nInstall it from https://nodejs.org, then start Argent again.");
            return Ok(false);
        }
    } else {
        let extra: Vec<String> = if changed { vec!["--changed".into()] } else { vec![] };
        let f = shell.wire_job(|| shell.helper("fresh", &extra)).ok_or("busy")??;
        if !Shell::yes(&f, "ok") {
            match f.get("error").map(String::as_str) {
                Some("node-missing") => error_box(app, "Node.js not found", "Argent needs Node.js 20 or newer on this computer to run its Wire (and Claude Code runs its hooks with it too).\n\nInstall it from https://nodejs.org, then start Argent again."),
                Some("start-failed") => error_box(app, "The Wire did not start", &format!("It did not answer on port {}.\n\nThe log says why:\n{}", shell.port, f.get("logPath").map(String::as_str).unwrap_or(""))),
                other => return Err(other.unwrap_or("the helper gave no answer").to_string()),
            }
            return Ok(false);
        }
        if Shell::yes(&f, "kept") {
            eprintln!("kept the running Wire (not restarted): {:?}", f.get("reason"));
            kept = Some((changed, f.get("message").cloned().unwrap_or_default(), f.get("detail").cloned().unwrap_or_default()));
        }
    }

    open_ui(app)?;
    shell.ready.store(true, Ordering::SeqCst);
    let a = app.clone();
    std::thread::spawn(move || watch_clearance(a));
    // Every launch that had to keep the running Wire says so: it may be older code that the app cannot replace on its own.
    if let Some((changed, message, detail)) = kept {
        message_box(app, if changed { MessageDialogKind::Warning } else { MessageDialogKind::Info }, &message, &detail);
    }
    Ok(true)
}

fn main() {
    tauri::Builder::default()
        // Registered first: a second launch only brings the first one forward.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| show_window(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![open_terminal, notify, restart_wire])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let shell = window.app_handle().state::<Arc<Shell>>();
                if !shell.quitting.load(Ordering::SeqCst) {
                    api.prevent_close(); // close = hide to the tray
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            app.manage(Arc::new(build_shell(&handle)));
            std::thread::spawn(move || {
                let quit = match start_up(&handle) {
                    Ok(true) => false,
                    Ok(false) => true,
                    Err(e) => {
                        // Startup failed. Without a window or tray the app would sit on the single-instance lock, and a
                        // second launch would do nothing: say why and quit (ARG-086).
                        error_box(&handle, "Argent could not start", &e);
                        true
                    }
                };
                if quit {
                    handle.state::<Arc<Shell>>().quitting.store(true, Ordering::SeqCst);
                    handle.exit(0);
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Argent Safehouse")
        .run(|app, event| {
            if let RunEvent::ExitRequested { code: None, api, .. } = event {
                if !app.state::<Arc<Shell>>().quitting.load(Ordering::SeqCst) {
                    api.prevent_exit(); // stay in the tray; only the tray's Quit exits
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(s: &str) -> Url {
        s.parse().unwrap()
    }

    #[test]
    fn port_falls_back_to_7717() {
        assert_eq!(parse_port(Some("7796")), 7796);
        for bad in [None, Some(""), Some("0"), Some("70000"), Some("77x"), Some("-1"), Some("7796/@evil.com")] {
            assert_eq!(parse_port(bad), 7717, "{bad:?}");
        }
    }

    #[test]
    fn only_the_rooms_own_origin_is_local() {
        assert!(is_local_room(&u("http://127.0.0.1:7717/"), 7717));
        assert!(is_local_room(&u("http://127.0.0.1:7717/?view=tactical&project=handler-2"), 7717));
        for bad in ["http://127.0.0.1:7718/", "http://localhost:7717/", "https://127.0.0.1:7717/", "http://127.0.0.1.evil.com:7717/",
            "http://user:pw@127.0.0.1:7717/", "http://127.0.0.1:7717@evil.com/", "http://evil.com/", "file:///C:/x", "javascript:alert(1)"] {
            assert!(!is_local_room(&u(bad), 7717), "{bad}");
        }
    }

    #[test]
    fn only_https_leaves_for_the_browser() {
        assert!(external_url_ok(&u("https://docs.anthropic.com/x")));
        for bad in ["http://example.com", "file:///etc/passwd", "javascript:alert(1)", "ms-msdt:/x", "vscode://x"] {
            assert!(!external_url_ok(&u(bad)), "{bad}");
        }
    }

    #[test]
    fn decode_matches_the_helpers_encoding() {
        // The same text tests/desktop-tauri.test.mjs gets from encode().
        let f = decode("ok\ttrue\r\ndetail\tline one\\nline\\ttwo \\\\ C:\\\\x\\r\\n\nbroken line\n\tnokey\n");
        assert_eq!(f.get("ok").map(String::as_str), Some("true"));
        assert_eq!(f.get("detail").map(String::as_str), Some("line one\nline\ttwo \\ C:\\x\r\n"));
        assert_eq!(f.len(), 2);
    }

    #[test]
    fn bridge_gets_only_the_parsed_port() {
        let s = bridge_script(7796);
        assert!(s.contains("const PORT = '7796';"));
        assert!(!s.contains("__ARGENT_PORT__"));
    }

    #[test]
    fn every_permission_is_refused() {
        use PermissionKind::*;
        for kind in [Microphone, Camera, Geolocation, Notifications, ClipboardRead, DisplayCapture, Midi, Sensors,
            MediaKeySystemAccess, LocalFonts, WindowManagement, PointerLock, AutomaticDownloads, FileSystemAccess, Autoplay, Other] {
            assert_eq!(permission_response(kind), PermissionResponse::Deny, "{kind}");
        }
    }

    #[test]
    fn gate_allows_one_per_window() {
        let m = Mutex::new(HashMap::new());
        assert!(gate_allow(&m, "restart", Duration::from_secs(5)));
        assert!(!gate_allow(&m, "restart", Duration::from_secs(5)));
        assert!(gate_allow(&m, "other", Duration::from_secs(5)));
    }
}
