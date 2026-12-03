package com.skaters.nativebridge

import okhttp3.Headers

/** Owned exclusively by the serialized native session coordinator. */
internal class SessionState(private val names: CookieNames, restored: SessionCookies? = null) {
    private var cookies: SessionCookies? = restored
    private var binding: String? = null
    private var accountUuid: String? = null
    private var recordingStartLease: RecordingStartLease? = null

    fun clear() {
        recordingStartLease = null
        cookies = null
        binding = null
        accountUuid = null
    }

    fun refreshRecord(now: Long): String? = cookies?.refreshRecord(now)

    /** Only after exclusive WebView handoff. Preserve native credentials and account identity. */
    fun resetBindingForBootstrap() {
        recordingStartLease = null
        binding = null
    }

    /** Used only to detect identity loss or replacement, not to authorize new work. */
    fun retainedAccountUuid(): String? = accountUuid

    /** Read exclusively on the session worker; never return through IPC. */
    fun verifiedAccountUuid(now: Long): String? =
        accountUuid?.takeIf { binding != null && cookies?.accessIsCurrent(now) == true }

    /** Local private recording startup only; never authorize server operations. */
    fun recordingStartAccountUuid(expectedBinding: String, now: Long): String? {
        val identity = verifiedAccountUuid(now)
        if (binding != expectedBinding || recordingStartLease?.permits(expectedBinding, identity) != true) return null
        return identity
    }

    private fun renewRecordingStartLease(now: Long) {
        recordingStartLease = null
        val currentBinding = binding ?: return
        val identity = verifiedAccountUuid(now) ?: return
        recordingStartLease = RecordingStartLease(currentBinding, identity)
    }

    /** Internal location handshake only; call while owning the session worker. */
    fun locationAccessCookie(expectedBinding: String, now: Long): String {
        check(validHex(expectedBinding, 64) && binding == expectedBinding) { "Location session changed" }
        check(verifiedAccountUuid(now) != null) { "Verified location session required" }
        return cookies?.requestHeader(names, now, false) ?: error("Location access unavailable")
    }

    fun validateBinding(request: NativeRequest) {
        when (request.policy) {
            SessionPolicy.PUBLIC, SessionPolicy.ESTABLISH -> return
            SessionPolicy.BOUND -> check(binding != null) { "Session is not established" }
            else -> Unit
        }
        check(request.binding == binding) { "Session changed; restart before continuing" }
    }

    fun prepare(request: NativeRequest, now: Long): Headers {
        validateBinding(request)
        if (request.policy == SessionPolicy.ESTABLISH || request.policy == SessionPolicy.REFRESH ||
            RequestPolicy.invalidatesSession(request.path)) recordingStartLease = null
        val headers = Headers.Builder()
        if (request.policy == SessionPolicy.ESTABLISH) {
            clear()
            return headers.build()
        }
        if (request.policy == SessionPolicy.PUBLIC) return headers.build()
        binding?.let { headers.add("X-Skater-Session", it) }
        val includeRefresh = request.policy == SessionPolicy.REFRESH || request.policy == SessionPolicy.END
        cookies?.requestHeader(names, now, includeRefresh)?.let { headers.add("Cookie", it) }
        return headers.build()
    }

    fun finish(request: NativeRequest, status: Int, headers: Headers, now: Long): String? {
        try {
            return applyResponse(request, status, headers, now)
        } catch (error: Exception) {
            clear()
            throw error
        }
    }

    private fun applyResponse(request: NativeRequest, status: Int, headers: Headers, now: Long): String? {
        val policy = request.policy
        val success = status in 200..299
        val update = readCookieUpdate(headers.values("Set-Cookie"), names, now)
        val invalidates = RequestPolicy.invalidatesSession(request.path)
        val sessionProbe = request.path == "/api/users/session" && request.method == "GET"
        if ((policy != SessionPolicy.PUBLIC && (status == 401 || status == 403)) ||
            (sessionProbe && status != 204) ||
            (policy == SessionPolicy.BOOTSTRAP && status != 200)) recordingStartLease = null

        when {
            policy == SessionPolicy.ESTABLISH && success && update is CookieUpdate.Replace -> {
                cookies = update.cookies
                binding = null
                accountUuid = null
            }
            policy == SessionPolicy.REFRESH && success && update is CookieUpdate.Replace -> {
                val previous = cookies ?: error("No session to refresh")
                check(previous.sameSessionAs(update.cookies)) { "Refresh returned a different session" }
                cookies = update.cookies
            }
            success && invalidates && update === CookieUpdate.Clear -> clear()
            policy == SessionPolicy.REFRESH && status == 401 &&
                (update === CookieUpdate.Clear || update === CookieUpdate.Unchanged) -> clear()
            success && (policy == SessionPolicy.ESTABLISH || policy == SessionPolicy.REFRESH) ->
                error("Missing replacement credentials")
            success && invalidates -> error("Missing session invalidation")
            update === CookieUpdate.Unchanged -> Unit
            else -> error("Unexpected authentication cookie update")
        }

        if (policy == SessionPolicy.BOOTSTRAP && success) {
            check(cookies != null) { "Profile returned without native credentials" }
            val values = headers.values("X-Skater-Session")
            check(values.size == 1 && validHex(values.first(), 64)) { "Invalid session binding" }
            val nextBinding = values.first()
            check(binding == null || binding == nextBinding) { "Session binding changed unexpectedly" }
            val identities = headers.values("X-Skaters-Account-Identity")
            check(identities.size <= 1) { "Invalid account identity" }
            val nextIdentity = identities.singleOrNull()?.let(::canonicalRideUuid)
            check(accountUuid == null || accountUuid == nextIdentity) { "Account identity changed unexpectedly" }
            accountUuid = nextIdentity
            binding = nextBinding
            if (status == 200) renewRecordingStartLease(now)
            return nextBinding
        }
        if (sessionProbe && status == 204) {
            renewRecordingStartLease(now)
        }
        return null
    }

    fun transportFailed(request: NativeRequest) {
        if (request.policy == SessionPolicy.ESTABLISH || request.policy == SessionPolicy.REFRESH ||
            RequestPolicy.invalidatesSession(request.path)) clear()
    }
}
