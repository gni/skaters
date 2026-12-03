package com.skaters.nativebridge

import android.content.Context
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteDatabaseCorruptException
import java.io.File
import java.security.MessageDigest

/** Internal identity obtained from a trusted native catalog, never from JS metadata. */
internal data class OfflineMapPackageIdentity(
    val id: String,
    val version: Int,
    val sizeBytes: Long,
    val sha256: String,
    val minZoom: Int,
    val maxZoom: Int,
) {
    init {
        require(id.length in 1..64 && Regex("[a-z0-9](?:[a-z0-9-]*[a-z0-9])?").matches(id))
        require(!Regex("(?:con|prn|aux|nul|com[1-9]|lpt[1-9])").matches(id)) { "Invalid portable region identifier" }
        require(version > 0 && sizeBytes in 4096L..(256L * 1024 * 1024))
        require(sha256.length == 64 && sha256.all { it in '0'..'9' || it in 'a'..'f' })
        require(minZoom in 0..19 && maxZoom in minZoom..19)
    }
}

internal data class OfflinePark(
    val id: Int,
    val name: String,
    val latitude: Double,
    val longitude: Double,
    val countryCode: String?,
)

/** Read-only raster MBTiles subset. No arbitrary SQLite files or user-provided SQL. */
internal class OfflineMapPackageReader private constructor(
    private val database: SQLiteDatabase,
    private val identity: OfflineMapPackageIdentity,
) : AutoCloseable {
    companion object {
        private fun ByteArray.hex(): String = joinToString("") {
            (it.toInt() and 0xff).toString(16).padStart(2, '0')
        }

        private fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).hex()

        /** Scope downloaded maps to the configured native service origin. */
        internal fun installedFile(context: Context, config: NativeConfig, identity: OfflineMapPackageIdentity): File {
            val scope = sha256(config.canonicalOrigin.toByteArray(Charsets.UTF_8))
            val root = File(context.noBackupFilesDir, "offline-maps/$scope")
            val file = File(root, "${identity.id}/${identity.version}.mbtiles").absoluteFile
            require(file.canonicalFile == file) { "Invalid offline map storage path" }
            return file
        }

        /** Verify the entire file before passing it to SQLite. Never run on main. */
        private fun verifyFile(file: File, identity: OfflineMapPackageIdentity) {
            require(file.isFile && file.length() == identity.sizeBytes) { "Offline map size mismatch" }
            require(listOf("-journal", "-wal", "-shm").none { File(file.path + it).exists() }) {
                "Offline map has unexpected recovery files"
            }
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().buffered().use { input ->
                val header = ByteArray(100)
                var received = 0
                while (received < header.size) {
                    val count = input.read(header, received, header.size - received)
                    check(count > 0) { "Invalid offline map header" }
                    received += count
                }
                require(header.copyOfRange(0, 16).contentEquals("SQLite format 3\u0000".toByteArray(Charsets.US_ASCII)))
                // Published packages must be standalone rollback-journal databases, not live WAL databases.
                require(header[18].toInt() == 1 && header[19].toInt() == 1) { "Unsupported offline map journal format" }
                digest.update(header)
                val buffer = ByteArray(64 * 1024)
                var total = header.size.toLong()
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    check(count > 0)
                    total += count
                    check(total <= identity.sizeBytes) { "Offline map size mismatch" }
                    digest.update(buffer, 0, count)
                }
                check(total == identity.sizeBytes && file.length() == total) { "Offline map size mismatch" }
            }
            check(digest.digest().hex() == identity.sha256) { "Offline map integrity verification failed" }
        }

        fun open(context: Context, config: NativeConfig, identity: OfflineMapPackageIdentity): OfflineMapPackageReader =
            openVerifiedFile(installedFile(context, config, identity), identity)

        /** Only the native package manager may supply an exclusive staging file. */
        fun validateStaged(file: File, identity: OfflineMapPackageIdentity, bounds: List<Double>) {
            require(bounds.size == 4)
            openVerifiedFile(file, identity).use { reader ->
                reader.parks(bounds[0], bounds[1], bounds[2], bounds[3])
            }
        }

        private fun openVerifiedFile(file: File, identity: OfflineMapPackageIdentity): OfflineMapPackageReader {
            check(android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) { "Offline map worker required" }
            require(file.absoluteFile == file.canonicalFile) { "Invalid offline map storage path" }
            verifyFile(file, identity)
            val corruptionHandler = DatabaseErrorHandler { throw SQLiteDatabaseCorruptException("Offline map package is invalid") }
            val database = SQLiteDatabase.openDatabase(
                file.absolutePath, null,
                SQLiteDatabase.OPEN_READONLY or SQLiteDatabase.NO_LOCALIZED_COLLATORS,
                corruptionHandler,
            )
            try {
                check(database.isReadOnly) { "Offline map must be read-only" }
                // Only plain physical tables are supported in the initial package profile.
                database.rawQuery("SELECT 1 FROM sqlite_master WHERE type IN ('view', 'trigger') OR (type = 'table' AND upper(ltrim(sql)) LIKE 'CREATE VIRTUAL TABLE%') LIMIT 1", null).use {
                    check(!it.moveToFirst()) { "Unsupported offline map schema" }
                }
                for (name in listOf("metadata", "tiles")) {
                    database.rawQuery("SELECT type, substr(sql,1,32) FROM sqlite_master WHERE name = ? LIMIT 2", arrayOf(name)).use { cursor ->
                        check(cursor.moveToFirst() && cursor.getString(0) == "table") { "Missing offline map table" }
                        check(cursor.getString(1)?.trimStart()?.startsWith("CREATE TABLE", ignoreCase = true) == true)
                        check(!cursor.moveToNext()) { "Invalid offline map table" }
                    }
                }
                database.rawQuery("SELECT CASE WHEN typeof(value) = 'text' AND value = 'png' COLLATE BINARY THEN 'png' ELSE NULL END FROM metadata WHERE name = 'format' COLLATE BINARY LIMIT 2", null).use { cursor ->
                    check(cursor.moveToFirst() && cursor.getString(0) == "png" && !cursor.moveToNext()) {
                        "Unsupported offline map format"
                    }
                }
                val indexQuery = """
                    SELECT EXISTS(
                        SELECT 1 FROM pragma_index_list('tiles') AS i
                        WHERE i.[unique] = 1 AND i.partial = 0
                          AND (SELECT count(*) FROM pragma_index_info(i.name)) = 3
                          AND EXISTS(SELECT 1 FROM pragma_index_info(i.name) WHERE seqno = 0 AND name = 'zoom_level')
                          AND EXISTS(SELECT 1 FROM pragma_index_info(i.name) WHERE seqno = 1 AND name = 'tile_column')
                          AND EXISTS(SELECT 1 FROM pragma_index_info(i.name) WHERE seqno = 2 AND name = 'tile_row')
                    )
                """.trimIndent()
                database.rawQuery(indexQuery, null).use { cursor ->
                    check(cursor.moveToFirst() && cursor.getInt(0) == 1) { "Missing offline map tile index" }
                }
                return OfflineMapPackageReader(database, identity)
            } catch (error: Exception) {
                database.close()
                throw error
            }
        }
    }

    /** Null means the optional park table is absent. Invalid datasets are errors. */
    @Synchronized
    fun parks(west: Double, south: Double, east: Double, north: Double): List<OfflinePark>? {
        check(android.os.Looper.myLooper() != android.os.Looper.getMainLooper())
        check(database.isOpen)
        val present = database.rawQuery("SELECT name, type, substr(sql,1,32) FROM sqlite_master WHERE name = 'skaters_parks_v1' COLLATE NOCASE LIMIT 2", null).use { cursor ->
            if (!cursor.moveToFirst()) return@use false
            check(cursor.getString(0) == "skaters_parks_v1" && cursor.getString(1) == "table" &&
                cursor.getString(2)?.trimStart()?.startsWith("CREATE TABLE", ignoreCase = true) == true && !cursor.moveToNext())
            true
        }
        if (!present) return null
        val sql = "SELECT CASE WHEN typeof(id) = 'integer' THEN id END, CASE WHEN typeof(name) = 'text' AND length(CAST(name AS BLOB)) BETWEEN 1 AND 1024 THEN name END, CASE WHEN typeof(latitude) IN ('integer','real') THEN latitude END, CASE WHEN typeof(longitude) IN ('integer','real') THEN longitude END, CASE WHEN country_code IS NULL THEN NULL WHEN typeof(country_code) = 'text' AND length(CAST(country_code AS BLOB)) BETWEEN 2 AND 8 THEN country_code ELSE '' END, CASE WHEN typeof(status) = 'text' AND status = 'verified' COLLATE BINARY THEN 'verified' END FROM skaters_parks_v1 LIMIT 2001"
        val parks = mutableListOf<OfflinePark>()
        val ids = HashSet<Int>()
        database.rawQuery(sql, null).use { cursor ->
            while (cursor.moveToNext()) {
                check(parks.size < 2000 && (0..3).none { cursor.isNull(it) }) { "Invalid offline skatepark dataset" }
                val id = cursor.getLong(0)
                val name = checkNotNull(cursor.getString(1))
                val latitude = cursor.getDouble(2)
                val longitude = cursor.getDouble(3)
                val countryCode = if (cursor.isNull(4)) null else cursor.getString(4)
                check(id in 1L..Int.MAX_VALUE.toLong() && ids.add(id.toInt()) &&
                    name.length in 1..256 && name.trim() == name && name.none { it.code in 0..31 || it.code in 127..159 } &&
                    latitude.isFinite() && latitude in south..north && longitude.isFinite() && longitude in west..east &&
                    (countryCode == null || countryCode.length == 2 && countryCode.all { it in 'A'..'Z' }) &&
                    cursor.getString(5) == "verified") { "Invalid offline skatepark dataset" }
                parks.add(OfflinePark(id.toInt(), name, latitude, longitude, countryCode))
            }
        }
        return parks.sortedBy { it.id }
    }

    /** Null means the package has no matching tile. Invalid data is an error. */
    @Synchronized
    fun tile(z: Int, x: Int, y: Int): ByteArray? {
        check(android.os.Looper.myLooper() != android.os.Looper.getMainLooper())
        check(database.isOpen)
        val row = MapTileFormat.tmsRow(z, x, y)
        if (z !in identity.minZoom..identity.maxZoom) return null
        val sql = "SELECT CASE WHEN typeof(tile_data) = 'blob' AND length(tile_data) BETWEEN 33 AND ${MapTileFormat.MAX_BYTES} THEN tile_data ELSE NULL END FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ? LIMIT 2"
        return database.rawQuery(sql, arrayOf(z.toString(), x.toString(), row.toString())).use { cursor ->
            if (!cursor.moveToFirst()) return@use null
            check(!cursor.isNull(0)) { "Invalid offline map tile" }
            val bytes = cursor.getBlob(0)
            check(!cursor.moveToNext()) { "Duplicate offline map tile" }
            MapTileFormat.requireValidPng(bytes)
            bytes
        }
    }

    @Synchronized
    override fun close() {
        if (database.isOpen) database.close()
    }
}
