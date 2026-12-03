package com.skaters.nativebridge

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock

/** Explicitly started private GPS recorder. Never restarted automatically by the OS. */
class RideRecordingService : Service() {
    companion object {
        internal const val ACTION_START = "com.skaters.nativebridge.recording.START"
        internal const val ACTION_STOP = "com.skaters.nativebridge.recording.STOP"
        internal const val EXTRA_RIDE_ID = "ride_id"
        private const val CHANNEL_ID = "skaters-private-recording"
        private const val NOTIFICATION_ID = 4101
        private const val SAMPLE_INTERVAL_MS = 2000L
        private const val MAX_SAMPLE_AGE_NS = 15000000000L
    }

    private lateinit var workerThread: HandlerThread
    private lateinit var worker: Handler
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var destroyed = false
    @Volatile private var rideId: String? = null
    private var runtime: RecordingRuntime? = null
    private var manager: LocationManager? = null
    private var listener: LocationListener? = null
    private var finishing = false

    override fun onCreate() {
        super.onCreate()
        workerThread = HandlerThread("skaters-private-gps").apply { start() }
        worker = Handler(workerThread.looper)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val requested = intent?.getStringExtra(EXTRA_RIDE_ID)
        if (intent?.action == ACTION_STOP) {
            val current = rideId
            if (current != null && current == requested) {
                worker.post { finish(current, RideStopReason.USER) }
            } else if (current == null) stopSelf(startId)
            return START_NOT_STICKY
        }
        if (rideId != null) return START_NOT_STICKY
        val available = try { NativeServices.recordingForService() } catch (_: Exception) { null }
        if (intent?.action != ACTION_START || requested == null || available?.activeRideId() != requested) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        runtime = available
        rideId = requested
        try {
            check(hasPrecisePermission()) { "Precise location permission required" }
            val notification = recordingNotification(requested)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            worker.post { beginTracking(requested) }
        } catch (_: Exception) {
            val reason = if (hasPrecisePermission()) RideStopReason.LOCATION_UNAVAILABLE else RideStopReason.PERMISSION_LOST
            worker.post { finish(requested, reason) }
        }
        return START_NOT_STICKY
    }

