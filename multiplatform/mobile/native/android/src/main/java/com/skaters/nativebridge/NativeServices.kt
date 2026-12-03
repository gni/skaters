package com.skaters.nativebridge

import android.content.Context
import android.content.pm.PackageManager

internal class NativeServices private constructor(
    private val ownership: ProcessOwnership,
    val sessions: SessionCoordinator,
    val maps: NativeMapClient,
    val offlineMaps: OfflineMapManager,
    val offlineMapsEnabled: Boolean,
    val recording: RecordingRuntime,
    val recordingEnabled: Boolean,
    private val config: NativeConfig,
    val liveLocationEnabled: Boolean,
) {
    fun requireOwnership() {
        check(ownership.isHeld()) { "Native session ownership unavailable" }
    }

    fun createLocationSocketManager(): LocationSocketManager {
        requireOwnership()
        check(liveLocationEnabled) { "Native live location unavailable" }
        return LocationSocketManager(config)
    }

    companion object {
        private var attempted = false
        private var attachedHost: Any? = null
        @Volatile private var processServices: NativeServices? = null

        /** Existing process only: an OS service must never initialize or restore a session. */
        fun recordingForService(): RecordingRuntime? {
            val current = processServices ?: return null
            current.requireOwnership()
            return current.recording.takeIf { current.recordingEnabled }
        }

        /** Release only after the previous host's session worker has terminated. */
        @Synchronized
        fun releaseAttachment(host: Any) {
            if (attachedHost === host) attachedHost = null
        }

        /** Reuse process-owned services without reopening credential or ride storage. */
        @Synchronized
        fun initialize(context: Context, host: Any): NativeServices {
            check(attachedHost == null) { "Previous application host is still attached" }
            processServices?.let { existing ->
                existing.requireOwnership()
                existing.sessions.prepareForReattachment()
                attachedHost = host
                return existing
            }
            check(!attempted) { "Application process restart required" }
            attempted = true
            val app = context.applicationContext
            val metadata = app.packageManager.getApplicationInfo(app.packageName, PackageManager.GET_META_DATA).metaData
                ?: error("Native service configuration unavailable")
            val origin = metadata.getString("com.skaters.nativebridge.BACKEND_ORIGIN")
                ?: error("Native backend configuration unavailable")
            val cookieName = metadata.getString("com.skaters.nativebridge.COOKIE_NAME")
                ?: error("Native cookie configuration unavailable")
            val config = NativeConfig(origin, cookieName)
            val ownership = ProcessOwnership.acquire(app)
            try {
                val store = AndroidCredentialStore(app, config.canonicalOrigin, cookieName)
                store.verifyAvailable()
                val recording = RecordingRuntime(app, ownership)
                val sessions = SessionCoordinator.start(config, store, recording::stopForSessionChange, recording::eraseAccountDrafts)
                val maps = NativeMapClient(config)
                val offlineMaps = OfflineMapManager(app, config, maps, ownership)
                val services = NativeServices(
                    ownership, sessions, maps, offlineMaps,
                    metadata.getBoolean("com.skaters.nativebridge.OFFLINE_MAPS_ENABLED", false),
                    recording,
                    metadata.getBoolean("com.skaters.nativebridge.RECORDING_ENABLED", false),
                    config,
                    metadata.getBoolean("com.skaters.nativebridge.LIVE_LOCATION_ENABLED", false),
                )
                processServices = services
                attachedHost = host
                return services
            } catch (error: Exception) {
                ownership.close()
                throw error
            }
        }
    }
}
