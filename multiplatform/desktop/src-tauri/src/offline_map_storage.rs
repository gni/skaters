use std::collections::HashSet;
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::offline_catalog::{OfflineMapCatalog, OfflineMapPackage, MAX_CATALOG_BYTES, MAX_PACKAGE_BYTES, MAX_STORAGE_BYTES};

const REGISTRY: &str = "installed.json";
const DOWNLOAD: &str = "download.tmp";
const REGISTRY_STAGE: &str = "registry.tmp";
const OWNER: &str = "owner.lock";
const MAX_ENTRIES: usize = 512;

/// All filesystem operations are serialized by the owning manager.
pub(crate) struct OfflineMapStorage {
    base: PathBuf,
    root: PathBuf,
    origin: String,
    _ownership: File,
    uncertain: bool,
}

struct Inventory {
    files: Vec<PathBuf>,
    directories: Vec<PathBuf>,
    bytes: u64,
}

fn attributes(path: &Path) -> Result<Option<Metadata>, &'static str> {
    match fs::symlink_metadata(path) {
        Ok(info) => {
            if info.file_type().is_symlink() { return Err("Invalid offline map storage path"); }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if info.file_attributes() & 0x400 != 0 {
                    return Err("Unsupported offline map reparse point");
                }
            }
            Ok(Some(info))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("Offline map storage unavailable"),
    }
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> Result<(), &'static str> {
    File::open(path).and_then(|file| file.sync_all()).map_err(|_| "Offline map directory synchronization failed")
}

// Windows publication uses a write-through rename, not a POSIX directory fsync.
#[cfg(windows)]
fn sync_directory(_path: &Path) -> Result<(), &'static str> { Ok(()) }

fn ensure_directory(path: &Path) -> Result<(), &'static str> {
    match attributes(path)? {
        Some(info) if info.is_dir() => {},
        Some(_) => return Err("Invalid offline map directory"),
        None => {
            let mut builder = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            builder.create(path).map_err(|_| "Offline map directory unavailable")?;
            sync_directory(path.parent().ok_or("Invalid offline map directory")?)?;
        }
    }
    if path.canonicalize().map_err(|_| "Offline map directory unavailable")? != path {
        return Err("Invalid offline map storage path");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(|_| "Offline map permissions unavailable")?;
    }
    Ok(())
}

fn valid_region(name: &str) -> bool {
    let bytes = name.as_bytes();
    let alphanumeric = |value: u8| value.is_ascii_lowercase() || value.is_ascii_digit();
    if !(1..=64).contains(&bytes.len()) || !alphanumeric(bytes[0]) || !alphanumeric(bytes[bytes.len()-1])
        || !bytes.iter().all(|&value| alphanumeric(value) || value == b'-') { return false; }
    // Avoid reserved Windows device names on every desktop platform.
    if matches!(name, "con" | "prn" | "aux" | "nul") { return false; }
    if bytes.len() == 4 && (name.starts_with("com") || name.starts_with("lpt"))
        && matches!(bytes[3], b'1'..=b'9') { return false; }
    true
}

fn valid_package_name(name: &str) -> bool {
    let Some(version) = name.strip_suffix(".mbtiles") else { return false; };
    version.parse::<i32>().is_ok_and(|number| number > 0 && number.to_string() == version)
}

fn entries(path: &Path) -> Result<Vec<PathBuf>, &'static str> {
    let mut result = Vec::new();
    for entry in fs::read_dir(path).map_err(|_| "Offline map directory unavailable")? {
        if result.len() >= MAX_ENTRIES { return Err("Too many offline map storage entries"); }
        result.push(entry.map_err(|_| "Offline map directory unavailable")?.path());
    }
    Ok(result)
}

fn create_exclusive(path: &Path) -> Result<File, &'static str> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path).map_err(|_| "Unable to create offline map staging file")
}

#[cfg(unix)]
fn rename_file(source: &Path, destination: &Path, replace: bool) -> Result<(), &'static str> {
    // Exclusive ownership prevents concurrent package writers.
    if !replace && attributes(destination)?.is_some() { return Err("Offline map version already exists"); }
    fs::rename(source, destination).map_err(|_| "Offline map publication failed")
}

#[cfg(windows)]
fn rename_file(source: &Path, destination: &Path, replace: bool) -> Result<(), &'static str> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH};
    let source: Vec<u16> = source.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let destination: Vec<u16> = destination.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let flags = MOVEFILE_WRITE_THROUGH | if replace { MOVEFILE_REPLACE_EXISTING } else { 0 };
    // SAFETY: both paths are owned, NUL-terminated UTF-16 buffers for the duration of the call.
    if unsafe { MoveFileExW(source.as_ptr(), destination.as_ptr(), flags) } == 0 {
        return Err("Offline map publication failed");
    }
    Ok(())
}

