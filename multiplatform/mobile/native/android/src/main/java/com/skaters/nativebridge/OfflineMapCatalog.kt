package com.skaters.nativebridge

import org.json.JSONArray
import org.json.JSONObject

internal class OfflineMapPackage(
    val identity: OfflineMapPackageIdentity,
    val name: String,
    val bounds: List<Double>,
) {
    val downloadPath: String
        get() = "/maps/offline/packages/${identity.id}/${identity.version}.mbtiles"
}

internal class OfflineMapCatalog private constructor(val packages: List<OfflineMapPackage>) {
    companion object {
        const val MAX_BYTES = 128 * 1024
        const val MAX_STORAGE_BYTES = 512L * 1024 * 1024
        private const val MAX_ENTRIES = 128
        private const val MAX_LATITUDE = 85.0511287798066
        private val packageKeys = setOf("id", "version", "name", "sizeBytes", "sha256", "bounds", "minZoom", "maxZoom")

        private fun integer(value: Any, minimum: Long, maximum: Long): Long {
            require(value is Number) { "Invalid offline map number" }
            val numeric = value.toDouble()
            require(numeric.isFinite() && numeric >= minimum.toDouble() && numeric <= maximum.toDouble() &&
                numeric == numeric.toLong().toDouble()) { "Invalid offline map number" }
            return numeric.toLong()
        }

        private fun coordinate(value: Any, maximum: Double): Double {
            require(value is Number) { "Invalid offline map bounds" }
            return value.toDouble().also {
                require(it.isFinite() && it in -maximum..maximum) { "Invalid offline map bounds" }
            }
        }

        private fun text(source: JSONObject, field: String): String =
            source.get(field) as? String ?: error("Invalid offline map text")

        private fun parsePackage(source: JSONObject): OfflineMapPackage {
            require(source.keys().asSequence().toSet() == packageKeys) { "Invalid offline map fields" }
            val name = text(source, "name")
            require(name.length in 1..120 && name.trim() == name && name.none { it.isISOControl() } &&
                decodeUtf8(name.toByteArray(Charsets.UTF_8)) == name) { "Invalid offline map name" }
            val identity = OfflineMapPackageIdentity(
                id = text(source, "id"),
                version = integer(source.get("version"), 1, Int.MAX_VALUE.toLong()).toInt(),
                sizeBytes = integer(source.get("sizeBytes"), 4096, 256L * 1024 * 1024),
                sha256 = text(source, "sha256"),
                minZoom = integer(source.get("minZoom"), 0, 19).toInt(),
                maxZoom = integer(source.get("maxZoom"), 0, 19).toInt(),
            )
            val values = source.get("bounds") as? JSONArray ?: error("Invalid offline map bounds")
            require(values.length() == 4)
            val bounds = List(4) { coordinate(values.get(it), if (it % 2 == 0) 180.0 else MAX_LATITUDE) }
            require(bounds[0] < bounds[2] && bounds[1] < bounds[3]) { "Invalid offline map bounds" }
            return OfflineMapPackage(identity, name, bounds)
        }

        /** Read only from the private, atomically published installed-package registry. */
        fun parseInstalled(bytes: ByteArray): OfflineMapCatalog = parse(bytes).also { catalog ->
            require(catalog.packages.sumOf { it.identity.sizeBytes } <= MAX_STORAGE_BYTES) {
                "Offline map storage quota exceeded"
            }
        }

        /** Serialize native-validated package identities, never frontend-supplied metadata. */
        fun encodeInstalled(packages: List<OfflineMapPackage>): ByteArray {
            require(packages.size <= MAX_ENTRIES)
            val entries = JSONArray()
            for (entry in packages) {
                val identity = entry.identity
                val bounds = JSONArray()
                entry.bounds.forEach { bounds.put(it) }
                entries.put(JSONObject().apply {
                    put("id", identity.id)
                    put("version", identity.version)
                    put("name", entry.name)
                    put("sizeBytes", identity.sizeBytes)
                    put("sha256", identity.sha256)
                    put("bounds", bounds)
                    put("minZoom", identity.minZoom)
                    put("maxZoom", identity.maxZoom)
                })
            }
            val bytes = JSONObject().put("schemaVersion", 1).put("packages", entries).toString().toByteArray(Charsets.UTF_8)
            parseInstalled(bytes)
            return bytes
        }

        /** Input must come from the trusted native catalog transport or private registry. */
        fun parse(bytes: ByteArray): OfflineMapCatalog {
            require(bytes.size in 1..MAX_BYTES) { "Invalid offline map catalog size" }
            val text = decodeUtf8(bytes)
            validateJson(text)
            val root = JSONObject(text)
            require(root.keys().asSequence().toSet() == setOf("schemaVersion", "packages"))
            integer(root.get("schemaVersion"), 1, 1)
            val entries = root.get("packages") as? JSONArray ?: error("Invalid offline map catalog")
            require(entries.length() <= MAX_ENTRIES) { "Offline map catalog is too large" }
            val ids = HashSet<String>()
            val packages = List(entries.length()) { index ->
                parsePackage(entries.get(index) as? JSONObject ?: error("Invalid offline map package")).also {
                    require(ids.add(it.identity.id)) { "Duplicate offline map region" }
                }
            }
            return OfflineMapCatalog(packages)
        }
    }

    fun find(id: String, version: Int): OfflineMapPackage? =
        packages.firstOrNull { it.identity.id == id && it.identity.version == version }
}
