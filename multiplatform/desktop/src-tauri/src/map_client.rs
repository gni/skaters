use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::{header, redirect::Policy, Client, Url};
use serde::Serialize;
use tokio::sync::Semaphore;

use crate::map_tile_format::{validate_coordinates, validate_png, MAX_TILE_BYTES};
use crate::offline_catalog::{OfflineMapCatalog, MAX_CATALOG_BYTES};

const MAX_GEOCODER_BYTES: usize = 1024 * 1024;

pub(crate) struct NativeMapClient {
    origin: Url,
    client: Client,
    tile_slots: Semaphore,
    geocoder_slots: Semaphore,
}

#[derive(Serialize)]
pub(crate) struct GeocoderResponse {
    pub(crate) status: u16,
    pub(crate) body: String,
}

impl NativeMapClient {
    pub(crate) fn new(origin: &str) -> Result<Self, &'static str> {
        let origin = Url::parse(origin).map_err(|_| "Invalid map service origin")?;
        if origin.scheme() != "https" || origin.host_str().is_none()
            || !origin.username().is_empty() || origin.password().is_some()
            || origin.path() != "/" || origin.query().is_some() || origin.fragment().is_some() {
            return Err("Invalid map service origin");
        }
        let client = Client::builder()
            .https_only(true)
            .use_rustls_tls()
            .min_tls_version(reqwest::tls::Version::TLS_1_3)
            .redirect(Policy::none())
            .retry(reqwest::retry::never())
            .no_proxy()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(15))
            .pool_max_idle_per_host(8)
            .build().map_err(|_| "Unable to initialize map transport")?;
        Ok(Self { origin, client, tile_slots: Semaphore::new(12), geocoder_slots: Semaphore::new(2) })
    }

    async fn get(&self, path: &str, query: Option<&str>, media_type: &str, limit: usize) -> Result<(u16, Vec<u8>), &'static str> {
        let mut destination = self.origin.join(path).map_err(|_| "Invalid map destination")?;
        if destination.origin() != self.origin.origin() {
            return Err("Invalid map destination");
        }
        destination.set_query(query);
        let mut response = self.client.get(destination)
            .header(header::ACCEPT, media_type)
            .header(header::CACHE_CONTROL, "no-store")
            .send().await.map_err(|_| "Map service request failed")?;
        let status = response.status();
        if status.is_redirection() { return Err("Unexpected map service redirect"); }
        if !status.is_success() { return Ok((status.as_u16(), Vec::new())); }
        let actual_type = response.headers().get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(';').next())
            .map(str::trim).ok_or("Missing map response content type")?;
        if !actual_type.eq_ignore_ascii_case(media_type) {
            return Err("Unexpected map response content type");
        }
        if response.content_length().is_some_and(|size| size > limit as u64) {
            return Err("Map response exceeds size limit");
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| "Unable to read map response")? {
            if chunk.len() > limit.saturating_sub(bytes.len()) {
                return Err("Map response exceeds size limit");
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok((status.as_u16(), bytes))
    }

    pub(crate) async fn tile(&self, z: u32, x: u32, y: u32) -> Result<String, &'static str> {
        validate_coordinates(z, x, y)?;
        let _slot = self.tile_slots.try_acquire().map_err(|_| "Map tile service is busy")?;
        let path = format!("/maps/tiles/{z}/{x}/{y}.png");
        let (status, bytes) = self.get(&path, None, "image/png", MAX_TILE_BYTES).await?;
        if status != 200 {
            return Err("Map tile unavailable");
        }
        validate_png(&bytes)?;
        Ok(STANDARD.encode(bytes))
    }

    /// Explicit package-management operation; never called automatically by map rendering.
    pub(crate) async fn offline_catalog(&self) -> Result<OfflineMapCatalog, &'static str> {
        let _slot = self.geocoder_slots.try_acquire().map_err(|_| "Map service is busy")?;
        let (status, bytes) = self.get("/maps/offline/catalog.json", None, "application/json", MAX_CATALOG_BYTES).await?;
        if status != 200 {
            return Err("Offline map catalog unavailable");
        }
        OfflineMapCatalog::parse(&bytes)
    }

    pub(crate) async fn geocode(&self, operation: &str, query: &str) -> Result<GeocoderResponse, &'static str> {
        let query = validate_query(operation, query)?;
        let _slot = self.geocoder_slots.try_acquire().map_err(|_| "Geocoder is busy")?;
        let path = format!("/maps/geocoder/{operation}");
        let (status, bytes) = self.get(&path, Some(&query), "application/json", MAX_GEOCODER_BYTES).await?;
        let body = if (200..300).contains(&status) && !bytes.is_empty() {
            let body = String::from_utf8(bytes).map_err(|_| "Invalid geocoder response encoding")?;
            serde_json::from_str::<serde_json::Value>(&body).map_err(|_| "Invalid geocoder response")?;
            body
        } else {
            String::from("{}")
        };
        Ok(GeocoderResponse { status, body })
    }
}

fn validate_query(operation: &str, query: &str) -> Result<String, &'static str> {
    if query.is_empty() || query.len() > 4096 || !query.is_ascii() {
        return Err("Invalid geocoder query");
    }
    let mut fields = std::collections::BTreeMap::new();
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        if fields.insert(key.into_owned(), value.into_owned()).is_some() {
            return Err("Duplicate geocoder parameter");
        }
    }
    let mut normalized = url::form_urlencoded::Serializer::new(String::new());
    match operation {
        "search" => {
            let address = fields.get("q").map(|value| value.trim()).ok_or("Missing address")?;
            if fields.len() != 2 || fields.get("format").map(String::as_str) != Some("json")
                || address.is_empty() || address.chars().count() > 300 || address.chars().any(char::is_control) {
                return Err("Invalid address search");
            }
            normalized.append_pair("format", "json").append_pair("q", address);
        }
        "reverse" => {
            if fields.len() != 3 || fields.get("format").map(String::as_str) != Some("jsonv2") {
                return Err("Invalid reverse geocoder query");
            }
            let latitude = fields.get("lat").and_then(|value| value.parse::<f64>().ok()).ok_or("Invalid latitude")?;
            let longitude = fields.get("lon").and_then(|value| value.parse::<f64>().ok()).ok_or("Invalid longitude")?;
            if !latitude.is_finite() || !longitude.is_finite() || latitude.abs() > 90.0 || longitude.abs() > 180.0 {
                return Err("Invalid reverse geocoding coordinates");
            }
            normalized.append_pair("format", "jsonv2").append_pair("lat", &latitude.to_string()).append_pair("lon", &longitude.to_string());
        }
        _ => return Err("Unsupported geocoding operation"),
    }
    Ok(normalized.finish())
}
