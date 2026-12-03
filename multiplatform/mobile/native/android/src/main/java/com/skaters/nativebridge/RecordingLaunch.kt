package com.skaters.nativebridge

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Looper
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Called on the bounded session worker. Activity and service launch checks run on main. */
internal object RecordingLaunch {
    private fun onMain(host: Activity, operation: () -> Unit) {
        check(Looper.myLooper() != Looper.getMainLooper()) { "Recording worker required" }
        val completed = CountDownLatch(1)
        val cancelled = AtomicBoolean(false)
        val accepted = AtomicBoolean(false)
        host.runOnUiThread {
            try {
                if (!cancelled.get()) {
                    operation()
                    accepted.set(true)
                }
            } catch (_: Exception) {
                // Do not expose platform exceptions through the bridge.
            } finally {
                completed.countDown()
            }
        }
        try {
            check(completed.await(5, TimeUnit.SECONDS) && accepted.get()) { "Recording launch unavailable" }
        } finally {
            cancelled.set(true)
        }
    }

    private fun requireForeground(host: Activity, available: () -> Boolean) {
        check(available() && !host.isFinishing && !host.isDestroyed && host.hasWindowFocus()) {
            "Open the application before recording"
        }
        check(host.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
            "Precise location permission required"
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            check(host.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
                "Recording notification permission required"
            }
        }
        check(host.getSystemService(NotificationManager::class.java).areNotificationsEnabled()) {
            "Recording notification unavailable"
        }
    }

    fun verify(host: Activity, available: () -> Boolean) {
        onMain(host) { requireForeground(host, available) }
    }

    fun start(host: Activity, recording: RecordingRuntime, draft: RideDraft, available: () -> Boolean) {
        try {
            onMain(host) {
                requireForeground(host, available)
                check(recording.activeRideId() == draft.rideId) { "Recording cancelled" }
                val intent = Intent(host, RideRecordingService::class.java)
                    .setAction(RideRecordingService.ACTION_START)
                    .putExtra(RideRecordingService.EXTRA_RIDE_ID, draft.rideId)
                checkNotNull(host.startForegroundService(intent)) { "Recording service unavailable" }
            }
            check(recording.awaitStarted(draft.rideId, 10000L)) { "Recording startup interrupted" }
        } catch (_: Exception) {
            recording.interrupt(draft.rideId, RideStopReason.PROCESS_INTERRUPTED)
            throw IllegalStateException("Recording could not be started")
        }
    }
}
