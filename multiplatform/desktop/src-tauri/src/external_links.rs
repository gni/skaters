use serde::Deserialize;
use tauri::WebviewWindow;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum ExternalDestination {
    OpenstreetmapCopyright,
    Leaflet,
    ParkMap { latitude: f64, longitude: f64 },
    ParkDirections { latitude: f64, longitude: f64 },
}

fn validate_coordinates(latitude: f64, longitude: f64) -> Result<(), String> {
    if !latitude.is_finite() || !longitude.is_finite() || latitude.abs() > 90.0 || longitude.abs() > 180.0 {
        return Err("Invalid park coordinates".into());
    }
    Ok(())
}

impl ExternalDestination {
    fn into_url(self) -> Result<String, String> {
        match self {
            Self::OpenstreetmapCopyright => Ok("https://www.openstreetmap.org/copyright".into()),
            Self::Leaflet => Ok("https://leafletjs.com/".into()),
            Self::ParkMap { latitude, longitude } => {
                validate_coordinates(latitude, longitude)?;
                Ok(format!("https://www.openstreetmap.org/?mlat={latitude}&mlon={longitude}#map=17/{latitude}/{longitude}"))
            }
            Self::ParkDirections { latitude, longitude } => {
                validate_coordinates(latitude, longitude)?;
                Ok(format!("https://www.google.com/maps/dir/?api=1&destination={latitude}%2C{longitude}"))
            }
        }
    }
}

#[tauri::command]
pub(crate) fn skaters_open_external(window: WebviewWindow, destination: ExternalDestination) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Unauthorized application window".into());
    }
    let url = destination.into_url()?;
    tauri_plugin_opener::open_url(url, None::<&str>)
        .map_err(|_| "Unable to open the system browser".into())
}
