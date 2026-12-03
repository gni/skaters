use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use std::collections::HashSet;
use sha2::{Digest, Sha256};

use crate::map_tile_format::{tms_row, validate_png, MAX_TILE_BYTES};
use crate::offline_catalog::OfflineMapPackage;

/// A verified package is immutable throughout the lifetime of this reader.
/// The package manager must prevent concurrent removal or replacement.
pub(crate) struct OfflineMapReader {
    connection: Mutex<Connection>,
    package: OfflineMapPackage,
}

fn redirected_path(metadata: &fs::Metadata) -> bool {
    if metadata.file_type().is_symlink() { return true; }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 { return true; }
    }
    false
}

fn installed_file(root: &Path, canonical_origin: &str, package: &OfflineMapPackage) -> Result<PathBuf, &'static str> {
    // The root is supplied by the native application, never by IPC callers.
    let root = root.canonicalize().map_err(|_| "Offline map storage unavailable")?;
    let scope = format!("{:x}", Sha256::digest(canonical_origin.as_bytes()));
    let relative = PathBuf::from("offline-maps").join(scope).join(package.id())
        .join(format!("{}.mbtiles", package.version()));
    let mut path = root.clone();
    for component in relative.components() {
        path.push(component.as_os_str());
        let metadata = fs::symlink_metadata(&path).map_err(|_| "Offline map unavailable")?;
        if redirected_path(&metadata) {
            return Err("Invalid offline map path");
        }
    }
    let canonical = path.canonicalize().map_err(|_| "Offline map unavailable")?;
    if canonical != path || !canonical.starts_with(&root) {
        return Err("Invalid offline map path");
    }
    Ok(canonical)
}

fn require_standalone_file(path: &Path, package: &OfflineMapPackage) -> Result<(), &'static str> {
    let metadata = fs::symlink_metadata(path).map_err(|_| "Offline map unavailable")?;
    if redirected_path(&metadata) || !metadata.file_type().is_file() || metadata.len() != package.size_bytes() {
        return Err("Offline map size mismatch");
    }
    for suffix in ["-journal", "-wal", "-shm"] {
        let mut name = path.as_os_str().to_os_string();
        name.push(suffix);
        match fs::symlink_metadata(PathBuf::from(name)) {
            Ok(_) => return Err("Unexpected offline map recovery file"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(_) => return Err("Offline map storage unavailable"),
        }
    }
    Ok(())
}

fn verify_file(path: &Path, package: &OfflineMapPackage) -> Result<(), &'static str> {
    require_standalone_file(path, package)?;
    let file = File::open(path).map_err(|_| "Offline map unavailable")?;
    let mut input = BufReader::new(file);
    let mut header = [0u8; 100];
    input.read_exact(&mut header).map_err(|_| "Invalid offline map header")?;
    if &header[..16] != b"SQLite format 3\0" || header[18] != 1 || header[19] != 1 {
        return Err("Unsupported offline map database format");
    }
    let mut digest = Sha256::new();
    digest.update(header);
    let mut total = 100u64;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = input.read(&mut buffer).map_err(|_| "Offline map read failed")?;
        if count == 0 { break; }
        total += count as u64;
        if total > package.size_bytes() { return Err("Offline map size mismatch"); }
        digest.update(&buffer[..count]);
    }
    if total != package.size_bytes() || format!("{:x}", digest.finalize()) != package.sha256() {
        return Err("Offline map integrity verification failed");
    }
    require_standalone_file(path, package)
}

