package com.skaters.nativebridge

import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

internal class RidePoint(
    val latitude: Double,
    val longitude: Double,
    val accuracy: Double,
    val recordedAt: Long,
) {
    fun isValid(): Boolean = latitude.isFinite() && latitude in -90.0..90.0 &&
        longitude.isFinite() && longitude in -180.0..180.0 &&
        accuracy.isFinite() && accuracy in 0.0..50.0 && recordedAt > 0L
}

/** Keep aligned with frontend trackValidation.ts and authoritative backend validation. */
internal object RideTrackValidation {
    const val MAX_POINTS = 5000
    private const val MAX_SPEED = 55.0 / 3.6
    private const val GPS_NOISE = 25.0
    private const val WINDOW_MS = 10000L
    private const val EARTH_RADIUS = 6371000.0

    fun distance(first: RidePoint, second: RidePoint): Double {
        val dLat = Math.toRadians(second.latitude - first.latitude)
        val dLon = Math.toRadians(second.longitude - first.longitude)
        val lat1 = Math.toRadians(first.latitude)
        val lat2 = Math.toRadians(second.latitude)
        val a = sin(dLat / 2) * sin(dLat / 2) +
            cos(lat1) * cos(lat2) * sin(dLon / 2) * sin(dLon / 2)
        val clamped = a.coerceIn(0.0, 1.0)
        return EARTH_RADIUS * 2 * atan2(sqrt(clamped), sqrt(1 - clamped))
    }

    /** Returns the accepted segment distance, or null when the sample is invalid. */
    fun acceptedSegment(path: List<RidePoint>, point: RidePoint, recordedDistance: Double): Double? {
        if (!point.isValid() || path.size >= MAX_POINTS || !recordedDistance.isFinite() || recordedDistance < 0) return null
        if (path.isEmpty()) return 0.0

        val last = path.last()
        val elapsed = point.recordedAt - last.recordedAt
        val segment = distance(last, point)
        if (elapsed <= 0 || !segment.isFinite()) return null
        if (segment > GPS_NOISE + MAX_SPEED * elapsed / 1000.0) return null

        val totalElapsed = point.recordedAt - path.first().recordedAt
        if (recordedDistance + segment > 2 * GPS_NOISE + MAX_SPEED * totalElapsed / 1000.0) return null

        if (elapsed <= WINDOW_MS) {
            var anchor = path.lastIndex
            var windowDistance = segment
            while (anchor > 0 && point.recordedAt - path[anchor - 1].recordedAt <= WINDOW_MS) {
                windowDistance += distance(path[anchor - 1], path[anchor])
                anchor--
            }
            val windowElapsed = point.recordedAt - path[anchor].recordedAt
            if (windowDistance > 2 * GPS_NOISE + MAX_SPEED * windowElapsed / 1000.0) return null
        }
        return segment
    }
}
