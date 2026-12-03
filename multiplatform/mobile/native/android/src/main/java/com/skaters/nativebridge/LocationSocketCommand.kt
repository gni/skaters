package com.skaters.nativebridge

import com.getcapacitor.JSObject
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal sealed class LocationSocketRequest {
    abstract val id: String
    data class Open(override val id: String, val binding: String) : LocationSocketRequest()
    data class Poll(override val id: String) : LocationSocketRequest()
    data class Broadcasting(override val id: String, val enabled: Boolean) : LocationSocketRequest()
    data class Position(override val id: String, val latitude: Double, val longitude: Double) : LocationSocketRequest()
    data class Close(override val id: String) : LocationSocketRequest()
}

internal object LocationSocketCommand {
    private fun fields(source: JSONObject, vararg expected: String) {
        require(source.keys().asSequence().toSet() == expected.toSet())
    }

    private fun text(source: JSONObject, key: String): String =
        source.get(key) as? String ?: error("Invalid location request")

    private fun coordinate(source: JSONObject, key: String, maximum: Double): Double {
        val value = (source.get(key) as? Number)?.toDouble() ?: error("Invalid location coordinate")
        require(value.isFinite() && value in -maximum..maximum)
        return value
    }

    fun parse(source: JSONObject): LocationSocketRequest {
        val id = text(source, "id")
        require(id.length == 36 && UUID.fromString(id).toString() == id)
        return when (text(source, "operation")) {
            "open" -> {
                fields(source, "operation", "id", "binding")
                val binding = text(source, "binding")
                require(validHex(binding, 64))
                LocationSocketRequest.Open(id, binding)
            }
            "poll" -> {
                fields(source, "operation", "id")
                LocationSocketRequest.Poll(id)
            }
            "setBroadcasting" -> {
                fields(source, "operation", "id", "enabled")
                val enabled = source.get("enabled") as? Boolean ?: error("Invalid broadcast consent")
                LocationSocketRequest.Broadcasting(id, enabled)
            }
            "sendPosition" -> {
                fields(source, "operation", "id", "latitude", "longitude")
                LocationSocketRequest.Position(id, coordinate(source, "latitude", 90.0), coordinate(source, "longitude", 180.0))
            }
            "close" -> {
                fields(source, "operation", "id")
                LocationSocketRequest.Close(id)
            }
            else -> error("Unknown location operation")
        }
    }

    fun execute(request: LocationSocketRequest, manager: LocationSocketManager, sessions: SessionCoordinator): JSObject =
        when (request) {
            is LocationSocketRequest.Open -> {
                manager.open(request.id, request.binding, sessions)
                JSObject().apply { put("accepted", true) }
            }
            is LocationSocketRequest.Poll -> {
                val snapshot = manager.poll(request.id)
                JSObject().apply {
                    put("state", snapshot.state)
                    put("messages", JSONArray(snapshot.messages))
                }
            }
            is LocationSocketRequest.Broadcasting -> JSObject().apply {
                put("accepted", manager.setBroadcasting(request.id, request.enabled))
            }
            is LocationSocketRequest.Position -> JSObject().apply {
                put("accepted", manager.sendPosition(request.id, request.latitude, request.longitude))
            }
            is LocationSocketRequest.Close -> {
                manager.close(request.id)
                JSObject().apply { put("accepted", true) }
            }
        }
}
