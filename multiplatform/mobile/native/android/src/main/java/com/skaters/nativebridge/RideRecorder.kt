package com.skaters.nativebridge

import android.os.SystemClock
import kotlin.math.abs

internal enum class RecordingSampleResult {
    ACCEPTED, REJECTED, STOPPED,
}

/**
 * Native recording lifecycle. Call on the serialized recording worker.
 * Account ownership must be established by the native session coordinator.
 */
internal class RideRecorder(private val database: RideDatabase) {
    private class ActiveRecording(
        val owner: RideOwner,
        val rideId: String,
        val wallAnchor: Long,
        val monotonicAnchor: Long,
    )

    private var active: ActiveRecording? = null
    private var blocked = false

    @Synchronized
    fun isActive(rideId: String): Boolean = !blocked && active?.rideId == rideId

    @Synchronized
    fun start(owner: RideOwner): RideDraft {
        check(!blocked && active == null) { "Recording unavailable" }
        val wallAnchor = System.currentTimeMillis()
        val monotonicAnchor = SystemClock.elapsedRealtime()
        require(wallAnchor > 0) { "Invalid recording clock" }
        val draft = database.start(owner)
        active = ActiveRecording(owner, draft.rideId, wallAnchor, monotonicAnchor)
        return draft
    }

    private fun clockIsConsistent(recording: ActiveRecording): Boolean {
        val elapsed = SystemClock.elapsedRealtime() - recording.monotonicAnchor
        val wallElapsed = System.currentTimeMillis() - recording.wallAnchor
        return elapsed >= 0 && wallElapsed >= 0 && abs(wallElapsed.toDouble() - elapsed.toDouble()) <= 15000.0
    }

    @Synchronized
    fun acceptSample(rideId: String, point: RidePoint): RecordingSampleResult {
        val recording = active ?: return RecordingSampleResult.STOPPED
        if (recording.rideId != rideId) return RecordingSampleResult.REJECTED
        if (!clockIsConsistent(recording)) {
            finish(recording, RideStopReason.CLOCK_CHANGED)
            return RecordingSampleResult.STOPPED
        }
        try {
            return when (database.append(recording.owner, rideId, point)) {
                AppendRideResult.ACCEPTED -> RecordingSampleResult.ACCEPTED
                AppendRideResult.REJECTED_SAMPLE -> RecordingSampleResult.REJECTED
                AppendRideResult.POINT_LIMIT -> {
                    active = null
                    RecordingSampleResult.STOPPED
                }
            }
        } catch (_: Exception) {
            active = null
            blocked = true
            // Best-effort terminal persistence. Never discard an existing draft.
            try {
                database.stop(recording.owner, recording.rideId, RideStopReason.STORAGE_FAILURE)
            } catch (_: Exception) { /* Recovery is required on the next process start. */ }
            throw IllegalStateException("Recording storage requires recovery")
        }
    }

    private fun finish(recording: ActiveRecording, reason: RideStopReason): RideDraft {
        active = null
        try {
            return database.stop(recording.owner, recording.rideId, reason)
        } catch (_: Exception) {
            blocked = true
            throw IllegalStateException("Recording storage requires recovery")
        }
    }

    @Synchronized
    fun stop(owner: RideOwner, rideId: String, reason: RideStopReason): RideDraft {
        val recording = active
        if (recording == null) {
            val draft = database.load(owner, rideId) ?: error("Recording unavailable")
            check(draft.rideId == rideId && !draft.isRecording) { "Recording requires recovery" }
            return draft
        }
        check(recording.rideId == rideId && recording.owner.accountUuid == owner.accountUuid &&
            recording.owner.credentialScope == owner.credentialScope) { "Recording ownership changed" }
        return finish(recording, reason)
    }

    /** Called by trusted native session-transition code, not by JavaScript. */
    @Synchronized
    fun stopForSessionChange() {
        active?.let { finish(it, RideStopReason.SESSION_CHANGED) }
    }

    /** Called only by the OS location service for the matching recording. */
    @Synchronized
    fun interrupt(rideId: String, reason: RideStopReason) {
        val recording = active ?: return
        if (recording.rideId == rideId) finish(recording, reason)
    }
}
