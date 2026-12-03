use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use tauri::{State, WebviewWindow};

use crate::request_policy::authorize_target;
use crate::session_coordinator::{SessionCoordinator, SessionRequest};

const MAX_REQUEST_BYTES: usize = 512 * 1024;
const MAX_HEADER_BYTES: usize = 8192;

// May contain passwords or private user data. Never derive Debug or log it.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ApiCommandRequest {
    path: String,
    method: String,
    headers: BTreeMap<String, String>,
    body: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct ApiCommandResponse {
    status: u16,
    headers: BTreeMap<String, String>,
    body: Option<String>,
}

fn is_lower_hex(value: &str, length: usize) -> bool {
    value.len() == length && value.bytes().all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
}

impl ApiCommandRequest {
    fn into_session_request(self) -> Result<SessionRequest, &'static str> {
        authorize_target(&self.method, &self.path)?;
        if self.headers.len() > 5 {
            return Err("Unsupported native request headers");
        }
        let mut header_bytes = 0usize;
        for (name, value) in &self.headers {
            header_bytes = header_bytes.saturating_add(name.len()).saturating_add(value.len());
            if header_bytes > MAX_HEADER_BYTES || value.bytes().any(|byte| !(0x20..=0x7e).contains(&byte)) {
                return Err("Invalid native request headers");
            }
            let valid = match name.as_str() {
                "accept" => value == "application/json",
                "content-type" => value.split(';').next().is_some_and(|media| media.trim().eq_ignore_ascii_case("application/json")),
                "x-skater-action" => value == "1",
                "x-skater-session" => is_lower_hex(value, 64),
                "x-skater-share-revision" => is_lower_hex(value, 32),
                _ => false,
            };
            if !valid {
                return Err("Unsupported native request header");
            }
        }
        if let Some(body) = &self.body {
            if body.len() > MAX_REQUEST_BYTES || matches!(self.method.as_str(), "GET" | "HEAD")
                || !self.headers.contains_key("content-type") {
                return Err("Invalid native request body");
            }
            // Validate JSON without including parser details or input in errors.
            serde_json::from_str::<serde_json::Value>(body).map_err(|_| "Invalid JSON request body")?;
        }
        let binding = self.headers.get("x-skater-session").cloned();
        let share_revision = self.headers.get("x-skater-share-revision").cloned();
        let revision_required = (self.method == "POST" && self.path.starts_with("/api/location/share/"))
            || (self.method == "PUT" && self.path.starts_with("/api/meetups/"));
        if revision_required != share_revision.is_some() {
            return Err("Invalid or missing share revision");
        }
        Ok(SessionRequest {
            method: self.method,
            path: self.path,
            binding,
            share_revision,
            body: self.body,
        })
    }
}

#[tauri::command]
pub(crate) async fn skaters_api_request(
    window: WebviewWindow,
    coordinator: State<'_, SessionCoordinator>,
    generation: u32,
    request: ApiCommandRequest,
) -> Result<ApiCommandResponse, String> {
    if window.label() != "main" {
        return Err("Unauthorized application window".into());
    }
    let request = request.into_session_request().map_err(str::to_owned)?;
    let response = coordinator.send(generation, request).await.map_err(str::to_owned)?;
    let headers = response.headers.into_iter().filter(|(name, _)| {
        matches!(name.as_str(), "content-type" | "x-skater-session" | "x-skaters-next-after" | "x-skaters-next-before" | "x-request-id" | "retry-after")
    }).collect();
    Ok(ApiCommandResponse { status: response.status, headers, body: response.body })
}
