use serde::Serialize;
use tauri::{Manager, State, WebviewWindow};

use crate::map_client::NativeMapClient;
use crate::session_coordinator::SessionCoordinator;

#[derive(Serialize)]
pub(crate) struct StartupResponse {
    platform: &'static str,
    generation: u32,
    #[serde(rename = "installedVersion")]
    installed_version: String,
    #[serde(rename = "offlineMapsEnabled")]
    offline_maps_enabled: bool,
    #[serde(rename = "liveLocationEnabled")]
    live_location_enabled: bool,
}

#[tauri::command]
pub(crate) async fn skaters_native_ready(
    window: WebviewWindow,
    session: State<'_, SessionCoordinator>,
    _maps: State<'_, NativeMapClient>,
) -> Result<StartupResponse, String> {
    if window.label() != "main" {
        return Err("Unauthorized application window".into());
    }
    let platform = match std::env::consts::OS {
        "windows" => "windows",
        "macos" => "macos",
        "linux" => "linux",
        _ => return Err("Unsupported desktop platform".into()),
    };
    let generation = session.attach().await.map_err(str::to_owned)?;
    Ok(StartupResponse {
        platform, generation,
        installed_version: window.app_handle().package_info().version.to_string(),
        offline_maps_enabled: crate::offline_map_command::enabled(),
        live_location_enabled: crate::location_socket_command::enabled(),
    })
}
