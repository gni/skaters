package com.skaters.nativebridge

import android.util.JsonReader
import android.util.JsonToken
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.StringReader

internal class NativeConfig(origin: String, cookieName: String) {
    val backend: HttpUrl = origin.toHttpUrlOrNull() ?: error("Invalid backend origin")
    val names = CookieNames(cookieName)
    val canonicalOrigin: String

    init {
        require(backend.isHttps && backend.username.isEmpty() && backend.password.isEmpty() &&
            backend.encodedPath == "/" && backend.query == null && backend.fragment == null) {
            "Invalid backend origin"
        }
        canonicalOrigin = backend.toString().removeSuffix("/")
    }
}

internal fun validateJson(body: String) {
    JsonReader(StringReader(body)).use { reader ->
        reader.isLenient = false
        reader.skipValue()
        require(reader.peek() == JsonToken.END_DOCUMENT) { "Invalid JSON body" }
    }
}

// May contain passwords and private data. Never log or use a generated toString().
internal class NativeRequest(
    val method: String,
    val path: String,
    headers: Map<String, String>,
    val body: String?,
) {
    val policy = RequestPolicy.authorize(method, path)
    val binding: String? = headers["x-skater-session"]
    val revision: String? = headers["x-skater-share-revision"]

    init {
        require(headers.size <= 5 && headers.entries.sumOf { it.key.length.toLong() + it.value.length } <= 8192L) {
            "Invalid native request headers"
        }
        for ((name, value) in headers) {
            require(value.all { it.code in 32..126 }) { "Invalid native request header" }
            val valid = when (name) {
                "accept" -> value == "application/json"
                "content-type" -> value.substringBefore(';').trim().equals("application/json", ignoreCase = true)
                "x-skater-action" -> value == "1"
                "x-skater-session" -> validHex(value, 64)
                "x-skater-share-revision" -> validHex(value, 32)
                else -> false
            }
            require(valid) { "Unsupported native request header" }
        }
        if (body != null) {
            require(method != "GET" && method != "HEAD" && headers.containsKey("content-type") &&
                body.length <= 512 * 1024 && body.toByteArray(Charsets.UTF_8).size <= 512 * 1024) {
                "Invalid native request body"
            }
            validateJson(body)
        }
        require(RequestPolicy.requiresShareRevision(method, path) == (revision != null)) {
            "Invalid or missing share revision"
        }
    }
}

internal class NativeResponse(val status: Int, val headers: Map<String, String>, val body: String?)

internal fun unixNow(): Long = (System.currentTimeMillis() / 1000L).also {
    require(it >= 0L) { "Invalid system clock" }
}
