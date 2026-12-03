use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{State, WebviewWindow};
use uuid::Uuid;

use crate::session_coordinator::SessionCoordinator;

pub(crate) fn enabled() -> bool {
    option_env!("SKATERS_NATIVE_LIVE_LOCATION") == Some("1")
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum LocationRequest {
    Open { id: String, binding: String },
    Poll { id: String },
    Close { id: String },
}

fn connection_id(value: &str) -> Result<Uuid, &'static str> {
    if value.len() != 36 { return Err("Invalid location connection identifier"); }
    let id = Uuid::parse_str(value).map_err(|_| "Invalid location connection identifier")?;
    if id.get_version_num() != 4 || id.to_string() != value {
        return Err("Invalid location connection identifier");
    }
    Ok(id)
}

async fn execute(session: &SessionCoordinator, generation: u32, request: LocationRequest) -> Result<Value, &'static str> {
    match request {
        LocationRequest::Open { id, binding } => {
            let id = connection_id(&id)?;
            if binding.len() != 64 || !binding.bytes().all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f')) {
                return Err("Invalid location session binding");
            }
            session.open_location(generation, id, binding).await?;
            Ok(json!({"accepted": true}))
        }
        LocationRequest::Poll { id } => {
            let snapshot = session.location_manager().poll(generation, connection_id(&id)?)?;
            serde_json::to_value(snapshot).map_err(|_| "Invalid location response")
        }
        LocationRequest::Close { id } => {
            session.location_manager().close(generation, connection_id(&id)?)?;
            Ok(json!({"accepted": true}))
        }
    }
}

#[tauri::command]
pub(crate) async fn skaters_location_socket_request(
    window: WebviewWindow,
    session: State<'_, SessionCoordinator>,
    generation: u32,
    request: LocationRequest,
) -> Result<Value, String> {
    if window.label() != "main" || !enabled() {
        return Err("Native live location unavailable".into());
    }
    execute(session.inner(), generation, request).await.map_err(str::to_owned)
}
