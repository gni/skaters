package com.skaters.nativebridge

import java.util.Locale

private const val MAX_ACCESS_AGE = 3600L
private const val MAX_REFRESH_AGE = 7L * 24L * 3600L

internal class CookieNames(val access: String) {
    init {
        require(access.length in 8..128 && access.startsWith("__Host-") &&
            access.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '_' || it == '-' }) {
            "Invalid production cookie name"
        }
    }
    val refresh = "${access}_refresh"
}

private fun validAccess(value: String): Boolean = value.length <= 2048 &&
    value.split('.').let { parts -> parts.size == 3 && parts.all { part ->
        part.isNotEmpty() && part.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '-' || it == '_' }
    } }

internal fun validHex(value: String, length: Int): Boolean = value.length == length &&
    value.all { it in '0'..'9' || it in 'a'..'f' }

private fun validRefresh(value: String): Boolean = value.split('.').let { parts ->
    parts.size == 2 && parts.all { validHex(it, 64) }
}

// Credential-bearing objects deliberately do not use data classes.
internal class Credential(val value: String, val expiresAt: Long)

internal class SessionCookies(private val access: Credential?, private val refresh: Credential) {
    fun refreshRecord(now: Long): String? = if (refresh.expiresAt > now)
        "v1\n${refresh.expiresAt}\n${refresh.value}" else null

    fun accessIsCurrent(now: Long): Boolean =
        access?.let { it.expiresAt > now } == true && refresh.expiresAt > now

    fun sameSessionAs(other: SessionCookies): Boolean =
        refresh.value.substringBefore('.') == other.refresh.value.substringBefore('.')

    fun requestHeader(names: CookieNames, now: Long, includeRefresh: Boolean): String? {
        if (refresh.expiresAt <= now) return null
        val values = mutableListOf<String>()
        access?.takeIf { it.expiresAt > now }?.let { values.add("${names.access}=${it.value}") }
        if (includeRefresh) values.add("${names.refresh}=${refresh.value}")
        return values.takeIf { it.isNotEmpty() }?.joinToString("; ")
    }

    companion object {
        fun restore(record: String, now: Long): SessionCookies {
            require(record.length <= 512 && record.all { it.code <= 127 } && now >= 0) { "Invalid stored session" }
            val parts = record.split('\n')
            require(parts.size == 3 && parts[0] == "v1") { "Invalid stored session format" }
            val expiry = parts[1].toLongOrNull() ?: throw IllegalArgumentException("Invalid session expiry")
            require(expiry > now && expiry <= Math.addExact(now, MAX_REFRESH_AGE) && validRefresh(parts[2])) {
                "Invalid or expired stored session"
            }
            return SessionCookies(null, Credential(parts[2], expiry))
        }
    }
}

internal sealed interface CookieUpdate {
    object Unchanged : CookieUpdate
    object Clear : CookieUpdate
    class Replace(val cookies: SessionCookies) : CookieUpdate
}

private sealed interface ParsedCookie {
    object Delete : ParsedCookie
    class Value(val credential: Credential) : ParsedCookie
}

private fun parseCredential(parts: List<String>, value: String, refresh: Boolean, now: Long): ParsedCookie {
    val attributes = mutableMapOf<String, String?>()
    for (part in parts.drop(1)) {
        val field = part.trim()
        require(field.isNotEmpty()) { "Invalid session cookie attribute" }
        val name = field.substringBefore('=').trim().lowercase(Locale.ROOT)
        require(name.isNotEmpty() && !attributes.containsKey(name)) { "Duplicate session cookie attribute" }
        attributes[name] = if ('=' in field) field.substringAfter('=').trim() else null
    }
    require(attributes.containsKey("secure") && attributes["secure"] == null &&
        attributes.containsKey("httponly") && attributes["httponly"] == null &&
        !attributes.containsKey("domain") && attributes["path"] == "/") { "Unsafe session cookie attributes" }
    val age = attributes["max-age"]?.toLongOrNull() ?: throw IllegalArgumentException("Missing session cookie lifetime")
    if (age <= 0) return ParsedCookie.Delete
    val maximum = if (refresh) MAX_REFRESH_AGE else MAX_ACCESS_AGE
    require(age <= maximum && if (refresh) validRefresh(value) else validAccess(value)) { "Invalid session credential" }
    return ParsedCookie.Value(Credential(value, Math.addExact(now, age)))
}

/** Input must come directly from the approved HTTPS service, never from JS. */
internal fun readCookieUpdate(headers: List<String>, names: CookieNames, now: Long): CookieUpdate {
    require(headers.size <= 32 && now >= 0) { "Invalid cookie response" }
    var access: ParsedCookie? = null
    var refresh: ParsedCookie? = null
    for (raw in headers) {
        require(raw.length <= 8192 && raw.all { it.code in 32..126 }) { "Invalid session cookie encoding" }
        val parts = raw.split(';')
        val first = parts.first().trim()
        require('=' in first) { "Invalid session cookie" }
        val name = first.substringBefore('=').trim()
        if (name != names.access && name != names.refresh) continue
        val value = first.substringAfter('=').trim()
        if (name == names.access) {
            require(access == null) { "Duplicate access cookie" }
            access = parseCredential(parts, value, false, now)
        } else {
            require(refresh == null) { "Duplicate refresh cookie" }
            refresh = parseCredential(parts, value, true, now)
        }
    }
    return when {
        access == null && refresh == null -> CookieUpdate.Unchanged
        access === ParsedCookie.Delete && (refresh == null || refresh === ParsedCookie.Delete) -> CookieUpdate.Clear
        access == null && refresh === ParsedCookie.Delete -> CookieUpdate.Clear
        access is ParsedCookie.Value && refresh is ParsedCookie.Value ->
            CookieUpdate.Replace(SessionCookies(access.credential, refresh.credential))
        else -> throw IllegalArgumentException("Incomplete session credential update")
    }
}
