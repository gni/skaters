use std::collections::VecDeque;
use std::fs::File;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use tokio::sync::{Mutex as AsyncMutex, Semaphore};
use uuid::Uuid;

use crate::map_client::NativeMapClient;
use crate::map_tile_format::validate_coordinates;
use crate::offline_catalog::OfflineMapPackage;
use crate::offline_map_download::OfflineMapDownload;
use crate::offline_map_reader::{OfflineMapReader, OfflinePark};
use crate::offline_map_storage::OfflineMapStorage;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OfflineMapProgress {
    transfer_id: String,
    region_id: String,
    version: u32,
    received_bytes: u64,
    total_bytes: u64,
    publishing: bool,
}

struct Transfer {
    id: String,
    package: OfflineMapPackage,
    download: OfflineMapDownload,
    received: AtomicU64,
    publishing: Mutex<bool>,
}

impl Transfer {
    fn new(package: OfflineMapPackage, origin: &str) -> Result<Self, &'static str> {
        Ok(Self {
            id: Uuid::new_v4().to_string(), package,
            download: OfflineMapDownload::new(origin)?,
            received: AtomicU64::new(0), publishing: Mutex::new(false),
        })
    }

    fn cancel(&self) -> Result<bool, &'static str> {
        let publishing = self.publishing.lock().map_err(|_| "Offline map transfer unavailable")?;
        if *publishing { return Ok(false); }
        self.download.cancel();
        Ok(true)
    }

    fn begin_publication(&self) -> Result<(), &'static str> {
        let mut publishing = self.publishing.lock().map_err(|_| "Offline map transfer unavailable")?;
        self.download.check_cancelled()?;
        *publishing = true;
        Ok(())
    }

    fn snapshot(&self) -> Result<OfflineMapProgress, &'static str> {
        let publishing = self.publishing.lock().map_err(|_| "Offline map transfer unavailable")?;
        Ok(OfflineMapProgress {
            transfer_id: self.id.clone(), region_id: self.package.id().to_owned(),
            version: self.package.version(), received_bytes: self.received.load(Ordering::Acquire),
            total_bytes: self.package.size_bytes(), publishing: *publishing,
        })
    }
}

struct StorageState {
    storage: OfflineMapStorage,
    installed: Vec<OfflineMapPackage>,
    readers: VecDeque<(String, OfflineMapReader)>,
}

impl StorageState {
    fn close_reader(&mut self, id: &str) {
        self.readers.retain(|(region, _)| region != id);
    }

    fn parks(&mut self, id: &str, version: u32, expected_sha256: &str) -> Result<Option<Vec<OfflinePark>>, &'static str> {
        let package = self.installed.iter().find(|entry| entry.id() == id).cloned().ok_or("Offline map unavailable")?;
        if package.version() != version || package.sha256() != expected_sha256 {
            return Err("Offline map selection changed");
        }
        let reader = if let Some(index) = self.readers.iter().position(|(region, _)| region == id) {
            self.readers.remove(index).ok_or("Offline map reader unavailable")?.1
        } else {
            if self.readers.len() >= 4 { self.readers.pop_front(); }
            OfflineMapReader::open(self.storage.base(), self.storage.origin(), package)?
        };
        let result = reader.parks()?;
        self.readers.push_back((id.to_owned(), reader));
        Ok(result)
    }

    fn tile(&mut self, id: &str, version: u32, expected_sha256: &str, z: u32, x: u32, y: u32) -> Result<Option<Vec<u8>>, &'static str> {
        let Some(package) = self.installed.iter().find(|entry| entry.id() == id).cloned() else { return Ok(None); };
        if package.version() != version || package.sha256() != expected_sha256 {
            return Err("Offline map selection changed");
        }
        if !package.supports_zoom(z) { return Ok(None); }
        let reader = if let Some(index) = self.readers.iter().position(|(region, _)| region == id) {
            self.readers.remove(index).ok_or("Offline map reader unavailable")?.1
        } else {
            if self.readers.len() >= 4 { self.readers.pop_front(); }
            OfflineMapReader::open(self.storage.base(), self.storage.origin(), package)?
        };
        let result = reader.tile(z, x, y)?;
        self.readers.push_back((id.to_owned(), reader));
        Ok(result)
    }
}

enum Preparation {
    Installed(OfflineMapPackage),
    Staged(PathBuf, File),
}

/// Process-owned manager. No network or filesystem I/O during construction.
pub(crate) struct OfflineMapManager {
    base: PathBuf,
    origin: String,
    maps: NativeMapClient,
    state: Mutex<Option<StorageState>>,
    mutation: AsyncMutex<()>,
    active: Mutex<Option<Arc<Transfer>>>,
    read_slots: Arc<Semaphore>,
    metadata_slots: Arc<Semaphore>,
}

