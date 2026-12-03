package com.skaters.nativebridge

import android.os.SystemClock

/** In-memory authorization for local private recording startup only. */
internal class RecordingStartLease(
    private val binding: String,
    private val accountUuid: String,
) {
    private val issuedAt = SystemClock.elapsedRealtime()

    init {
        require(validHex(binding, 64))
        canonicalRideUuid(accountUuid)
    }

    fun permits(expectedBinding: String, verifiedAccountUuid: String?): Boolean {
        val elapsed = SystemClock.elapsedRealtime() - issuedAt
        return elapsed in 0L until MAX_AGE_MS &&
            binding == expectedBinding && accountUuid == verifiedAccountUuid
    }

    companion object {
        private const val MAX_AGE_MS = 5 * 60 * 1000L
    }
}
