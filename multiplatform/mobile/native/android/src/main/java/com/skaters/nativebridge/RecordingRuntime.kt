package com.skaters.nativebridge

import android.content.Context
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Native-only recording subsystem. No account IDs or GPS samples are accepted over IPC. */
internal class RecordingRuntime(
    private val context: Context,
    private val ownership: ProcessOwnership,
) {
    private var database: RideDatabase? = null
    private var recorder: RideRecorder? = null
    private var blocked = false
    @Volatile private var activeTicket: String? = null
    private var attachedService: String? = null
    private var activeOwner: RideOwner? = null
    private var startup: CountDownLatch? = null
    private var startedRideId: String? = null

    private fun clearActive() {
        activeTicket = null
        activeOwner = null
        startedRideId = null
        startup?.countDown()
        startup = null
    }

    private fun requireRecorder(): RideRecorder {
        check(ownership.isHeld() && !blocked) { "Recording storage unavailable" }
        recorder?.let { return it }
        val opened = RideDatabase.open(context, ownership)
        try {
            opened.recoverInterrupted()
            val controller = RideRecorder(opened)
            database = opened
            recorder = controller
            return controller
        } catch (_: Exception) {
            blocked = true
            opened.close()
            throw IllegalStateException("Recording storage requires recovery")
        }
    }

    fun activeRideId(): String? = activeTicket

    /** Account-bound runtime state only. Never opens the recording database. */
    @Synchronized
    fun isRecording(owner: RideOwner): Boolean {
        check(ownership.isHeld() && !blocked) { "Recording state unavailable" }
        if (activeTicket == null) return false
        val current = checkNotNull(activeOwner)
        check(current.accountUuid == owner.accountUuid && current.credentialScope == owner.credentialScope) {
            "Recording ownership changed"
        }
        return true
    }

    @Synchronized
    fun inventory(owner: RideOwner): RideDatabase.Inventory {
        requireRecorder()
        val result = checkNotNull(database).inventory(owner)
        return result.copy(canStart = result.canStart && activeTicket == null && attachedService == null)
    }

    @Synchronized
    fun load(owner: RideOwner, rideId: String? = null): RideDraft? {
        requireRecorder()
        return checkNotNull(database).load(owner, rideId)
    }

    @Synchronized
    fun loadIfChanged(owner: RideOwner, rideId: String, revision: Long): Pair<Boolean, RideDraft?> {
        requireRecorder()
        return checkNotNull(database).loadIfChanged(owner, rideId, revision)
    }

    @Synchronized
    fun freezeUpload(owner: RideOwner, rideId: String, revision: Long, title: String): FrozenRideUpload {
        requireRecorder()
        check(activeTicket != rideId && attachedService != rideId) { "Recording is still stopping" }
        return checkNotNull(database).freezeUpload(owner, rideId, revision, title)
    }

    @Synchronized
    fun acknowledgeUpload(owner: RideOwner, upload: FrozenRideUpload) {
        requireRecorder()
        check(activeTicket != upload.rideId && attachedService != upload.rideId)
        checkNotNull(database).acknowledgeUpload(owner, upload)
    }

    @Synchronized
    fun discard(owner: RideOwner, rideId: String, revision: Long) {
        requireRecorder()
        check(activeTicket != rideId && attachedService != rideId) { "Recording is still stopping" }
        checkNotNull(database).discard(owner, rideId, revision)
    }

    /** Reserve a recording only after native session and foreground permission checks. */
    @Synchronized
    fun prepare(owner: RideOwner): RideDraft {
        check(activeTicket == null && attachedService == null) { "Recording already active or stopping" }
        val draft = requireRecorder().start(owner)
        activeOwner = owner
        startup = CountDownLatch(1)
        startedRideId = null
        activeTicket = draft.rideId
        return draft
    }

    @Synchronized
    fun attachService(rideId: String): Boolean {
        if (!ownership.isHeld() || blocked || activeTicket != rideId || attachedService != null) return false
        attachedService = rideId
        return true
    }

    @Synchronized
    fun acknowledgeStarted(rideId: String): Boolean {
        if (blocked || activeTicket != rideId || attachedService != rideId) return false
        startedRideId = rideId
        startup?.countDown()
        return true
    }

    /** Wait only on a background worker; never hold the runtime monitor while waiting. */
    fun awaitStarted(rideId: String, timeoutMillis: Long): Boolean {
        val pending = synchronized(this) {
            if (activeTicket != rideId || blocked) return false
            if (startedRideId == rideId) return true
            startup ?: return false
        }
        if (!pending.await(timeoutMillis, TimeUnit.MILLISECONDS)) return false
        return synchronized(this) {
            !blocked && activeTicket == rideId && startedRideId == rideId
        }
    }

    @Synchronized
    fun stop(owner: RideOwner, rideId: String) {
        if (activeTicket == null) return
        val current = checkNotNull(activeOwner)
        check(activeTicket == rideId && current.accountUuid == owner.accountUuid &&
            current.credentialScope == owner.credentialScope) { "Recording ownership changed" }
        interrupt(rideId, RideStopReason.USER)
    }

    /** Stop only the active recording owned by this verified session. */
    @Synchronized
    fun stopActive(owner: RideOwner) {
        val rideId = activeTicket ?: return
        stop(owner, rideId)
    }

    @Synchronized
    fun detachService(rideId: String) {
        if (attachedService == rideId) attachedService = null
    }

    @Synchronized
    fun acceptSample(rideId: String, point: RidePoint): RecordingSampleResult {
        if (blocked || activeTicket != rideId || attachedService != rideId) return RecordingSampleResult.STOPPED
        try {
            val result = requireRecorder().acceptSample(rideId, point)
            if (result == RecordingSampleResult.STOPPED) clearActive()
            return result
        } catch (_: Exception) {
            clearActive()
            blocked = true
            throw IllegalStateException("Recording storage requires recovery")
        }
    }

    @Synchronized
    fun interrupt(rideId: String, reason: RideStopReason) {
        if (activeTicket != rideId) return
        clearActive()
        try {
            checkNotNull(recorder).interrupt(rideId, reason)
        } catch (_: Exception) {
            blocked = true
            throw IllegalStateException("Recording storage requires recovery")
        }
    }

    /** Account deletion has already succeeded; the session worker supplies the owner. */
    @Synchronized
    fun eraseAccountDrafts(owner: RideOwner) {
        check(activeTicket == null) { "Recording is still active" }
        requireRecorder()
        checkNotNull(database).eraseAccountDrafts(owner)
    }

    /** Stop GPS acceptance immediately, even when terminal persistence fails. */
    @Synchronized
    fun stopForSessionChange() {
        clearActive()
        try {
            recorder?.stopForSessionChange()
        } catch (_: Exception) {
            // Do not trap a user in an authenticated session because ride storage failed.
            // Existing database records are retained for explicit recovery.
            blocked = true
        }
    }
}
