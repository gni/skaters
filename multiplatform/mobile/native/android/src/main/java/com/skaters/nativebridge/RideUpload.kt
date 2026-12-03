package com.skaters.nativebridge

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.OffsetDateTime

/** Private immutable payload. Never log or return the serialized body through IPC. */
internal class FrozenRideUpload(val rideId: String, val revision: Long, val body: String)

internal object RideUpload {
    private const val MAX_BODY_BYTES = 512 * 1024
    private const val MAX_SAFE_INTEGER = 9007199254740991L

    fun validateTitle(title: String): String {
        require(title.codePointCount(0, title.length) <= 200 && '\u0000' !in title &&
            String(title.toByteArray(Charsets.UTF_8), Charsets.UTF_8) == title) {
            "Invalid ride title"
        }
        return title
    }

    fun encode(draft: RideDraft, title: String): String {
        check(draft.canUpload && !draft.isRecording) { "Recording is incomplete" }
        canonicalRideUuid(draft.rideId)
        validateTitle(title)
        val stoppedAt = checkNotNull(draft.stoppedAt)
        val path = JSONArray()
        for (point in draft.points) {
            check(point.isValid()) { "Invalid stored ride point" }
            path.put(JSONArray().put(point.latitude).put(point.longitude).put(point.recordedAt))
        }
        val payload = JSONObject()
            .put("client_ride_id", draft.rideId)
            .put("title", title)
            .put("start_time", Instant.ofEpochMilli(draft.startedAt).toString())
            .put("end_time", Instant.ofEpochMilli(stoppedAt).toString())
            .put("path_data", path)
            .toString()
        check(payload.toByteArray(Charsets.UTF_8).size <= MAX_BODY_BYTES) { "Ride payload too large" }
        return payload
    }

    private fun timestamp(value: Any): Instant {
        require(value is String) { "Invalid ride timestamp" }
        return OffsetDateTime.parse(value).toInstant()
    }

    private fun number(value: Any): Double {
        require(value is Number) { "Invalid ride coordinate" }
        return value.toDouble().also { require(it.isFinite()) }
    }

    private fun integer(value: Any): Long {
        val numeric = number(value)
        require(numeric >= 0 && numeric <= MAX_SAFE_INTEGER.toDouble() && numeric == numeric.toLong().toDouble())
        return numeric.toLong()
    }

    /** Verify the authenticated server response before acknowledging local deletion. */
    fun verifyResponse(upload: FrozenRideUpload, response: NativeResponse): Long {
        check(response.status == 201) { "Ride persistence not confirmed" }
        val sent = JSONObject(upload.body)
        val saved = JSONObject(checkNotNull(response.body))
        val serverId = integer(saved.get("id"))
        check(serverId > 0) { "Invalid saved ride identity" }
        check(sent.getString("client_ride_id") == upload.rideId)
        // New servers acknowledge the immutable retry identity. The title may
        // have been edited after a successful upload whose response was lost.
        if (saved.has("client_ride_id")) {
            check(saved.get("client_ride_id") == upload.rideId) { "Saved ride identity differs" }
        } else {
            // Preserve strict acknowledgement against older servers.
            check(saved.get("title") == sent.get("title")) { "Saved ride content differs" }
        }
        for (field in listOf("start_time", "end_time")) {
            check(timestamp(saved.get(field)) == timestamp(sent.get(field))) { "Saved ride time differs" }
        }
        val expected = sent.getJSONArray("path_data")
        val actual = saved.getJSONArray("path_data")
        check(expected.length() in 2..RideTrackValidation.MAX_POINTS && actual.length() == expected.length()) {
            "Saved ride track differs"
        }
        for (index in 0 until expected.length()) {
            val left = expected.getJSONArray(index)
            val right = actual.getJSONArray(index)
            check(left.length() == 3 && right.length() == 3)
            check(number(left.get(0)) == number(right.get(0)) &&
                number(left.get(1)) == number(right.get(1)) &&
                integer(left.get(2)) == integer(right.get(2))) { "Saved ride track differs" }
        }
        return serverId
    }
}
