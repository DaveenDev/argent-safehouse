// The app manifest lists the three page commands. With it, Tauri checks the ACL on every app command, so only the
// runtime capability added in main.rs (the Wire's own origin and port) can reach them.
fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["open_terminal", "notify", "restart_wire"])),
    )
    .expect("failed to run tauri-build");
}