    private fun hasPrecisePermission(): Boolean =
        checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun recordingNotificationAvailable(): Boolean = try {
        val notifications = getSystemService(NotificationManager::class.java)
        val channel = notifications.getNotificationChannel(CHANNEL_ID)
        notifications.areNotificationsEnabled() && channel != null &&
            channel.importance != NotificationManager.IMPORTANCE_NONE &&
            (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
    } catch (_: Exception) {
        false
    }

    private fun recordingNotification(id: String): Notification {
        val notifications = getSystemService(NotificationManager::class.java)
        val french = resources.configuration.locales[0].language == "fr"
        val channel = NotificationChannel(
            CHANNEL_ID,
            if (french) "Enregistrement GPS privé" else "Private GPS recording",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = if (french) "Indique qu’une sortie est en cours d’enregistrement." else "Indicates that a private ride is being recorded."
            setShowBadge(false)
        }
        notifications.createNotificationChannel(channel)
        check(recordingNotificationAvailable()) {
            "Recording notification unavailable"
        }
        val stopIntent = Intent(this, RideRecordingService::class.java)
            .setAction(ACTION_STOP)
            .setData(Uri.parse("skaters-internal://recording/stop/$id"))
            .putExtra(EXTRA_RIDE_ID, id)
        val stop = PendingIntent.getService(this, 0, stopIntent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val builder = Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle(if (french) "Sortie en cours" else "Recording your ride")
            .setContentText(if (french) "GPS privé · Enregistrement sur cet appareil" else "Private GPS · Recording on this device")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .addAction(Notification.Action.Builder(null, if (french) "Arrêter" else "Stop", stop).build())
        packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
            builder.setContentIntent(PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        }
        return builder.build()
    }

    private fun beginTracking(id: String) {
        val recording = runtime ?: return finish(id, RideStopReason.LOCATION_UNAVAILABLE)
        if (destroyed || !recording.attachService(id)) return finish(id, RideStopReason.SESSION_CHANGED)
        if (!hasPrecisePermission()) return finish(id, RideStopReason.PERMISSION_LOST)
        try {
            val locations = getSystemService(LocationManager::class.java)
            manager = locations
            if (!locations.isProviderEnabled(LocationManager.GPS_PROVIDER)) return finish(id, RideStopReason.LOCATION_UNAVAILABLE)
            val callbacks = object : LocationListener {
                override fun onLocationChanged(location: Location) {
                    if (destroyed || finishing || recording.activeRideId() != id) return
                    if (!hasPrecisePermission()) return finish(id, RideStopReason.PERMISSION_LOST)
                    val elapsed = SystemClock.elapsedRealtimeNanos() - location.elapsedRealtimeNanos
                    if (!location.hasAccuracy() || location.elapsedRealtimeNanos <= 0L || elapsed < 0L || elapsed >= MAX_SAMPLE_AGE_NS) return
                    val point = RidePoint(location.latitude, location.longitude, location.accuracy.toDouble(), location.time)
                    try {
                        if (recording.acceptSample(id, point) == RecordingSampleResult.STOPPED) {
                            finish(id, RideStopReason.PROCESS_INTERRUPTED)
                        }
                    } catch (_: Exception) {
                        finish(id, RideStopReason.STORAGE_FAILURE)
                    }
                }
                override fun onProviderDisabled(provider: String) { finish(id, RideStopReason.LOCATION_UNAVAILABLE) }
                override fun onProviderEnabled(provider: String) = Unit
                @Deprecated("Legacy location callback")
                override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
            }
            listener = callbacks
            locations.requestLocationUpdates(LocationManager.GPS_PROVIDER, SAMPLE_INTERVAL_MS, 0f, callbacks, workerThread.looper)
            if (!recording.acknowledgeStarted(id)) return finish(id, RideStopReason.SESSION_CHANGED)
            worker.postDelayed(watchdog, SAMPLE_INTERVAL_MS)
        } catch (_: SecurityException) {
            finish(id, RideStopReason.PERMISSION_LOST)
        } catch (_: Exception) {
            finish(id, RideStopReason.LOCATION_UNAVAILABLE)
        }
    }

    private val watchdog = object : Runnable {
        override fun run() {
            val id = rideId ?: return
            if (destroyed || finishing) return
            when {
                runtime?.activeRideId() != id -> finish(id, RideStopReason.SESSION_CHANGED)
                !hasPrecisePermission() -> finish(id, RideStopReason.PERMISSION_LOST)
                !recordingNotificationAvailable() -> finish(id, RideStopReason.PERMISSION_LOST)
                else -> worker.postDelayed(this, SAMPLE_INTERVAL_MS)
            }
        }
    }

    /** Worker thread only. Stop accepting fixes before attempting terminal persistence. */
    private fun finish(id: String, reason: RideStopReason) {
        if (finishing) return
        finishing = true
        worker.removeCallbacks(watchdog)
        listener?.let { try { manager?.removeUpdates(it) } catch (_: Exception) { } }
        listener = null
        manager = null
        try { runtime?.interrupt(id, reason) } catch (_: Exception) { /* Preserve draft for recovery. */ }
        main.post {
            if (!destroyed && rideId == id) {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            }
        }
    }

    override fun onDestroy() {
        destroyed = true
        worker.removeCallbacksAndMessages(null)
        val id = rideId
        worker.post {
            try {
                if (id != null) {
                    finish(id, RideStopReason.PROCESS_INTERRUPTED)
                    runtime?.detachService(id)
                }
            } finally {
                workerThread.quitSafely()
            }
        }
        super.onDestroy()
    }
}