impl OfflineMapManager {
    pub(crate) fn new(base: PathBuf, origin: &str) -> Result<Self, &'static str> {
        Ok(Self {
            base, origin: origin.to_owned(), maps: NativeMapClient::new(origin)?,
            state: Mutex::new(None), mutation: AsyncMutex::new(()),
            active: Mutex::new(None),
            read_slots: Arc::new(Semaphore::new(8)),
            metadata_slots: Arc::new(Semaphore::new(1)),
        })
    }

    /// Storage initialization and all reader ownership changes happen on blocking workers.
    async fn state_job<R, F>(self: &Arc<Self>, operation: F) -> Result<R, &'static str>
    where R: Send + 'static, F: FnOnce(&mut StorageState) -> Result<R, &'static str> + Send + 'static {
        let manager = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            let mut state = manager.state.lock().map_err(|_| "Offline map storage unavailable")?;
            if state.is_none() {
                let mut storage = OfflineMapStorage::open(&manager.base, &manager.origin)?;
                let installed = storage.load()?;
                // Registry inspection must not depend on abandoned-file cleanup.
                // Explicit package mutations perform recovery under exclusive ownership.
                *state = Some(StorageState { storage, installed, readers: VecDeque::new() });
            }
            let state = state.as_mut().ok_or("Offline map storage unavailable")?;
            state.storage.require_available()?;
            operation(state)
        }).await.map_err(|_| "Offline map worker failed")?
    }

    fn set_active(&self, transfer: Option<Arc<Transfer>>) -> Result<(), &'static str> {
        *self.active.lock().map_err(|_| "Offline map transfer unavailable")? = transfer;
        Ok(())
    }

    fn active_transfer(&self) -> Result<Option<Arc<Transfer>>, &'static str> {
        Ok(self.active.lock().map_err(|_| "Offline map transfer unavailable")?.clone())
    }

    pub(crate) fn progress(&self) -> Result<Option<OfflineMapProgress>, &'static str> {
        self.active_transfer()?.map(|transfer| transfer.snapshot()).transpose()
    }

    pub(crate) fn cancel(&self, transfer_id: &str) -> Result<bool, &'static str> {
        let Some(transfer) = self.active_transfer()? else { return Ok(false); };
        if transfer.id != transfer_id { return Ok(false); }
        transfer.cancel()
    }

    pub(crate) async fn installed_packages(self: &Arc<Self>) -> Result<Vec<OfflineMapPackage>, &'static str> {
        let slot = Arc::clone(&self.metadata_slots).try_acquire_owned().map_err(|_| "Offline map metadata reader busy")?;
        self.state_job(move |state| {
            let _slot = slot;
            Ok(state.installed.clone())
        }).await
    }

    /// A detached native task owns the transaction after dispatch, even if IPC is dropped.
    pub(crate) async fn install(self: &Arc<Self>, id: String, version: u32, expected_sha256: String, expected_size_bytes: u64) -> Result<OfflineMapPackage, &'static str> {
        let manager = Arc::clone(self);
        tokio::spawn(async move { manager.install_inner(id, version, expected_sha256, expected_size_bytes).await })
            .await.map_err(|_| "Offline map installation worker failed")?
    }

    async fn install_inner(self: Arc<Self>, id: String, version: u32, expected_sha256: String, expected_size_bytes: u64) -> Result<OfflineMapPackage, &'static str> {
        let _mutation = self.mutation.try_lock().map_err(|_| "Offline map operation already in progress")?;
        let catalog = self.maps.offline_catalog().await?;
        let entry = catalog.package(&id, version).cloned().ok_or("Offline map package unavailable")?;
        if entry.sha256() != expected_sha256.as_str() || entry.size_bytes() != expected_size_bytes {
            return Err("Offline map catalog changed; confirmation required");
        }
        let preparation = self.state_job({
            let entry = entry.clone();
            move |state| {
                state.storage.clean_abandoned(&state.installed)?;
                if let Some(previous) = state.installed.iter().find(|package| package.id() == entry.id()) {
                    if entry.version() < previous.version() { return Err("Offline map downgrade rejected"); }
                    if entry.version() == previous.version() {
                        if !entry.same_identity(previous) { return Err("Offline map version identity changed"); }
                        drop(OfflineMapReader::open(state.storage.base(), state.storage.origin(), previous.clone())?);
                        return Ok(Preparation::Installed(previous.clone()));
                    }
                } else if state.installed.len() >= 128 {
                    return Err("Too many installed offline regions");
                }
                let mut replacement: Vec<_> = state.installed.iter().filter(|package| package.id() != entry.id()).cloned().collect();
                replacement.push(entry.clone());
                OfflineMapCatalogCheck::validate(&replacement)?;
                state.storage.reserve(&entry)?;
                let (path, file) = state.storage.create_staging()?;
                Ok(Preparation::Staged(path, file))
            }
        }).await?;
        let (staged, file) = match preparation {
            Preparation::Installed(package) => return Ok(package),
            Preparation::Staged(path, file) => (path, file),
        };
        let result = async {
            let transfer = Arc::new(Transfer::new(entry.clone(), &self.origin)?);
            self.set_active(Some(Arc::clone(&transfer)))?;
            let mut output = tokio::fs::File::from_std(file);
            let downloaded = transfer.download.download(&entry, &mut output, |received, _| {
                transfer.received.store(received, Ordering::Release);
            }).await;
            // Wait for pending asynchronous file operations before releasing the handle.
            // This applies to failed and cancelled transfers as well as successful ones.
            drop(output.into_std().await);
            downloaded?;
            transfer.download.check_cancelled()?;
            let verified_path = staged.clone();
            let verified_package = entry.clone();
            tokio::task::spawn_blocking(move || OfflineMapReader::validate_staged(&verified_path, &verified_package))
                .await.map_err(|_| "Offline map verification worker failed")??;
            transfer.received.store(entry.size_bytes(), Ordering::Release);
            self.state_job({
                let entry = entry.clone();
                move |state| {
                    let mut replacement: Vec<_> = state.installed.iter().filter(|package| package.id() != entry.id()).cloned().collect();
                    replacement.push(entry.clone());
                    replacement.sort_by(|first, second| first.id().cmp(second.id()));
                    OfflineMapCatalogCheck::validate(&replacement)?;
                    transfer.begin_publication()?;
                    state.close_reader(entry.id());
                    state.storage.publish(&staged, &entry)?;
                    state.storage.replace_registry(&replacement)?;
                    state.installed = replacement;
                    // A cleanup error must not undo the committed registry.
                    let _ = state.storage.clean_abandoned(&state.installed);
                    Ok(())
                }
            }).await?;
            Ok(entry.clone())
        }.await;
        // The storage layer rejects cleanup after an uncertain registry commit.
        let _ = self.state_job(|state| state.storage.discard_staging()).await;
        self.set_active(None)?;
        result
    }

    pub(crate) async fn remove(self: &Arc<Self>, id: String, version: u32) -> Result<(), &'static str> {
        let manager = Arc::clone(self);
        tokio::spawn(async move {
            let _mutation = manager.mutation.try_lock().map_err(|_| "Offline map operation already in progress")?;
            manager.state_job(move |state| {
                let Some(entry) = state.installed.iter().find(|entry| entry.id() == id) else { return Ok(()); };
                if entry.version() != version { return Err("Offline map version changed"); }
                // Registry removal must not depend on unrelated abandoned-file cleanup.
                let replacement: Vec<_> = state.installed.iter().filter(|entry| entry.id() != id).cloned().collect();
                state.close_reader(&id);
                state.storage.replace_registry(&replacement)?;
                state.installed = replacement;
                let _ = state.storage.clean_abandoned(&state.installed);
                Ok(())
            }).await
        }).await.map_err(|_| "Offline map removal worker failed")?
    }

    /// Local-only public park retrieval, fenced by the installed package identity.
    pub(crate) async fn parks(self: &Arc<Self>, id: String, version: u32, expected_sha256: String) -> Result<Option<Vec<OfflinePark>>, &'static str> {
        let slot = Arc::clone(&self.read_slots).try_acquire_owned().map_err(|_| "Offline map reader busy")?;
        self.state_job(move |state| {
            let _slot = slot;
            state.parks(&id, version, &expected_sha256)
        }).await
    }

    /// Local-only tile read. A missing tile must never trigger an implicit HTTP request here.
    pub(crate) async fn tile(self: &Arc<Self>, id: String, version: u32, expected_sha256: String, z: u32, x: u32, y: u32) -> Result<Option<Vec<u8>>, &'static str> {
        validate_coordinates(z, x, y)?;
        let slot = Arc::clone(&self.read_slots).try_acquire_owned().map_err(|_| "Offline map reader busy")?;
        self.state_job(move |state| {
            let _slot = slot;
            state.tile(&id, version, &expected_sha256, z, x, y)
        }).await
    }
}

struct OfflineMapCatalogCheck;
impl OfflineMapCatalogCheck {
    fn validate(packages: &[OfflineMapPackage]) -> Result<(), &'static str> {
        crate::offline_catalog::OfflineMapCatalog::encode_installed(packages).map(|_| ())
    }
}
