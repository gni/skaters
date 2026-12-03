package com.skaters.nativebridge

import android.util.Base64
import okhttp3.HttpUrl
import java.net.URLDecoder

internal class GeocoderResponse(val status: Int, val body: String)

internal class NativeMapClient(private val config: NativeConfig) {
    private val client = restrictedHttpClient(15)

    private fun get(destination: HttpUrl, mediaType: String, limit: Int): Pair<Int, ByteArray> {
        require(destination.isHttps && destination.host == config.backend.host &&
            destination.port == config.backend.port && destination.username.isEmpty() &&
            destination.password.isEmpty() && destination.fragment == null) {
            "Invalid map destination"
        }
        val request = guardedRequest().url(destination)
            .header("Accept", mediaType)
            .header("Cache-Control", "no-store")
            .get().build()
        return client.newCall(request).execute().use { response ->
            val status = response.code
            require(status in 200..599 && status !in 300..399) { "Unexpected map response" }
            if (!response.isSuccessful) return@use status to ByteArray(0)
            val types = response.headers.values("Content-Type")
            require(types.size == 1 && types.first().substringBefore(';').trim()
                .equals(mediaType, ignoreCase = true)) { "Invalid map response format" }
            status to readBoundedBody(response.body, limit)
        }
    }

    fun tile(z: Int, x: Int, y: Int): String {
        MapTileFormat.validateCoordinates(z, x, y)
        val destination = config.backend.newBuilder().encodedPath("/maps/tiles/$z/$x/$y.png").build()
        val (status, bytes) = get(destination, "image/png", MapTileFormat.MAX_BYTES)
        require(status == 200) { "Map tile unavailable" }
        MapTileFormat.requireValidPng(bytes)
        return Base64.encodeToString(bytes, Base64.NO_WRAP)
    }

    /** Explicit package-management operation, independent of account credentials. */
    fun offlineCatalog(): OfflineMapCatalog {
        check(android.os.Looper.myLooper() != android.os.Looper.getMainLooper())
        val destination = config.backend.newBuilder().encodedPath("/maps/offline/catalog.json").build()
        val (status, bytes) = get(destination, "application/json", OfflineMapCatalog.MAX_BYTES)
        require(status == 200) { "Offline map catalog unavailable" }
        return OfflineMapCatalog.parse(bytes)
    }

    fun geocode(operation: String, query: String): GeocoderResponse {
        val fields = parseQuery(query)
        val builder = config.backend.newBuilder()
        when (operation) {
            "search" -> {
                val address = fields["q"]?.trim() ?: error("Missing address")
                require(fields.keys == setOf("format", "q") && fields["format"] == "json" &&
                    address.isNotEmpty() && address.length <= 300 && address.none { it.isISOControl() }) {
                    "Invalid address search"
                }
                builder.encodedPath("/maps/geocoder/search")
                    .addQueryParameter("format", "json").addQueryParameter("q", address)
            }
            "reverse" -> {
                val latitude = fields["lat"]?.toDoubleOrNull() ?: error("Invalid latitude")
                val longitude = fields["lon"]?.toDoubleOrNull() ?: error("Invalid longitude")
                require(fields.keys == setOf("format", "lat", "lon") && fields["format"] == "jsonv2" &&
                    latitude.isFinite() && longitude.isFinite() && latitude in -90.0..90.0 && longitude in -180.0..180.0) {
                    "Invalid reverse geocoding coordinates"
                }
                builder.encodedPath("/maps/geocoder/reverse").addQueryParameter("format", "jsonv2")
                    .addQueryParameter("lat", latitude.toString()).addQueryParameter("lon", longitude.toString())
            }
            else -> error("Unsupported geocoding operation")
        }
        val (status, bytes) = get(builder.build(), "application/json", 1024 * 1024)
        val body = if (status in 200..299 && bytes.isNotEmpty()) decodeUtf8(bytes).also(::validateJson) else "{}"
        return GeocoderResponse(status, body)
    }

    private fun parseQuery(query: String): Map<String, String> {
        require(query.isNotEmpty() && query.length <= 4096 && query.all { it.code in 33..126 }) {
            "Invalid geocoder query"
        }
        val fields = mutableMapOf<String, String>()
        for (pair in query.split('&')) {
            require('=' in pair) { "Invalid geocoder parameter" }
            val name = URLDecoder.decode(pair.substringBefore('='), "UTF-8")
            val value = URLDecoder.decode(pair.substringAfter('='), "UTF-8")
            require(name.isNotEmpty() && !fields.containsKey(name)) { "Duplicate geocoder parameter" }
            fields[name] = value
        }
        return fields
    }
}