fn validate_schema(connection: &Connection) -> Result<(), &'static str> {
    let invalid = |_| "Invalid offline map schema";
    let unsupported: i64 = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type IN ('view', 'trigger') OR (type = 'table' AND upper(ltrim(sql)) LIKE 'CREATE VIRTUAL TABLE%'))",
        [], |row| row.get(0),
    ).map_err(invalid)?;
    if unsupported != 0 { return Err("Unsupported offline map schema"); }
    for name in ["metadata", "tiles"] {
        let count: i64 = connection.query_row(
            "SELECT count(*) FROM pragma_table_list WHERE schema = 'main' AND name = ?1 AND type = 'table'",
            [name], |row| row.get(0),
        ).map_err(invalid)?;
        if count != 1 { return Err("Missing offline map table"); }
    }
    let format_count: i64 = connection.query_row(
        "SELECT count(*) FROM metadata WHERE name = 'format' COLLATE BINARY", [], |row| row.get(0),
    ).map_err(invalid)?;
    let png_count: i64 = connection.query_row(
        "SELECT count(*) FROM metadata WHERE name = 'format' COLLATE BINARY AND typeof(value) = 'text' AND value = 'png' COLLATE BINARY",
        [], |row| row.get(0),
    ).map_err(invalid)?;
    if format_count != 1 || png_count != 1 { return Err("Unsupported offline map format"); }
    let index_exists: i64 = connection.query_row(
        r#"SELECT EXISTS(
            SELECT 1 FROM pragma_index_list('tiles') AS i
            WHERE i."unique" = 1 AND i.partial = 0
              AND (SELECT count(*) FROM pragma_index_info(i.name)) = 3
              AND EXISTS(SELECT 1 FROM pragma_index_info(i.name) WHERE seqno = 0 AND name = 'zoom_level')
              AND EXISTS(SELECT 1 FROM pragma_index_info(i.name) WHERE seqno = 1 AND name = 'tile_column')
              AND EXISTS(SELECT 1 FROM pragma_index_info(i.name) WHERE seqno = 2 AND name = 'tile_row')
        )"#, [], |row| row.get(0),
    ).map_err(invalid)?;
    if index_exists != 1 { return Err("Missing offline map tile index"); }
    Ok(())
}

#[derive(Serialize)]
pub(crate) struct OfflinePark {
    id: i32,
    name: String,
    latitude: f64,
    longitude: f64,
    country_code: Option<String>,
    status: &'static str,
}

