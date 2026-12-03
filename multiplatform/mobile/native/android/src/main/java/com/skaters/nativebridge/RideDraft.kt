package com.skaters.nativebridge

import java.util.UUID

internal fun canonicalRideUuid(value: String): String {
    require(value.length == 36 && UUID.fromString(value).toString() == value) {
        "Invalid recording identity"
    }
    return value
}

/** Construct only from trusted native configuration and authenticated account identity. */
internal class RideOwner(val credentialScope: String, accountUuid: String) {
    val accountUuid = canonicalRideUuid(accountUuid)

    init {
        require(credentialScope.length in 1..512 && credentialScope.all { it.code in 33..126 }) {
            "Invalid recording scope"
        }
    }
}

internal enum class RideStopReason(val storedValue: String) {
    USER("user"),
    POINT_LIMIT("point_limit"),
    DURATION_LIMIT("duration_limit"),
    PERMISSION_LOST("permission_lost"),
    LOCATION_UNAVAILABLE("location_unavailable"),
    STORAGE_FAILURE("storage_failure"),
    PROCESS_INTERRUPTED("process_interrupted"),
    SESSION_CHANGED("session_changed"),
    CLOCK_CHANGED("clock_changed"),
}

internal class RideDraft(
    val rideId: String,
    val startedAt: Long,
    val stoppedAt: Long?,
    val stopReason: RideStopReason?,
    val updatedAt: Long,
    val title: String,
    val revision: Long,
    val points: List<RidePoint>,
    val uploadFrozen: Boolean = false,
) {
    val isRecording: Boolean get() = stoppedAt == null
    val canUpload: Boolean get() = stoppedAt != null && stoppedAt > startedAt && points.size >= 2
}

internal enum class AppendRideResult {
    ACCEPTED, REJECTED_SAMPLE, POINT_LIMIT,
}
