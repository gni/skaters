use std::collections::HashSet;

use serde::{Deserialize, Serialize};

pub(crate) const MAX_CATALOG_BYTES: usize = 128 * 1024;
pub(crate) const MAX_PACKAGE_BYTES: u64 = 256 * 1024 * 1024;
pub(crate) const MAX_STORAGE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ENTRIES: usize = 128;
const MAX_LATITUDE: f64 = 85.0511287798066;

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OfflineMapPackage {
    id: String,
    version: u32,
    name: String,
    size_bytes: u64,
    sha256: String,
    bounds: [f64; 4],
    min_zoom: u32,
    max_zoom: u32,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OfflineMapCatalog {
    schema_version: u32,
    packages: Vec<OfflineMapPackage>,
}

pub(crate) fn valid_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if matches!(id, "con" | "prn" | "aux" | "nul") ||
        (bytes.len() == 4 && (id.starts_with("com") || id.starts_with("lpt")) && matches!(bytes[3], b'1'..=b'9')) {
        return false;
    }
    let alphanumeric = |byte: u8| byte.is_ascii_digit() || byte.is_ascii_lowercase();
    (1..=64).contains(&bytes.len())
        && alphanumeric(bytes[0])
        && alphanumeric(bytes[bytes.len() - 1])
        && bytes.iter().all(|&byte| alphanumeric(byte) || byte == b'-')
}

impl OfflineMapPackage {
    pub(crate) fn validate(&self) -> Result<(), &'static str> {
        let [west, south, east, north] = self.bounds;
        if !valid_id(&self.id)
            || !(1..=i32::MAX as u32).contains(&self.version)
            || self.name.is_empty() || self.name.trim() != self.name
            || self.name.encode_utf16().count() > 120 || self.name.chars().any(char::is_control)
            || !(4096..=MAX_PACKAGE_BYTES).contains(&self.size_bytes)
            || self.sha256.len() != 64
            || !self.sha256.bytes().all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
            || self.min_zoom > self.max_zoom || self.max_zoom > 19
            || !self.bounds.iter().all(|value| value.is_finite())
            || west < -180.0 || east > 180.0 || west >= east
            || south < -MAX_LATITUDE || north > MAX_LATITUDE || south >= north
        {
            return Err("Invalid offline map package");
        }
        Ok(())
    }

    pub(crate) fn id(&self) -> &str { &self.id }
    pub(crate) fn version(&self) -> u32 { self.version }
    pub(crate) fn size_bytes(&self) -> u64 { self.size_bytes }
    pub(crate) fn sha256(&self) -> &str { &self.sha256 }
    pub(crate) fn bounds(&self) -> [f64; 4] { self.bounds }
    pub(crate) fn same_identity(&self, other: &Self) -> bool {
        self.id == other.id && self.version == other.version && self.size_bytes == other.size_bytes
            && self.sha256 == other.sha256 && self.min_zoom == other.min_zoom
            && self.max_zoom == other.max_zoom && self.bounds == other.bounds
    }

    pub(crate) fn supports_zoom(&self, zoom: u32) -> bool {
        (self.min_zoom..=self.max_zoom).contains(&zoom)
    }

    /// Fixed destination path; metadata cannot supply a URL or filesystem path.
    pub(crate) fn download_path(&self) -> String {
        format!("/maps/offline/packages/{}/{}.mbtiles", self.id, self.version)
    }
}

impl OfflineMapCatalog {
    /// Read only from the private, atomically published installed-package registry.
    pub(crate) fn parse_installed(bytes: &[u8]) -> Result<Self, &'static str> {
        let catalog = Self::parse(bytes)?;
        if catalog.packages.iter().map(OfflineMapPackage::size_bytes).sum::<u64>() > MAX_STORAGE_BYTES {
            return Err("Offline map storage quota exceeded");
        }
        Ok(catalog)
    }

    pub(crate) fn encode_installed(packages: &[OfflineMapPackage]) -> Result<Vec<u8>, &'static str> {
        if packages.len() > MAX_ENTRIES {
            return Err("Invalid installed map registry");
        }
        let catalog = Self { schema_version: 1, packages: packages.to_vec() };
        let bytes = serde_json::to_vec(&catalog).map_err(|_| "Unable to encode installed map registry")?;
        Self::parse_installed(&bytes)?;
        Ok(bytes)
    }

    pub(crate) fn packages(&self) -> &[OfflineMapPackage] {
        &self.packages
    }

    /// Call only for a bounded response from the trusted HTTPS transport or private registry.
    pub(crate) fn parse(bytes: &[u8]) -> Result<Self, &'static str> {
        if bytes.is_empty() || bytes.len() > MAX_CATALOG_BYTES {
            return Err("Invalid offline map catalog size");
        }
        let catalog: Self = serde_json::from_slice(bytes).map_err(|_| "Invalid offline map catalog")?;
        if catalog.schema_version != 1 || catalog.packages.len() > MAX_ENTRIES {
            return Err("Unsupported offline map catalog");
        }
        let mut ids = HashSet::new();
        for package in &catalog.packages {
            package.validate()?;
            if !ids.insert(package.id()) {
                return Err("Duplicate offline map region");
            }
        }
        Ok(catalog)
    }

    pub(crate) fn package(&self, id: &str, version: u32) -> Option<&OfflineMapPackage> {
        self.packages.iter().find(|entry| entry.id == id && entry.version == version)
    }
}