impl OfflineMapReader {
    /// None means a legacy tile-only package. Invalid datasets are errors.
    pub(crate) fn parks(&self) -> Result<Option<Vec<OfflinePark>>, &'static str> {
        let connection = self.connection.lock().map_err(|_| "Offline map unavailable")?;
        let invalid = |_| "Invalid offline skatepark dataset";
        let exists: i64 = connection.query_row(
            "SELECT count(*) FROM sqlite_master WHERE name = 'skaters_parks_v1' COLLATE NOCASE", [], |row| row.get(0),
        ).map_err(invalid)?;
        if exists == 0 { return Ok(None); }
        let physical: i64 = connection.query_row(
            "SELECT count(*) FROM pragma_table_list WHERE schema = 'main' AND name = 'skaters_parks_v1' COLLATE BINARY AND type = 'table'", [], |row| row.get(0),
        ).map_err(invalid)?;
        if exists != 1 || physical != 1 { return Err("Invalid offline skatepark table"); }
        let mut statement = connection.prepare(
            "SELECT CASE WHEN typeof(id) = 'integer' THEN id END, CASE WHEN typeof(name) = 'text' AND length(CAST(name AS BLOB)) BETWEEN 1 AND 1024 THEN name END, CASE WHEN typeof(latitude) IN ('integer','real') THEN latitude END, CASE WHEN typeof(longitude) IN ('integer','real') THEN longitude END, CASE WHEN country_code IS NULL THEN NULL WHEN typeof(country_code) = 'text' AND length(CAST(country_code AS BLOB)) BETWEEN 2 AND 8 THEN country_code ELSE '' END, CASE WHEN typeof(status) = 'text' AND status = 'verified' COLLATE BINARY THEN 'verified' END FROM skaters_parks_v1 LIMIT 2001"
        ).map_err(invalid)?;
        let mut rows = statement.query([]).map_err(invalid)?;
        let mut parks = Vec::new();
        let mut ids = HashSet::new();
        let [west, south, east, north] = self.package.bounds();
        while let Some(row) = rows.next().map_err(invalid)? {
            if parks.len() >= 2000 { return Err("Too many offline skateparks"); }
            let id: i32 = row.get(0).map_err(invalid)?;
            let name: String = row.get(1).map_err(invalid)?;
            let latitude: f64 = row.get(2).map_err(invalid)?;
            let longitude: f64 = row.get(3).map_err(invalid)?;
            let country_code: Option<String> = row.get(4).map_err(invalid)?;
            let status: String = row.get(5).map_err(invalid)?;
            if id < 1 || !ids.insert(id) || name.is_empty() || name.trim() != name
                || name.encode_utf16().count() > 256 || name.chars().any(char::is_control)
                || !latitude.is_finite() || !(south..=north).contains(&latitude)
                || !longitude.is_finite() || !(west..=east).contains(&longitude)
                || country_code.as_ref().is_some_and(|code| code.len() != 2 || !code.bytes().all(|byte| byte.is_ascii_uppercase()))
                || status != "verified" {
                return Err("Invalid offline skatepark dataset");
            }
            parks.push(OfflinePark { id, name, latitude, longitude, country_code, status: "verified" });
        }
        parks.sort_unstable_by_key(|park| park.id);
        Ok(Some(parks))
    }

    /// Open on a native blocking worker, with exclusive package-manager coordination.
    pub(crate) fn open(root: &Path, canonical_origin: &str, package: OfflineMapPackage) -> Result<Self, &'static str> {
        package.validate()?;
        let path = installed_file(root, canonical_origin, &package)?;
        Self::open_verified_file(&path, package)
    }

    /// Only the native package manager may supply an exclusive staging file.
    pub(crate) fn validate_staged(path: &Path, package: &OfflineMapPackage) -> Result<(), &'static str> {
        let reader = Self::open_verified_file(path, package.clone())?;
        let _ = reader.parks()?;
        Ok(())
    }

    fn open_verified_file(path: &Path, package: OfflineMapPackage) -> Result<Self, &'static str> {
        package.validate()?;
        let canonical = path.canonicalize().map_err(|_| "Offline map unavailable")?;
        if canonical != path || !path.is_absolute() {
            return Err("Invalid offline map storage path");
        }
        verify_file(path, &package)?;
        let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
            .map_err(|_| "Unable to open offline map")?;
        connection.execute_batch("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON;")
            .map_err(|_| "Unable to restrict offline map connection")?;
        validate_schema(&connection)?;
        Ok(Self { connection: Mutex::new(connection), package })
    }

    /// None denotes absent coverage. Invalid data remains an explicit error.
    pub(crate) fn tile(&self, z: u32, x: u32, y: u32) -> Result<Option<Vec<u8>>, &'static str> {
        let row = tms_row(z, x, y)?;
        if !self.package.supports_zoom(z) { return Ok(None); }
        let connection = self.connection.lock().map_err(|_| "Offline map unavailable")?;
        let mut statement = connection.prepare(
            "SELECT CASE WHEN typeof(tile_data) = 'blob' AND length(tile_data) BETWEEN 33 AND ?4 THEN tile_data ELSE NULL END FROM tiles WHERE zoom_level = ?1 AND tile_column = ?2 AND tile_row = ?3 LIMIT 2"
        ).map_err(|_| "Invalid offline map schema")?;
        let mut rows = statement.query(params![z, x, row, MAX_TILE_BYTES as i64])
            .map_err(|_| "Offline tile unavailable")?;
        let Some(result) = rows.next().map_err(|_| "Offline tile unavailable")? else { return Ok(None); };
        let bytes: Vec<u8> = result.get(0).map_err(|_| "Invalid offline map tile")?;
        if rows.next().map_err(|_| "Offline tile unavailable")?.is_some() {
            return Err("Duplicate offline map tile");
        }
        validate_png(&bytes)?;
        Ok(Some(bytes))
    }
}
