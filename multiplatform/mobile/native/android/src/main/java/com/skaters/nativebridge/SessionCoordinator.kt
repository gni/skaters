package com.skaters.nativebridge

/** Requires exclusive process ownership and a bounded background worker. */
internal class SessionCoordinator private constructor(
    private val client: NativeHttpClient,
    private val store: CredentialStore,
    private val session: SessionState,
    private val credentialScope: String,
    private val stopRecording: () -> Unit,
    private val eraseAccountDrafts: (RideOwner) -> Unit,
) {
    private var blocked = false
    private var closeLocationConnection: (() -> Unit)? = null

    /** The registered callback must synchronously cancel its specific socket without waiting for network I/O. */
    private fun closeLocationConnectionLocked() {
        val cancel = closeLocationConnection
        closeLocationConnection = null
        cancel?.invoke()
    }

    companion object {
        fun start(config: NativeConfig, store: CredentialStore, stopRecording: () -> Unit,
                  eraseAccountDrafts: (RideOwner) -> Unit): SessionCoordinator {
            val now = unixNow()
            val record = store.load()
            val restored = if (record == null) null else {
                try {
                    SessionCookies.restore(record, now)
                } catch (_: IllegalArgumentException) {
                    store.clear()
                    null
                }
            }
            return SessionCoordinator(
                NativeHttpClient(config), store, SessionState(config.names, restored),
                "${config.canonicalOrigin}|${config.names.access}", stopRecording, eraseAccountDrafts,
            )
        }
    }

    private fun clearPersistent() {
        try {
            store.clear()
        } catch (_: Exception) {
            session.clear()
            blocked = true
            throw IllegalStateException("Secure session storage requires recovery")
        }
    }

    private fun persistCurrent() {
        try {
            val record = session.refreshRecord(unixNow())
            if (record == null) store.clear() else store.replace(record)
        } catch (_: Exception) {
            session.clear()
            blocked = true
            try { store.clear() } catch (_: Exception) { /* Remain blocked. */ }
            throw IllegalStateException("Secure session storage requires recovery")
        }
    }

    /** Called only after the previous WebView session worker has terminated. */
    @Synchronized
    fun prepareForReattachment() {
        check(!blocked) { "Secure session storage requires recovery" }
        closeLocationConnectionLocked()
        session.resetBindingForBootstrap()
    }

    /** Open only a native-owned location socket after independent server verification.
     * Start and cancel must not wait for socket callbacks or re-enter this coordinator.
     */
    @Synchronized
    fun openLocationConnection(binding: String, cancel: () -> Unit, start: (String) -> Unit) {
        check(!blocked) { "Secure session storage requires recovery" }
        val probe = NativeRequest("GET", "/api/users/session", mapOf("x-skater-session" to binding), null)
        session.validateBinding(probe)
        check(process(probe).status == 204) { "Session verification required" }
        val cookie = session.locationAccessCookie(binding, unixNow())
        closeLocationConnectionLocked()
        closeLocationConnection = cancel
        try {
            start(cookie)
        } catch (error: Exception) {
            closeLocationConnectionLocked()
            throw error
        }
    }

    /** Internal recording authorization; the owner is never accepted from JavaScript. */
    @Synchronized
    fun <T> withRecordingOwner(binding: String, requireServerConfirmation: Boolean, operation: (RideOwner) -> T): T {
        check(!blocked) { "Secure session storage requires recovery" }
        val probe = NativeRequest("GET", "/api/users/session", mapOf("x-skater-session" to binding), null)
        session.validateBinding(probe)
        if (requireServerConfirmation) {
            check(process(probe).status == 204) { "Session verification required" }
        }
        val identity = session.verifiedAccountUuid(unixNow()) ?: error("Verified recording account unavailable")
        return operation(RideOwner(credentialScope, identity))
    }

    /** Inventory eligibility is advisory; startup independently revalidates authorization. */
    @Synchronized
    fun <T> withRecordingInventoryOwner(binding: String, operation: (RideOwner, Boolean) -> T): T {
        return withRecordingOwner(binding, false) { owner ->
            val eligible = session.recordingStartAccountUuid(binding, unixNow()) == owner.accountUuid
            operation(owner, eligible)
        }
    }

    /** Explicit local startup never falls back from a failed server verification. */
    @Synchronized
    fun <T> withRecordingStartOwner(binding: String, localOnly: Boolean, operation: (RideOwner) -> T): T {
        if (!localOnly) return withRecordingOwner(binding, true, operation)
        check(!blocked) { "Secure session storage requires recovery" }
        val probe = NativeRequest("GET", "/api/users/session", mapOf("x-skater-session" to binding), null)
        session.validateBinding(probe)
        val identity = session.recordingStartAccountUuid(binding, unixNow())
            ?: error("Recent recording authorization required")
        return operation(RideOwner(credentialScope, identity))
    }

    /** Stop-only authorization. Never use retained identity to read or upload drafts. */
    @Synchronized
    fun stopRecordingForBinding(binding: String, operation: (RideOwner) -> Unit) {
        check(!blocked) { "Secure session storage requires recovery" }
        val probe = NativeRequest("GET", "/api/users/session", mapOf("x-skater-session" to binding), null)
        session.validateBinding(probe)
        val identity = session.retainedAccountUuid() ?: error("Recording account unavailable")
        operation(RideOwner(credentialScope, identity))
    }

    /** Complete credential processing even if the original JS caller disappears. */
    @Synchronized
    fun process(request: NativeRequest): NativeResponse {
        check(!blocked) { "Secure session storage requires recovery" }
        session.validateBinding(request)
        val previousIdentity = session.retainedAccountUuid()
        val endsRecording = request.policy == SessionPolicy.ESTABLISH || RequestPolicy.invalidatesSession(request.path)
        val changesCredentials = endsRecording || request.policy == SessionPolicy.REFRESH
        val hadCredentials = session.refreshRecord(unixNow()) != null

        if (changesCredentials) closeLocationConnectionLocked()
        if (endsRecording) stopRecording()
        try {
            if (changesCredentials) clearPersistent()
            try {
                val response = client.send(session, request)
                if (changesCredentials && (response.status >= 500 ||
                    (request.policy == SessionPolicy.REFRESH && response.status !in 200..299))) {
                    session.clear()
                }
                if (request.method == "POST" && request.path == "/api/users/me/delete" && response.status == 200) {
                    try {
                        eraseAccountDrafts(RideOwner(credentialScope, checkNotNull(previousIdentity)))
                    } catch (_: Exception) {
                        // Server deletion succeeded. Report local cleanup failure without restoring credentials.
                        return NativeResponse(response.status, response.headers + ("x-skaters-local-cleanup-failed" to "1"), response.body)
                    }
                }
                return response
            } catch (error: Exception) {
                if (changesCredentials) session.clear()
                throw error
            } finally {
                if (!blocked) {
                    if (changesCredentials) {
                        persistCurrent()
                    } else if (hadCredentials) {
                        val now = try { unixNow() } catch (error: Exception) {
                            session.clear()
                            clearPersistent()
                            throw error
                        }
                        if (session.refreshRecord(now) == null) clearPersistent()
                    }
                }
            }
        } finally {
            if (blocked || (previousIdentity != null && previousIdentity != session.retainedAccountUuid())) {
                stopRecording()
                closeLocationConnectionLocked()
            }
        }
    }
}
