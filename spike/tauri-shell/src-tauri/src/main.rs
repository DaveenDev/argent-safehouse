// M-032 spike: one window on the running Wire (WebviewUrl::External).
// No IPC, tray or sidecar. The Ops Room is not bundled: a local frontend would
// 403 every write (FINDINGS.md section 3).
//
// Env (all optional):
//   ARGENT_PORT              Wire port, default 7717
//   ARGENT_SPIKE_PATH        path + query to load, default "/" (e.g. "/?view=3d")
//   ARGENT_SPIKE_LOG         file that gets timing lines (start, page load finished)
//   ARGENT_SPIKE_DEBUG_PORT  opens WebView2 remote debugging on this port (measurement only)
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::Write;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::webview::PageLoadEvent;
use tauri::{WebviewUrl, WebviewWindowBuilder};

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn log_line(msg: &str) {
    if let Ok(path) = std::env::var("ARGENT_SPIKE_LOG") {
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(f, "{} {}", now_ms(), msg);
        }
    }
}

fn wire_url() -> String {
    let port = std::env::var("ARGENT_PORT")
        .ok()
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(7717);
    let path = std::env::var("ARGENT_SPIKE_PATH").unwrap_or_else(|_| "/".to_string());
    format!("http://127.0.0.1:{}{}", port, path)
}

fn main() {
    log_line("main_start");
    let url = wire_url();
    tauri::Builder::default()
        .setup(move |app| {
            let parsed = url.parse().expect("bad Wire URL");
            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed))
                .title("Argent Safehouse (Tauri spike)")
                .inner_size(1400.0, 900.0)
                .min_inner_size(900.0, 600.0)
                .on_page_load(|_w, payload| {
                    if let PageLoadEvent::Finished = payload.event() {
                        log_line(&format!("page_finished {}", payload.url()));
                    }
                });
            if let Ok(dbg) = std::env::var("ARGENT_SPIKE_DEBUG_PORT") {
                // Keep Tauri's default WebView2 flags and add the debug port.
                builder = builder.additional_browser_args(&format!(
                    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={}",
                    dbg
                ));
            }
            builder.build()?;
            log_line("window_built");
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the Tauri spike");
}
