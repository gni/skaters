use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{State, WebviewWindow};
use uuid::Uuid;

use crate::map_client::NativeMapClient;
use crate::map_tile_format::validate_coordinates;
use crate::offline_catalog::{valid_id, MAX_PACKAGE_BYTES};
use crate::offline_map_manager::OfflineMapManager;

pub(crate) fn enabled() -> bool {
    option_env!("SKATERS_NATIVE_OFFLINE_MAPS") == Some("1")
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum OfflineMapRequest {
    Catalog,
    Installed,
    Install {
        id: String,
        version: u32,
        sha256: String,
        #[serde(rename = "sizeBytes")]
        size_bytes: u64,
        #[serde(rename = "allowMetered")]
        allow_metered: bool,
    },
    Progress,
    Cancel { #[serde(rename = "transferId")] transfer_id: String },
    Remove { id: String, version: u32, confirmed: bool },
    Tile { id: String, version: u32, sha256: String, z: u32, x: u32, y: u32 },
    Parks { id: String, version: u32, sha256: String },
}

fn require_region(id: &str) -> Result<(), &'static str> {
    if !valid_id(id) { return Err("Invalid offline map region"); }
    Ok(())
}

fn require_version(version: u32) -> Result<(), &'static str> {
    if !(1..=i32::MAX as u32).contains(&version) { return Err("Invalid offline map version"); }
    Ok(())
}

fn require_checksum(sha256: &str) -> Result<(), &'static str> {
    if sha256.len() != 64 || !sha256.bytes().all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f')) {
        return Err("Invalid offline map checksum");
    }
    Ok(())
}

fn require_transfer(id: &str) -> Result<(), &'static str> {
    if id.len() != 36 || !Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id) {
        return Err("Invalid offline map transfer");
    }
    Ok(())
}

async fn dispatch(manager: &Arc<OfflineMapManager>, maps: &NativeMapClient, request: OfflineMapRequest) -> Result<Value, &'static str> {
    match request {
        OfflineMapRequest::Catalog => {
            let catalog = maps.offline_catalog().await?;
            Ok(json!({ "catalog": catalog }))
        }
        OfflineMapRequest::Installed => {
            let packages = manager.installed_packages().await?;
            Ok(json!({ "catalog": { "schemaVersion": 1, "packages": packages } }))
        }
        OfflineMapRequest::Install { id, version, sha256, size_bytes, allow_metered } => {
            // Desktop network cost cannot yet be reliably determined across all targets.
            if !allow_metered { return Err("Network cost confirmation required"); }
            require_region(&id)?;
            require_version(version)?;
            require_checksum(&sha256)?;
            if !(4096..=MAX_PACKAGE_BYTES).contains(&size_bytes) {
                return Err("Invalid offline map size");
            }
            let package = manager.install(id, version, sha256, size_bytes).await?;
            Ok(json!({ "package": package }))
        }
        OfflineMapRequest::Progress => Ok(json!({ "progress": manager.progress()? })),
        OfflineMapRequest::Cancel { transfer_id } => {
            require_transfer(&transfer_id)?;
            Ok(json!({ "cancelled": manager.cancel(&transfer_id)? }))
        }
        OfflineMapRequest::Remove { id, version, confirmed } => {
            require_region(&id)?;
            require_version(version)?;
            if !confirmed { return Err("Offline map removal requires confirmation"); }
            manager.remove(id, version).await?;
            Ok(json!({ "removed": true }))
        }
        OfflineMapRequest::Parks { id, version, sha256 } => {
            require_region(&id)?;
            require_version(version)?;
            require_checksum(&sha256)?;
            let parks = manager.parks(id, version, sha256).await?;
            Ok(json!({ "parks": parks }))
        }
        OfflineMapRequest::Tile { id, version, sha256, z, x, y } => {
            require_region(&id)?;
            require_version(version)?;
            require_checksum(&sha256)?;
            validate_coordinates(z, x, y)?;
            let encoded = manager.tile(id, version, sha256, z, x, y).await?.map(|bytes| STANDARD.encode(bytes));
            Ok(json!({ "encoded": encoded }))
        }
    }
}

#[tauri::command]
pub(crate) async fn skaters_offline_map_request(
    window: WebviewWindow,
    manager: State<'_, Arc<OfflineMapManager>>,
    maps: State<'_, NativeMapClient>,
    request: OfflineMapRequest,
) -> Result<Value, String> {
    if window.label() != "main" || !enabled() {
        return Err("Offline maps unavailable".into());
    }
    dispatch(manager.inner(), maps.inner(), request).await.map_err(str::to_owned)
}