impl OfflineMapStorage {
    /// Call on a blocking worker, using the native application's local data directory.
    pub(crate) fn open(base: &Path, origin: &str) -> Result<Self, &'static str> {
        fs::create_dir_all(base).map_err(|_| "Offline map storage unavailable")?;
        let base = base.canonicalize().map_err(|_| "Offline map storage unavailable")?;
        let scope = format!("{:x}", Sha256::digest(origin.as_bytes()));
        let parent = base.join("offline-maps");
        ensure_directory(&parent)?;
        let root = parent.join(scope);
        ensure_directory(&root)?;
        let lock_path = root.join(OWNER);
        if let Some(info) = attributes(&lock_path)? {
            if !info.is_file() || info.len() != 0 { return Err("Invalid offline map ownership file"); }
        }
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let ownership = options.open(&lock_path).map_err(|_| "Offline map ownership unavailable")?;
        fs2::FileExt::try_lock_exclusive(&ownership).map_err(|_| "Offline map storage already owned")?;
        Ok(Self { base, root, origin: origin.to_owned(), _ownership: ownership, uncertain: false })
    }

    pub(crate) fn require_available(&self) -> Result<(), &'static str> {
        if self.uncertain { Err("Offline map storage requires recovery") } else { Ok(()) }
    }

    pub(crate) fn base(&self) -> &Path { &self.base }
    pub(crate) fn origin(&self) -> &str { &self.origin }

    fn package_path(&self, package: &OfflineMapPackage) -> Result<PathBuf, &'static str> {
        if !valid_region(package.id()) { return Err("Invalid desktop offline map identifier"); }
        Ok(self.root.join(package.id()).join(format!("{}.mbtiles", package.version())))
    }

    fn inventory(&self) -> Result<Inventory, &'static str> {
        let mut result = Inventory { files: Vec::new(), directories: Vec::new(), bytes: 0 };
        fn add(result: &mut Inventory, path: PathBuf) -> Result<(), &'static str> {
            let info = attributes(&path)?.ok_or("Offline map storage changed")?;
            if !info.is_file() || result.files.len() >= MAX_ENTRIES {
                return Err("Invalid offline map storage entry");
            }
            result.bytes = result.bytes.checked_add(info.len()).ok_or("Offline map storage quota exceeded")?;
            result.files.push(path);
            Ok(())
        }
        for entry in entries(&self.root)? {
            let name = entry.file_name().and_then(|name| name.to_str()).ok_or("Invalid offline map storage entry")?;
            let info = attributes(&entry)?.ok_or("Offline map storage changed")?;
            if name == OWNER && info.is_file() && info.len() == 0 { continue; }
            if info.is_dir() && valid_region(name) {
                for child in entries(&entry)? {
                    if !child.file_name().and_then(|name| name.to_str()).is_some_and(valid_package_name) {
                        return Err("Unexpected offline map file");
                    }
                    add(&mut result, child)?;
                }
                result.directories.push(entry);
            } else if info.is_file() && matches!(name, REGISTRY | DOWNLOAD | REGISTRY_STAGE) {
                add(&mut result, entry)?;
            } else {
                return Err("Unexpected offline map storage entry");
            }
        }
        Ok(result)
    }

    fn read_registry(&self) -> Result<Option<Vec<u8>>, &'static str> {
        let path = self.root.join(REGISTRY);
        let Some(info) = attributes(&path)? else { return Ok(None); };
        if !info.is_file() || !(1..=MAX_CATALOG_BYTES as u64).contains(&info.len()) {
            return Err("Invalid offline map registry");
        }
        let mut data = Vec::new();
        File::open(path).map_err(|_| "Offline map registry unavailable")?
            .take(MAX_CATALOG_BYTES as u64 + 1).read_to_end(&mut data)
            .map_err(|_| "Offline map registry unavailable")?;
        if data.len() as u64 != info.len() { return Err("Invalid offline map registry"); }
        Ok(Some(data))
    }

    pub(crate) fn load(&mut self) -> Result<Vec<OfflineMapPackage>, &'static str> {
        self.require_available()?;
        if let Some(bytes) = self.read_registry()? {
            let catalog = OfflineMapCatalog::parse_installed(&bytes)?;
            for package in catalog.packages() { self.package_path(package)?; }
            return Ok(catalog.packages().to_vec());
        }
        if self.inventory()?.files.iter().any(|file| file.parent() != Some(self.root.as_path())) {
            return Err("Offline map registry is missing");
        }
        // No committed packages exist. Clear only the known registry staging file.
        self.discard_file(&self.root.join(REGISTRY_STAGE))?;
        self.replace_registry(&[])?;
        Ok(Vec::new())
    }

    fn discard_file(&self, path: &Path) -> Result<(), &'static str> {
        if let Some(info) = attributes(path)? {
            if !info.is_file() { return Err("Invalid offline map storage entry"); }
            fs::remove_file(path).map_err(|_| "Offline map cleanup failed")?;
            sync_directory(path.parent().ok_or("Invalid offline map path")?)?;
        }
        Ok(())
    }

    /// Do not remove unreferenced files if the committed inventory is incomplete.
    pub(crate) fn clean_abandoned(&self, installed: &[OfflineMapPackage]) -> Result<(), &'static str> {
        self.require_available()?;
        let current = self.inventory()?;
        let mut retained = HashSet::new();
        for package in installed {
            let path = self.package_path(package)?;
            let Some(info) = attributes(&path)? else { return Ok(()); };
            if !info.is_file() || info.len() != package.size_bytes() {
                // Preserve potential recovery files, while allowing registry inspection.
                return Ok(());
            }
            retained.insert(path);
        }
        for file in current.files {
            if file != self.root.join(REGISTRY) && !retained.contains(&file) { self.discard_file(&file)?; }
        }
        for directory in current.directories {
            if entries(&directory)?.is_empty() {
                fs::remove_dir(&directory).map_err(|_| "Offline map cleanup failed")?;
                sync_directory(&self.root)?;
            }
        }
        Ok(())
    }

    pub(crate) fn reserve(&self, package: &OfflineMapPackage) -> Result<(), &'static str> {
        self.require_available()?;
        self.package_path(package)?;
        if !(4096..=MAX_PACKAGE_BYTES).contains(&package.size_bytes()) { return Err("Invalid offline map size"); }
        let required = package.size_bytes() + MAX_CATALOG_BYTES as u64;
        if self.inventory()?.bytes > MAX_STORAGE_BYTES - required {
            return Err("Offline map storage quota exceeded");
        }
        if fs2::available_space(&self.root).map_err(|_| "Offline map storage unavailable")? < required + 1024 * 1024 {
            return Err("Insufficient offline map storage");
        }
        Ok(())
    }

    pub(crate) fn create_staging(&self) -> Result<(PathBuf, File), &'static str> {
        self.require_available()?;
        let path = self.root.join(DOWNLOAD);
        let file = create_exclusive(&path)?;
        Ok((path, file))
    }

    pub(crate) fn discard_staging(&self) -> Result<(), &'static str> {
        self.require_available()?;
        self.discard_file(&self.root.join(DOWNLOAD))
    }

    pub(crate) fn publish(&self, staged: &Path, package: &OfflineMapPackage) -> Result<(), &'static str> {
        self.require_available()?;
        if staged != self.root.join(DOWNLOAD) { return Err("Invalid offline map staging path"); }
        let destination = self.package_path(package)?;
        let parent = destination.parent().ok_or("Invalid offline map path")?;
        ensure_directory(parent)?;
        if attributes(&destination)?.is_some() { return Err("Offline map version already exists"); }
        rename_file(staged, &destination, false)?;
        sync_directory(parent)?;
        sync_directory(&self.root)
    }

    /// Registry replacement is the installation commit point.
    pub(crate) fn replace_registry(&mut self, packages: &[OfflineMapPackage]) -> Result<(), &'static str> {
        self.require_available()?;
        let bytes = OfflineMapCatalog::encode_installed(packages)?;
        let temporary = self.root.join(REGISTRY_STAGE);
        let mut output = create_exclusive(&temporary)?;
        let written = output.write_all(&bytes).and_then(|_| output.sync_all());
        drop(output);
        if written.is_err() {
            let _ = self.discard_file(&temporary);
            return Err("Offline map registry write failed");
        }
        let result = (|| {
            rename_file(&temporary, &self.root.join(REGISTRY), true)?;
            sync_directory(&self.root)?;
            if self.read_registry()?.as_deref() != Some(bytes.as_slice()) {
                return Err("Offline map registry verification failed");
            }
            Ok(())
        })();
        if result.is_err() { self.uncertain = true; }
        result
    }
}
