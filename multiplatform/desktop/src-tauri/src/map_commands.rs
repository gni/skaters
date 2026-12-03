use tauri::{State, WebviewWindow};

use crate::map_client::{GeocoderResponse, NativeMapClient};

#[tauri::command]
pub(crate) async fn skaters_map_tile(
    window: WebviewWindow,
    maps: State<'_, NativeMapClient>,
    z: u32,
    x: u32,
    y: u32,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("Unauthorized application window".into());
    }
    maps.tile(z, x, y).await.map_err(str::to_owned)
}

#[tauri::command]
pub(crate) async fn skaters_map_geocode(
    window: WebviewWindow,
    maps: State<'_, NativeMapClient>,
    operation: String,
    query: String,
) -> Result<GeocoderResponse, String> {
    if window.label() != "main" {
        return Err("Unauthorized application window".into());
    }
    maps.geocode(&operation, &query).await.map_err(str::to_owned)
}
