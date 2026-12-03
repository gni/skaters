use std::{
    collections::BTreeMap,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use reqwest::{Client, Method, Url, redirect::Policy, header};

use crate::request_policy::{authorize_target, SessionPolicy};
use crate::session_state::SessionState;

const MAX_REQUEST_BYTES: usize = 512 * 1024;
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
const RESPONSE_HEADERS: &[&str] = &[
    "content-type", "x-skaters-next-after", "x-skaters-next-before",
    "x-request-id", "retry-after",
];

pub(crate) struct NativeHttpClient {
    origin: Url,
    client: Client,
}

pub(crate) struct ApiResponse {
    pub(crate) status: u16,
    pub(crate) headers: BTreeMap<String, String>,
    pub(crate) body: Option<String>,
}

struct PrivateResponse {
    status: u16,
    headers: header::HeaderMap,
    body: Option<String>,
}

pub(crate) fn unix_now() -> Result<i64, &'static str> {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "Invalid system clock")?
        .as_secs();
    i64::try_from(seconds).map_err(|_| "Invalid system clock")
}

impl NativeHttpClient {
    /// The origin must come from trusted native configuration, never the WebView.
    pub(crate) fn new(origin: &str) -> Result<Self, &'static str> {
        let origin = Url::parse(origin).map_err(|_| "Invalid backend origin")?;
        if origin.scheme() != "https"
            || origin.host_str().is_none()
            || !origin.username().is_empty()
            || origin.password().is_some()
            || origin.path() != "/"
            || origin.query().is_some()
            || origin.fragment().is_some()
        {
            return Err("Invalid backend origin");
        }
        let client = Client::builder()
            .https_only(true)
            .use_rustls_tls()
            .min_tls_version(reqwest::tls::Version::TLS_1_3)
            .redirect(Policy::none())
            .retry(reqwest::retry::never())
            .no_proxy()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .pool_max_idle_per_host(4)
            .build()
            .map_err(|_| "Unable to initialize secure transport")?;
        Ok(Self { origin, client })
    }

    pub(crate) fn location_origin(&self) -> &Url {
        &self.origin
    }

    /// The caller must hold exclusive session ownership for the entire exchange.
    /// This operation must not be dropped after credential-changing dispatch.
    /// Secure persistence must complete before exposing credential changes to JS.
    pub(crate) async fn send(
        &self,
        session: &mut SessionState,
        method: &str,
        target: &str,
        supplied_binding: Option<&str>,
        share_revision: Option<&str>,
        body: Option<String>,
    ) -> Result<ApiResponse, &'static str> {
        let policy = authorize_target(method, target)?;
        if body.as_ref().is_some_and(|body| body.len() > MAX_REQUEST_BYTES)
            || (matches!(method, "GET" | "HEAD") && body.is_some())
        {
            return Err("Invalid request body");
        }
        let destination = self.origin.join(target).map_err(|_| "Invalid API destination")?;
        if destination.origin() != self.origin.origin() {
            return Err("Invalid API destination");
        }
        let revision_required = (method == "POST" && target.starts_with("/api/location/share/"))
            || (method == "PUT" && target.starts_with("/api/meetups/"));
        let revision = match share_revision {
            Some(value) if revision_required && value.len() == 32
                && value.bytes().all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f')) => {
                Some(header::HeaderValue::from_str(value).map_err(|_| "Invalid share revision")?)
            }
            None if !revision_required => None,
            _ => return Err("Invalid or missing share revision"),
        };
        let http_method = Method::from_bytes(method.as_bytes()).map_err(|_| "Invalid API method")?;
        let mut headers = session.prepare_request(method, target, supplied_binding, unix_now()?)?;
        if let Some(revision) = revision {
            headers.insert("x-skater-share-revision", revision);
        }
        let result = self.exchange(http_method, destination, headers, body).await;
        let response = match result {
            Ok(response) => response,
            Err(error) => {
                session.transport_failed(method, target);
                return Err(error);
            }
        };
        let now = match unix_now() {
            Ok(now) => now,
            Err(error) => {
                session.transport_failed(method, target);
                return Err(error);
            }
        };
        session.finish_request(method, target, response.status, &response.headers, now)?;
        let mut headers = BTreeMap::new();
        for name in RESPONSE_HEADERS {
            if let Some(value) = response.headers.get(*name).and_then(|value| value.to_str().ok()) {
                headers.insert((*name).to_owned(), value.to_owned());
            }
        }
        if policy == SessionPolicy::BootstrapSession && (200..300).contains(&response.status) {
            if let Some(binding) = response.headers.get("x-skater-session").and_then(|value| value.to_str().ok()) {
                headers.insert("x-skater-session".to_owned(), binding.to_owned());
            }
        }
        Ok(ApiResponse { status: response.status, headers, body: response.body })
    }

    async fn exchange(
        &self,
        method: Method,
        destination: Url,
        headers: header::HeaderMap,
        body: Option<String>,
    ) -> Result<PrivateResponse, &'static str> {
        let mut request = self.client.request(method.clone(), destination)
            .headers(headers)
            .header(header::ACCEPT, "application/json")
            .header(header::CACHE_CONTROL, "no-store");
        if !matches!(method, Method::GET | Method::HEAD) {
            request = request
                .header(header::ORIGIN, self.origin.origin().ascii_serialization())
                .header("X-Skater-Action", "1")
                .header(header::CONTENT_TYPE, "application/json");
        }
        if let Some(body) = body {
            request = request.body(body);
        }
        let mut response = request.send().await.map_err(|_| "Network request failed")?;
        let status = response.status();
        if status.is_redirection() {
            return Err("Unexpected API redirect");
        }
        if response.content_length().is_some_and(|length| length > MAX_RESPONSE_BYTES as u64) {
            return Err("API response exceeds size limit");
        }
        let headers = response.headers().clone();
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| "Unable to read API response")? {
            if chunk.len() > MAX_RESPONSE_BYTES.saturating_sub(bytes.len()) {
                return Err("API response exceeds size limit");
            }
            bytes.extend_from_slice(&chunk);
        }
        let body = if bytes.is_empty() {
            None
        } else {
            let media_type = headers.get(header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.split(';').next())
                .map(str::trim)
                .ok_or("Missing API response content type")?;
            if !media_type.eq_ignore_ascii_case("application/json") {
                return Err("Unexpected API response content type");
            }
            let body = String::from_utf8(bytes).map_err(|_| "Invalid API response encoding")?;
            serde_json::from_str::<serde_json::Value>(&body)
                .map_err(|_| "Invalid API response JSON")?;
            Some(body)
        };
        Ok(PrivateResponse { status: status.as_u16(), headers, body })
    }
}
