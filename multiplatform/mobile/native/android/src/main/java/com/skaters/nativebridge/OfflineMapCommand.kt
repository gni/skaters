package com.skaters.nativebridge

import android.util.Base64
import com.getcapacitor.JSObject
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal sealed class OfflineMapRequest {
    object Catalog : OfflineMapRequest()
    object Installed : OfflineMapRequest()
    data class Install(val id: String, val version: Int, val sha256: String, val sizeBytes: Long, val allowMetered: Boolean) : OfflineMapRequest()
    object Progress : OfflineMapRequest()
    data class Cancel(val transferId: String) : OfflineMapRequest()
    data class Remove(val id: String, val version: Int) : OfflineMapRequest()
    data class Tile(val id: String, val version: Int, val sha256: String, val z: Int, val x: Int, val y: Int) : OfflineMapRequest()
    data class Parks(val id: String, val version: Int, val sha256: String) : OfflineMapRequest()
}

internal object OfflineMapCommand {
    private val regionPattern = Regex("[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?")

    private fun fields(source: JSONObject, vararg names: String) {
        require(source.keys().asSequence().toSet() == names.toSet()) { "Invalid offline map request fields" }
    }

    private fun text(source: JSONObject, name: String): String =
        source.get(name) as? String ?: error("Invalid offline map request text")

    private fun region(source: JSONObject): String = text(source, "id").also {
        require(it.length in 1..64 && regionPattern.matches(it) &&
            !Regex("(?:con|prn|aux|nul|com[1-9]|lpt[1-9])").matches(it)) { "Invalid offline map region" }
    }

    private fun integer(source: JSONObject, name: String, minimum: Int, maximum: Int): Int {
        val value = source.get(name) as? Number ?: error("Invalid offline map number")
        val number = value.toDouble()
        require(number.isFinite() && number >= minimum && number <= maximum && number == number.toInt().toDouble())
        return number.toInt()
    }

    private fun version(source: JSONObject): Int = integer(source, "version", 1, Int.MAX_VALUE)

    private fun checksum(source: JSONObject): String = text(source, "sha256").also {
        require(it.length == 64 && it.all { character -> character in '0'..'9' || character in 'a'..'f' })
    }

    fun parse(source: JSONObject): OfflineMapRequest = when (text(source, "operation")) {
        "catalog" -> {
            fields(source, "operation")
            OfflineMapRequest.Catalog
        }
        "installed" -> {
            fields(source, "operation")
            OfflineMapRequest.Installed
        }
        "install" -> {
            fields(source, "operation", "id", "version", "sha256", "sizeBytes", "allowMetered")
            val allowMetered = source.get("allowMetered") as? Boolean ?: error("Invalid network consent")
            OfflineMapRequest.Install(region(source), version(source), checksum(source), integer(source, "sizeBytes", 4096, 256 * 1024 * 1024).toLong(), allowMetered)
        }
        "progress" -> {
            fields(source, "operation")
            OfflineMapRequest.Progress
        }
        "cancel" -> {
            fields(source, "operation", "transferId")
            val id = text(source, "transferId")
            require(id.length == 36 && UUID.fromString(id).toString() == id)
            OfflineMapRequest.Cancel(id)
        }
        "remove" -> {
            fields(source, "operation", "id", "version", "confirmed")
            require(source.get("confirmed") == true) { "Offline map removal requires confirmation" }
            OfflineMapRequest.Remove(region(source), version(source))
        }
        "parks" -> {
            fields(source, "operation", "id", "version", "sha256")
            OfflineMapRequest.Parks(region(source), version(source), checksum(source))
        }
        "tile" -> {
            fields(source, "operation", "id", "version", "sha256", "z", "x", "y")
            val z = integer(source, "z", 0, 19)
            val x = integer(source, "x", 0, (1 shl z) - 1)
            val y = integer(source, "y", 0, (1 shl z) - 1)
            OfflineMapRequest.Tile(region(source), version(source), checksum(source), z, x, y)
        }
        else -> error("Unsupported offline map operation")
    }

    private fun packageJson(entry: OfflineMapPackage): JSONObject = JSONObject().apply {
        val identity = entry.identity
        put("id", identity.id)
        put("version", identity.version)
        put("name", entry.name)
        put("sizeBytes", identity.sizeBytes)
        put("sha256", identity.sha256)
        put("bounds", JSONArray().apply { entry.bounds.forEach { put(it) } })
        put("minZoom", identity.minZoom)
        put("maxZoom", identity.maxZoom)
    }

    private fun catalogJson(packages: List<OfflineMapPackage>): JSONObject = JSONObject().apply {
        put("schemaVersion", 1)
        put("packages", JSONArray().apply { packages.forEach { put(packageJson(it)) } })
    }

    /** The plugin must check the trusted capability and choose a bounded worker before calling. */
    fun execute(native: NativeServices, request: OfflineMapRequest): JSObject {
        native.requireOwnership()
        val manager = native.offlineMaps
        return JSObject().apply {
            when (request) {
                OfflineMapRequest.Catalog -> put("catalog", catalogJson(native.maps.offlineCatalog().packages))
                OfflineMapRequest.Installed -> put("catalog", catalogJson(manager.installedPackages()))
                is OfflineMapRequest.Install -> put("package", packageJson(manager.install(request.id, request.version, request.sha256, request.sizeBytes, request.allowMetered)))
                OfflineMapRequest.Progress -> {
                    val status = manager.progress()
                    put("progress", if (status == null) JSONObject.NULL else JSONObject().apply {
                        put("transferId", status.transferId)
                        put("regionId", status.regionId)
                        put("version", status.version)
                        put("receivedBytes", status.receivedBytes)
                        put("totalBytes", status.totalBytes)
                        put("publishing", status.publishing)
                    })
                }
                is OfflineMapRequest.Cancel -> put("cancelled", manager.cancel(request.transferId))
                is OfflineMapRequest.Remove -> {
                    manager.remove(request.id, request.version)
                    put("removed", true)
                }
                is OfflineMapRequest.Parks -> {
                    val parks = manager.parks(request.id, request.version, request.sha256)
                    put("parks", if (parks == null) JSONObject.NULL else JSONArray().apply {
                        parks.forEach { park ->
                            put(JSONObject().apply {
                                put("id", park.id)
                                put("name", park.name)
                                put("latitude", park.latitude)
                                put("longitude", park.longitude)
                                put("country_code", park.countryCode ?: JSONObject.NULL)
                                put("status", "verified")
                            })
                        }
                    })
                }
                is OfflineMapRequest.Tile -> {
                    val bytes = manager.tile(request.id, request.version, request.sha256, request.z, request.x, request.y)
                    put("encoded", if (bytes == null) JSONObject.NULL else Base64.encodeToString(bytes, Base64.NO_WRAP))
                }
            }
        }
    }
}
