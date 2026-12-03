package com.skaters.nativebridge

import android.net.Uri
import org.json.JSONObject

internal object ExternalLinks {
    private fun coordinate(value: JSONObject, name: String, maximum: Double): Double {
        val number = (value.get(name) as? Number)?.toDouble() ?: error("Invalid coordinate")
        require(number.isFinite() && number in -maximum..maximum) { "Invalid coordinate" }
        return number
    }

    fun destination(value: JSONObject): Uri {
        val kind = value.get("kind") as? String ?: error("Invalid destination")
        val keys = value.keys().asSequence().toSet()
        return when (kind) {
            "openstreetmap_copyright" -> {
                require(keys == setOf("kind"))
                Uri.parse("https://www.openstreetmap.org/copyright")
            }
            "leaflet" -> {
                require(keys == setOf("kind"))
                Uri.parse("https://leafletjs.com/")
            }
            "park_map", "park_directions" -> {
                require(keys == setOf("kind", "latitude", "longitude"))
                val lat = coordinate(value, "latitude", 90.0)
                val lon = coordinate(value, "longitude", 180.0)
                if (kind == "park_map") {
                    Uri.parse("https://www.openstreetmap.org/").buildUpon()
                        .appendQueryParameter("mlat", lat.toString())
                        .appendQueryParameter("mlon", lon.toString())
                        .fragment("map=17/$lat/$lon").build()
                } else {
                    Uri.parse("https://www.google.com/maps/dir/").buildUpon()
                        .appendQueryParameter("api", "1")
                        .appendQueryParameter("destination", "$lat,$lon").build()
                }
            }
            else -> error("Unsupported external destination")
        }
    }
}
