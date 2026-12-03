package com.skaters.nativebridge

import android.content.Context
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.NoSuchFileException
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.BasicFileAttributes
import java.security.MessageDigest

/** Access only under the process-owned offline map manager's lock. */
internal class OfflineMapStorage(context: Context, config: NativeConfig) {
    private val scope = MessageDigest.getInstance("SHA-256")
        .digest(config.canonicalOrigin.toByteArray(Charsets.UTF_8))
        .joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
    private val root = File(context.noBackupFilesDir, "offline-maps/$scope").absoluteFile.toPath()
    private val registry = root.resolve("installed.json")
    private val regionPattern = Regex("[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?")
    private val packagePattern = Regex("[1-9][0-9]{0,9}\\.mbtiles")
    private val stagingPattern = Regex("(?:download|registry)-[0-9]+\\.tmp")
    private var uncertain = false

    fun requireAvailable() {
        check(!uncertain) { "Offline map storage requires recovery" }
    }

    private fun attributes(path: Path): BasicFileAttributes? = try {
        Files.readAttributes(path, BasicFileAttributes::class.java, NOFOLLOW_LINKS)
    } catch (_: NoSuchFileException) { null }

    private fun syncDirectory(path: Path) {
        val descriptor = Os.open(path.toString(), OsConstants.O_RDONLY or OsConstants.O_DIRECTORY, 0)
        try { Os.fsync(descriptor) } finally { Os.close(descriptor) }
    }

    private fun ensureDirectory(path: Path) {
        val existing = attributes(path)
        if (existing == null) {
            Files.createDirectory(path)
            syncDirectory(path.parent)
        } else {
            check(existing.isDirectory) { "Invalid offline map directory" }
        }
        check(path.toFile().absoluteFile == path.toFile().canonicalFile)
    }

    fun prepare() {
        requireAvailable()
        ensureDirectory(root.parent)
        ensureDirectory(root)
    }

    private fun entries(directory: Path): List<Path> = Files.newDirectoryStream(directory).use { stream ->
        val result = ArrayList<Path>()
        for (path in stream) {
            check(result.size < 512) { "Offline map storage contains too many entries" }
            result.add(path)
        }
        result
    }

    private data class Inventory(val files: List<Path>, val directories: List<Path>, val bytes: Long)

    private fun inventory(): Inventory {
        val files = ArrayList<Path>()
        val directories = ArrayList<Path>()
        var total = 0L
        fun add(path: Path) {
            val info = checkNotNull(attributes(path))
            check(info.isRegularFile && files.size < 512) { "Invalid offline map storage entry" }
            total = Math.addExact(total, info.size())
            files.add(path)
        }
        for (entry in entries(root)) {
            val name = entry.fileName.toString()
            val info = checkNotNull(attributes(entry))
            when {
                info.isDirectory && regionPattern.matches(name) -> {
                    directories.add(entry)
                    for (child in entries(entry)) {
                        check(packagePattern.matches(child.fileName.toString())) { "Unexpected offline map file" }
                        add(child)
                    }
                }
                info.isRegularFile && (entry == registry || stagingPattern.matches(name)) -> add(entry)
                else -> error("Unexpected offline map storage entry")
            }
        }
        return Inventory(files, directories, total)
    }

    private fun readRegistry(): ByteArray? {
        val info = attributes(registry) ?: return null
        check(info.isRegularFile && info.size() in 1L..OfflineMapCatalog.MAX_BYTES.toLong())
        return Files.newInputStream(registry, NOFOLLOW_LINKS).use { input ->
            val buffer = ByteArray(OfflineMapCatalog.MAX_BYTES + 1)
            var size = 0
            while (size < buffer.size) {
                val count = input.read(buffer, size, buffer.size - size)
                if (count < 0) break
                check(count > 0)
                size += count
            }
            check(size in 1..OfflineMapCatalog.MAX_BYTES)
            buffer.copyOf(size)
        }
    }

    private fun packagePath(identity: OfflineMapPackageIdentity): Path =
        root.resolve(identity.id).resolve("${identity.version}.mbtiles")

    /** Missing metadata with existing package files is a recovery error, not an empty installation. */
    fun load(): List<OfflineMapPackage> {
        prepare()
        val bytes = readRegistry()
        if (bytes != null) return OfflineMapCatalog.parseInstalled(bytes).packages
        check(inventory().files.none { it.parent != root }) { "Offline map registry is missing" }
        replaceRegistry(emptyList())
        return emptyList()
    }

    /** Caller guarantees no open reader refers to an uncommitted version. */
    fun cleanAbandoned(installed: List<OfflineMapPackage>) {
        requireAvailable()
        val retained = installed.map { packagePath(it.identity) }.toSet()
        val inventory = inventory()
        // Preserve unreferenced versions when the committed inventory is incomplete.
        for (entry in installed) {
            val info = attributes(packagePath(entry.identity)) ?: return
            if (!info.isRegularFile || info.size() != entry.identity.sizeBytes) return
        }
        for (file in inventory.files) {
            if (file != registry && file !in retained) {
                Files.delete(file)
                syncDirectory(file.parent)
            }
        }
        for (directory in inventory.directories) {
            if (entries(directory).isEmpty()) {
                Files.delete(directory)
                syncDirectory(root)
            }
        }
    }

    fun reserve(sizeBytes: Long) {
        requireAvailable()
        check(sizeBytes in 4096L..(256L * 1024 * 1024))
        val required = Math.addExact(sizeBytes, OfflineMapCatalog.MAX_BYTES.toLong())
        check(inventory().bytes <= OfflineMapCatalog.MAX_STORAGE_BYTES - required) { "Offline map storage quota exceeded" }
        check(root.toFile().usableSpace >= required + 1024 * 1024) { "Insufficient offline map storage" }
    }

    fun createStaging(): Path {
        requireAvailable()
        return Files.createTempFile(root, "download-", ".tmp")
    }

    fun discardStaging(path: Path) {
        check(path.parent == root && stagingPattern.matches(path.fileName.toString()))
        if (Files.deleteIfExists(path)) syncDirectory(root)
    }

    /** Publish the immutable file. It is not installed until the registry commits. */
    fun publish(staged: Path, identity: OfflineMapPackageIdentity) {
        requireAvailable()
        check(staged.parent == root && stagingPattern.matches(staged.fileName.toString()))
        val destination = packagePath(identity)
        ensureDirectory(destination.parent)
        check(attributes(destination) == null) { "Offline map version already exists" }
        Files.move(staged, destination, StandardCopyOption.ATOMIC_MOVE)
        syncDirectory(destination.parent)
        syncDirectory(root)
    }

    /** Once replacement is attempted, an ambiguous failure must preserve both versions. */
    fun replaceRegistry(packages: List<OfflineMapPackage>) {
        requireAvailable()
        val bytes = OfflineMapCatalog.encodeInstalled(packages)
        val temporary = Files.createTempFile(root, "registry-", ".tmp")
        var replacing = false
        try {
            FileOutputStream(temporary.toFile()).use { output ->
                output.write(bytes)
                output.flush()
                output.fd.sync()
            }
            replacing = true
            Files.move(temporary, registry, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            syncDirectory(root)
            check(readRegistry()?.contentEquals(bytes) == true) { "Offline map registry verification failed" }
        } catch (error: Exception) {
            if (replacing) uncertain = true
            throw error
        } finally {
            // Do not clean up potentially useful recovery data after an ambiguous commit.
            if (!uncertain) Files.deleteIfExists(temporary)
        }
    }
}
