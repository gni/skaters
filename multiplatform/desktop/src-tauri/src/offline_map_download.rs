use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use reqwest::{header, redirect::Policy, Client, Url};
use sha2::{Digest, Sha256};
use tokio::fs::File;
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio::sync::watch;

use crate::offline_catalog::OfflineMapPackage;

/// One explicit transfer. The package manager owns staging and publication.
pub(crate) struct OfflineMapDownload {
    origin: Url,
    client: Client,
    started: AtomicBool,
    cancelled: watch::Sender<bool>,
}

async fn wait_for_cancellation(receiver: &mut watch::Receiver<bool>) {
    let _ = receiver.wait_for(|cancelled| *cancelled).await;
}

impl OfflineMapDownload {
    pub(crate) fn new(canonical_origin: &str) -> Result<Self, &'static str> {
        let origin = Url::parse(canonical_origin).map_err(|_| "Invalid offline map origin")?;
        if origin.scheme() != "https" || origin.host_str().is_none()
            || !origin.username().is_empty() || origin.password().is_some()
            || origin.path() != "/" || origin.query().is_some() || origin.fragment().is_some() {
            return Err("Invalid offline map origin");
        }
        let client = Client::builder()
            .https_only(true)
            .use_rustls_tls()
            .min_tls_version(reqwest::tls::Version::TLS_1_3)
            .redirect(Policy::none())
            .retry(reqwest::retry::never())
            .no_proxy()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(300))
            .build().map_err(|_| "Offline map transport unavailable")?;
        let (cancelled, _) = watch::channel(false);
        Ok(Self { origin, client, started: AtomicBool::new(false), cancelled })
    }

    pub(crate) fn cancel(&self) {
        self.cancelled.send_replace(true);
    }

    pub(crate) fn check_cancelled(&self) -> Result<(), &'static str> {
        if *self.cancelled.borrow() { Err("Offline map download cancelled") } else { Ok(()) }
    }

    /// Accept only a validated native catalog entry and an exclusive empty file.
    /// A successful transfer is not an installed package.
    pub(crate) async fn download(
        &self,
        package: &OfflineMapPackage,
        output: &mut File,
        mut progress: impl FnMut(u64, u64),
    ) -> Result<(), &'static str> {
        if self.started.swap(true, Ordering::AcqRel) {
            return Err("Offline map transfer already used");
        }
        self.check_cancelled()?;
        package.validate()?;
        let metadata = output.metadata().await.map_err(|_| "Invalid staging file")?;
        if !metadata.is_file() || metadata.len() != 0
            || output.stream_position().await.map_err(|_| "Invalid staging file")? != 0 {
            return Err("Invalid staging file");
        }
        let path = package.download_path();
        let destination = self.origin.join(&path).map_err(|_| "Invalid offline map destination")?;
        if destination.origin() != self.origin.origin() || destination.path() != path
            || destination.query().is_some() || destination.fragment().is_some() {
            return Err("Invalid offline map destination");
        }
        let expected = package.size_bytes();
        let mut cancellation = self.cancelled.subscribe();
        let request = self.client.get(destination.clone())
            .header(header::ACCEPT, "application/octet-stream")
            .header(header::ACCEPT_ENCODING, "identity")
            .header(header::CACHE_CONTROL, "no-store");
        let mut response = tokio::select! {
            biased;
            _ = wait_for_cancellation(&mut cancellation) => return Err("Offline map download cancelled"),
            result = request.send() => result.map_err(|_| "Offline map download unavailable")?,
        };
        if response.status().as_u16() != 200 || response.url() != &destination {
            return Err("Offline map download unavailable");
        }
        {
            let mut types = response.headers().get_all(header::CONTENT_TYPE).iter();
            let media = types.next().and_then(|value| value.to_str().ok())
                .and_then(|value| value.split(';').next()).map(str::trim);
            if !media.is_some_and(|value| value.eq_ignore_ascii_case("application/octet-stream"))
                || types.next().is_some() {
                return Err("Invalid offline map response format");
            }
            let mut encodings = response.headers().get_all(header::CONTENT_ENCODING).iter();
            if let Some(value) = encodings.next() {
                if !value.to_str().is_ok_and(|value| value.eq_ignore_ascii_case("identity"))
                    || encodings.next().is_some() {
                    return Err("Unsupported offline map encoding");
                }
            }
            if response.headers().contains_key(header::CONTENT_RANGE)
                || response.content_length().is_some_and(|length| length != expected) {
                return Err("Offline map size mismatch");
            }
        }
        let mut digest = Sha256::new();
        let mut received = 0u64;
        let mut reported = 0u64;
        progress(0, expected);
        loop {
            let chunk = tokio::select! {
                biased;
                _ = wait_for_cancellation(&mut cancellation) => return Err("Offline map download cancelled"),
                result = response.chunk() => result.map_err(|_| "Offline map transfer failed")?,
            };
            let Some(chunk) = chunk else { break; };
            if chunk.len() as u64 > expected - received {
                return Err("Offline map size mismatch");
            }
            self.check_cancelled()?;
            output.write_all(&chunk).await.map_err(|_| "Offline map storage failed")?;
            digest.update(&chunk);
            received += chunk.len() as u64;
            if received - reported >= 256 * 1024 || received == expected {
                reported = received;
                progress(received, expected);
            }
        }
        self.check_cancelled()?;
        if received != expected || format!("{:x}", digest.finalize()) != package.sha256() {
            return Err("Offline map integrity verification failed");
        }
        output.flush().await.map_err(|_| "Offline map storage failed")?;
        output.sync_all().await.map_err(|_| "Offline map storage failed")?;
        if output.metadata().await.map_err(|_| "Offline map storage failed")?.len() != expected {
            return Err("Offline map staging size mismatch");
        }
        self.check_cancelled()
    }
}
