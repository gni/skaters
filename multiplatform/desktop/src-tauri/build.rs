fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["skaters_api_request", "skaters_map_tile", "skaters_map_geocode", "skaters_native_ready", "skaters_open_external", "skaters_offline_map_request", "skaters_location_socket_request"])),
    )
    .expect("Failed to prepare desktop application permissions");
}
