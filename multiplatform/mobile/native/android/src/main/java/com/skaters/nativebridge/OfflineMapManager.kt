package com.skaters.nativebridge

import android.content.Context
import android.os.Looper
import java.io.FileOutputStream
import java.nio.file.Path
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.locks.ReentrantLock

internal data class OfflineMapProgress(
    val transferId: String,
    val regionId: String,
    val version: Int,
    val receivedBytes: Long,
    val totalBytes: Long,
    val publishing: Boolean,
)

/** Process-owned package manager. No generic filesystem operations are exposed. */
internal class OfflineMapManager(
    private val context: Context,
    private val config: NativeConfig,
    private val maps: NativeMapClient,
    private val ownership: ProcessOwnership,
) {
    private val storage = OfflineMapStorage(context, config)
    private val mutation = ReentrantLock()
    private val stateLock = Any()
    private var installed: List<OfflineMapPackage>? = null
    private val readers = LinkedHashMap<String, OfflineMapPackageReader>(4, 0.75f, true)
    private val active = AtomicReference<Transfer?>(null)

    private class Transfer(val entry: OfflineMapPackage, config: NativeConfig) {
        val id = UUID.randomUUID().toString()
        val download = OfflineMapDownload(config)
        @Volatile var receivedBytes = 0L
        private var publishing = false

        @Synchronized
        fun cancel(): Boolean {
            if (publishing) return false
            download.cancel()
            return true
        }

        @Synchronized
        fun beginPublication() {
            download.checkCancelled()
            publishing = true
        }

        @Synchronized
        fun snapshot(): OfflineMapProgress = OfflineMapProgress(
            id, entry.identity.id, entry.identity.version, receivedBytes,
            entry.identity.sizeBytes, publishing,
        )
    }

    private fun requireWorker() {
        check(Looper.myLooper() != Looper.getMainLooper()) { "Offline map worker required" }
        check(ownership.isHeld()) { "Offline map ownership unavailable" }
    }

    private fun loadLocked(): List<OfflineMapPackage> {
        storage.requireAvailable()
        installed?.let { return it }
        val packages = storage.load()
        // Registry inspection must not depend on successful abandoned-file cleanup.
        // Cleanup remains part of explicit package mutations.
        installed = packages.toList()
        return packages
    }

    private fun closeReaderLocked(id: String) {
        val reader = readers[id] ?: return
        reader.close()
        readers.remove(id)
    }

    fun installedPackages(): List<OfflineMapPackage> {
        requireWorker()
        return synchronized(stateLock) { loadLocked().toList() }
    }

    fun progress(): OfflineMapProgress? = active.get()?.snapshot()

    fun cancel(transferId: String): Boolean {
        check(ownership.isHeld())
        val transfer = active.get() ?: return false
        return transfer.id == transferId && transfer.cancel()
    }

    /** Expected metadata only constrains the independently validated native catalog. */
    fun install(id: String, version: Int, expectedSha256: String, expectedSizeBytes: Long, allowMetered: Boolean): OfflineMapPackage {
        requireWorker()
        check(mutation.tryLock()) { "Offline map operation already in progress" }
        var staged: Path? = null
        var transfer: Transfer? = null
        try {
            val entry = maps.offlineCatalog().find(id, version) ?: error("Offline map package unavailable")
            check(entry.identity.sha256 == expectedSha256 && entry.identity.sizeBytes == expectedSizeBytes) {
                "Offline map catalog changed; confirmation required"
            }
            val previous = synchronized(stateLock) {
                val packages = loadLocked()
                storage.cleanAbandoned(packages)
                packages.firstOrNull { it.identity.id == id }
            }
            if (previous != null) {
                check(version >= previous.identity.version) { "Offline map downgrade rejected" }
                if (version == previous.identity.version) {
                    check(entry.identity == previous.identity && entry.bounds == previous.bounds) { "Offline map version identity changed" }
                    synchronized(stateLock) {
                        OfflineMapPackageReader.open(context, config, previous.identity).use { }
                    }
                    return previous
                }
            }
            val networkPolicy = OfflineMapNetworkPolicy(context, allowMetered)
            networkPolicy.check()
            val download = Transfer(entry, config)
            transfer = download
            synchronized(stateLock) {
                val packages = loadLocked()
                check(previous != null || packages.size < 128) { "Too many installed offline regions" }
                storage.reserve(entry.identity.sizeBytes)
                staged = storage.createStaging()
                active.set(download)
            }
            val file = checkNotNull(staged)
            FileOutputStream(file.toFile()).use { output ->
                download.download.download(entry, output, networkPolicy) { received, _ -> download.receivedBytes = received }
            }
            download.download.checkCancelled()
            OfflineMapPackageReader.validateStaged(file.toFile(), entry.identity, entry.bounds.toList())
            download.receivedBytes = entry.identity.sizeBytes
            synchronized(stateLock) {
                requireWorker()
                val current = loadLocked()
                val replacement = (current.filterNot { it.identity.id == id } + entry).sortedBy { it.identity.id }
                // Validate registry limits before entering the non-cancellable commit phase.
                OfflineMapCatalog.encodeInstalled(replacement)
                download.beginPublication()
                closeReaderLocked(id)
                storage.publish(file, entry.identity)
                storage.replaceRegistry(replacement)
                installed = replacement
                // Cleanup is post-commit. A cleanup failure must not undo a successful installation.
                runCatching { storage.cleanAbandoned(replacement) }
            }
            return entry
        } finally {
            try {
                synchronized(stateLock) {
                    // Never remove recovery files after an ambiguous registry commit.
                    runCatching {
                        storage.requireAvailable()
                        staged?.let(storage::discardStaging)
                    }
                }
            } finally {
                if (transfer != null) active.compareAndSet(transfer, null)
                mutation.unlock()
            }
        }
    }

    /** Explicit removal of exactly the version confirmed by the user. */
    fun remove(id: String, version: Int) {
        requireWorker()
        check(mutation.tryLock()) { "Offline map operation already in progress" }
        try {
            synchronized(stateLock) {
                val current = loadLocked()
                val entry = current.firstOrNull { it.identity.id == id } ?: return@synchronized
                check(entry.identity.version == version) { "Offline map version changed" }
                val replacement = current.filterNot { it.identity.id == id }
                closeReaderLocked(id)
                storage.replaceRegistry(replacement)
                installed = replacement
                runCatching { storage.cleanAbandoned(replacement) }
            }
        } finally { mutation.unlock() }
    }

    /** Read public park data from the exact committed package. */
    fun parks(id: String, version: Int, expectedSha256: String): List<OfflinePark>? {
        requireWorker()
        return synchronized(stateLock) {
            val entry = loadLocked().firstOrNull { it.identity.id == id } ?: error("Offline map unavailable")
            check(entry.identity.version == version && entry.identity.sha256 == expectedSha256) { "Offline map selection changed" }
            val reader = readers[id] ?: run {
                if (readers.size >= 4) closeReaderLocked(readers.keys.first())
                OfflineMapPackageReader.open(context, config, entry.identity).also { readers[id] = it }
            }
            reader.parks(entry.bounds[0], entry.bounds[1], entry.bounds[2], entry.bounds[3])
        }
    }

    /** Read only a committed region. Never performs network fallback. */
    fun tile(id: String, version: Int, expectedSha256: String, z: Int, x: Int, y: Int): ByteArray? {
        requireWorker()
        MapTileFormat.validateCoordinates(z, x, y)
        return synchronized(stateLock) {
            val entry = loadLocked().firstOrNull { it.identity.id == id } ?: return@synchronized null
            check(entry.identity.version == version && entry.identity.sha256 == expectedSha256) { "Offline map selection changed" }
            if (z !in entry.identity.minZoom..entry.identity.maxZoom) return@synchronized null
            val reader = readers[id] ?: run {
                if (readers.size >= 4) closeReaderLocked(readers.keys.first())
                OfflineMapPackageReader.open(context, config, entry.identity).also { readers[id] = it }
            }
            reader.tile(z, x, y)
        }
    }
}
