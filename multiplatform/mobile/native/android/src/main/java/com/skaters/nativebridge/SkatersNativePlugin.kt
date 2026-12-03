package com.skaters.nativebridge

import android.Manifest
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

private fun worker(threads: Int, capacity: Int, onTerminated: () -> Unit = {}): ThreadPoolExecutor = object : ThreadPoolExecutor(
    threads, threads, 0L, TimeUnit.MILLISECONDS,
    if (capacity == 0) SynchronousQueue<Runnable>() else ArrayBlockingQueue<Runnable>(capacity),
    ThreadPoolExecutor.AbortPolicy(),
) {
    override fun terminated() {
        try {
            onTerminated()
        } finally {
            super.terminated()
        }
    }
}

@CapacitorPlugin(
    name = "SkatersNative",
    permissions = [Permission(alias = "recordingNotifications", strings = [Manifest.permission.POST_NOTIFICATIONS])],
)
class SkatersNativePlugin : Plugin() {
    private val attachment = Any()
    private val sessionWorker = worker(1, 16) {
        NativeServices.releaseAttachment(attachment)
    }
    private val tileWorker = worker(8, 32)
    private val geocoderWorker = worker(2, 8)
    private val offlineMutationWorker = worker(1, 0)
    private val offlineReadWorker = worker(2, 8)
    private val offlineControlWorker = worker(1, 8)
    private val locationControlWorker = worker(1, 8)
    private val locationHostLock = Any()
    private var locationHostResumed = false
    @Volatile private var locationSocket: LocationSocketManager? = null
    private val destroyed = AtomicBoolean(false)
    private val startupAttempted = AtomicBoolean(false)
    private val notificationPermissionPending = AtomicBoolean(false)
    @Volatile private var services: NativeServices? = null

    private fun submit(executor: ThreadPoolExecutor, call: PluginCall, operation: () -> JSObject): Boolean {
        if (destroyed.get()) {
            call.reject("Native service unavailable")
            return false
        }
        try {
            executor.execute {
                if (destroyed.get()) return@execute
                try {
                    val response = operation()
                    if (!destroyed.get()) call.resolve(response)
                } catch (_: Exception) {
                    if (!destroyed.get()) call.reject("Native request could not be completed")
                }
            }
            return true
        } catch (_: RejectedExecutionException) {
            call.reject("Native service busy or unavailable")
            return false
        }
    }

    private fun requireServices(): NativeServices {
        check(!destroyed.get()) { "Native service unavailable" }
        return (services ?: error("Native service not initialized")).also { it.requireOwnership() }
    }

    @PluginMethod
    fun initialize(call: PluginCall) {
        if (!startupAttempted.compareAndSet(false, true)) {
            call.reject("Application restart required")
            return
        }
        val app = context.applicationContext
        submit(sessionWorker, call) {
            val initialized = NativeServices.initialize(app, attachment)
            synchronized(locationHostLock) {
                check(!destroyed.get()) { "Application startup interrupted" }
                if (initialized.liveLocationEnabled) {
                    locationSocket = initialized.createLocationSocketManager().also {
                        it.setForeground(locationHostResumed)
                    }
                }
                services = initialized
            }
            JSObject().apply {
                put("platform", "android")
                put("protocolVersion", 1)
                put("ready", true)
                put("recordingEnabled", initialized.recordingEnabled)
                put("offlineMapsEnabled", initialized.offlineMapsEnabled)
                put("liveLocationEnabled", initialized.liveLocationEnabled)
            }
        }
    }

    private fun requireLocationSocket(): LocationSocketManager {
        check(requireServices().liveLocationEnabled) { "Native live location unavailable" }
        return locationSocket ?: error("Location connection unavailable")
    }

    @PluginMethod
    fun locationSocketRequest(call: PluginCall) {
        val request: LocationSocketRequest
        val manager: LocationSocketManager
        try {
            manager = requireLocationSocket()
            require(call.data.keys().asSequence().toSet() == setOf("request"))
            request = LocationSocketCommand.parse(call.data.getJSONObject("request"))
            if (request is LocationSocketRequest.Open) manager.reserve(request.id)
        } catch (_: Exception) {
            call.reject("Invalid or unavailable location request")
            return
        }

        // Closing is local and non-blocking; never queue it behind authentication.
        if (request is LocationSocketRequest.Close) {
            manager.close(request.id)
            call.resolve(JSObject().apply { put("accepted", true) })
            return
        }

        val executor = if (request is LocationSocketRequest.Open) sessionWorker else locationControlWorker
        val submitted = submit(executor, call) {
            try {
                check(requireLocationSocket() === manager)
                LocationSocketCommand.execute(request, manager, requireServices().sessions)
            } catch (error: Exception) {
                if (request is LocationSocketRequest.Open) manager.close(request.id)
                throw error
            }
        }
        if (!submitted && request is LocationSocketRequest.Open) manager.close(request.id)
    }

    @PluginMethod
    fun apiRequest(call: PluginCall) {
        val request = try {
            requireServices()
            require(call.data.keys().asSequence().toSet() == setOf("request"))
            parseRequest(call.data.getJSONObject("request"))
        } catch (_: Exception) {
            call.reject("Invalid or unavailable native API request")
            return
        }
        submit(sessionWorker, call) {
            val result = requireServices().sessions.process(request)
            val headers = JSObject().apply { result.headers.forEach { (name, value) -> put(name, value) } }
            JSObject().apply {
                put("status", result.status)
                put("headers", headers)
                put("body", result.body ?: JSONObject.NULL)
            }
        }
    }

    @PluginMethod
    fun mapTile(call: PluginCall) {
        val coordinates = try {
            requireServices()
            require(call.data.keys().asSequence().toSet() == setOf("z", "x", "y"))
            listOf(integer(call.data, "z"), integer(call.data, "x"), integer(call.data, "y"))
        } catch (_: Exception) {
            call.reject("Invalid map tile request")
            return
        }
        submit(tileWorker, call) {
            val encoded = requireServices().maps.tile(coordinates[0], coordinates[1], coordinates[2])
            JSObject().apply { put("encoded", encoded) }
        }
    }

    @PluginMethod
    fun offlineMapRequest(call: PluginCall) {
        val request = try {
            check(requireServices().offlineMapsEnabled)
            require(call.data.keys().asSequence().toSet() == setOf("request"))
            OfflineMapCommand.parse(call.data.getJSONObject("request"))
        } catch (_: Exception) {
            call.reject("Invalid or unavailable offline map request")
            return
        }
        val executor = when (request) {
            is OfflineMapRequest.Install, is OfflineMapRequest.Remove -> offlineMutationWorker
            is OfflineMapRequest.Cancel, OfflineMapRequest.Progress -> offlineControlWorker
            is OfflineMapRequest.Tile -> tileWorker
            else -> offlineReadWorker
        }
        submit(executor, call) {
            val native = requireServices()
            check(native.offlineMapsEnabled)
            OfflineMapCommand.execute(native, request)
        }
    }

    @PluginMethod
    fun mapGeocode(call: PluginCall) {
        val arguments = try {
            requireServices()
            require(call.data.keys().asSequence().toSet() == setOf("operation", "query"))
            val operation = call.data.get("operation") as? String ?: error("Invalid operation")
            val query = call.data.get("query") as? String ?: error("Invalid query")
            require(operation in setOf("search", "reverse") && query.length <= 4096)
            operation to query
        } catch (_: Exception) {
            call.reject("Invalid geocoder request")
            return
        }
        submit(geocoderWorker, call) {
            val result = requireServices().maps.geocode(arguments.first, arguments.second)
            JSObject().apply {
                put("status", result.status)
                put("body", result.body)
            }
        }
    }

    /** Open only this application's system settings. Never request an exemption. */
    @PluginMethod
    fun openRecordingBatterySettings(call: PluginCall) {
        val host = activity
        if (host == null || destroyed.get() || call.data.keys().hasNext()) {
            call.reject("Application unavailable")
            return
        }
        host.runOnUiThread {
            try {
                requireRecordingServices()
                check(!host.isFinishing && !host.isDestroyed && host.hasWindowFocus())
                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", host.packageName, null))
                host.startActivity(intent)
                call.resolve(JSObject().apply { put("opened", true) })
            } catch (_: Exception) {
                call.resolve(JSObject().apply { put("opened", false) })
            }
        }
    }

    @PluginMethod
    fun openExternal(call: PluginCall) {
        val destination = try {
            requireServices()
            require(call.data.keys().asSequence().toSet() == setOf("destination"))
            ExternalLinks.destination(call.data.getJSONObject("destination"))
        } catch (_: Exception) {
            call.reject("Invalid external destination")
            return
        }
        val host = activity
        if (host == null || destroyed.get()) {
            call.reject("Application unavailable")
            return
        }
        host.runOnUiThread {
            if (destroyed.get() || host.isFinishing || host.isDestroyed) {
                call.reject("Application unavailable")
                return@runOnUiThread
            }
            try {
                host.startActivity(Intent(Intent.ACTION_VIEW, destination).addCategory(Intent.CATEGORY_BROWSABLE))
                call.resolve()
            } catch (_: Exception) {
                call.reject("Unable to open external destination")
            }
        }
    }

    @PluginMethod
    fun recordingNotificationPermission(call: PluginCall) {
        try {
            requireRecordingServices()
            require(call.data.length() == 0)
        } catch (_: Exception) {
            call.reject("Native recording unavailable")
            return
        }
        val host = activity
        if (host == null || !notificationPermissionPending.compareAndSet(false, true)) {
            call.reject("Permission request unavailable")
            return
        }
        host.runOnUiThread {
            try {
                requireRecordingServices()
                check(!host.isFinishing && !host.isDestroyed && host.hasWindowFocus())
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    host.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissionForAlias("recordingNotifications", call, "recordingNotificationPermissionResult")
                } else {
                    recordingNotificationPermissionResult(call)
                }
            } catch (_: Exception) {
                notificationPermissionPending.set(false)
                call.reject("Recording notification permission unavailable")
            }
        }
    }

    @PermissionCallback
    private fun recordingNotificationPermissionResult(call: PluginCall) {
        try {
            requireRecordingServices()
            val host = checkNotNull(activity)
            check(!host.isFinishing && !host.isDestroyed)
            check(Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
                host.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
            check(host.getSystemService(NotificationManager::class.java).areNotificationsEnabled())
            call.resolve(JSObject().apply { put("granted", true) })
        } catch (_: Exception) {
            call.reject("Recording notification permission required")
        } finally {
            notificationPermissionPending.set(false)
        }
    }

    private fun requireRecordingServices(): NativeServices = requireServices().also {
        check(it.recordingEnabled) { "Native recording unavailable" }
    }

    private fun recordingBinding(call: PluginCall, keys: Set<String>): String {
        require(call.data.keys().asSequence().toSet() == keys)
        val binding = call.data.get("binding") as? String ?: error("Invalid session binding")
        require(validHex(binding, 64)) { "Invalid session binding" }
        return binding
    }

    private fun recordingSnapshot(draft: RideDraft?): JSObject {
        return JSObject().apply {
            if (draft == null) {
                put("draft", JSONObject.NULL)
            } else {
                val path = JSONArray()
                for (point in draft.points) {
                    path.put(JSONArray().put(point.latitude).put(point.longitude).put(point.recordedAt))
                }
                put("draft", JSObject().apply {
                    put("clientRideId", draft.rideId)
                    put("startedAt", draft.startedAt)
                    put("stoppedAt", draft.stoppedAt ?: JSONObject.NULL)
                    put("stopReason", draft.stopReason?.storedValue ?: JSONObject.NULL)
                    put("updatedAt", draft.updatedAt)
                    put("revision", draft.revision)
                    put("title", draft.title)
                    put("path", path)
                    put("isRecording", draft.isRecording)
                    put("canUpload", draft.canUpload)
                    put("uploadFrozen", draft.uploadFrozen)
                })
            }
        }
    }

    @PluginMethod
    fun recordingInventory(call: PluginCall) {
        val binding = try {
            requireRecordingServices()
            recordingBinding(call, setOf("binding"))
        } catch (_: Exception) {
            call.reject("Native recording unavailable")
            return
        }
        submit(sessionWorker, call) {
            val native = requireRecordingServices()
            native.sessions.withRecordingInventoryOwner(binding) { owner, localStartAuthorized ->
                val inventory = native.recording.inventory(owner)
                val drafts = JSONArray()
                for (draft in inventory.drafts) {
                    drafts.put(JSObject().apply {
                        put("clientRideId", draft.rideId)
                        put("startedAt", draft.startedAt)
                        put("stoppedAt", draft.stoppedAt ?: JSONObject.NULL)
                        put("revision", draft.revision)
                        put("title", draft.title)
                        put("uploadFrozen", draft.uploadFrozen)
                        put("pointCount", draft.pointCount)
                    })
                }
                JSObject().apply {
                    put("drafts", drafts)
                    put("canStart", inventory.canStart)
                    put("canStartLocal", inventory.canStart && localStartAuthorized)
                }
            }
        }
    }

    @PluginMethod
    fun recordingDetail(call: PluginCall) {
        val (binding, rideId) = try {
            requireRecordingServices()
            val binding = recordingBinding(call, setOf("binding", "clientRideId"))
            val rideId = call.data.get("clientRideId") as? String ?: error("Invalid recording identifier")
            Pair(binding, canonicalRideUuid(rideId))
        } catch (_: Exception) {
            call.reject("Native recording unavailable")
            return
        }
        submit(sessionWorker, call) {
            val native = requireRecordingServices()
            native.sessions.withRecordingOwner(binding, false) { owner ->
                recordingSnapshot(native.recording.load(owner, rideId))
            }
        }
    }

    @PluginMethod
    fun recordingState(call: PluginCall) {
        val binding = try {
            requireRecordingServices()
            recordingBinding(call, setOf("binding"))
        } catch (_: Exception) {
            call.reject("Native recording unavailable")
            return
        }
        submit(sessionWorker, call) {
            val native = requireRecordingServices()
            native.sessions.withRecordingOwner(binding, false) { owner ->
                JSObject().apply { put("isRecording", native.recording.isRecording(owner)) }
            }
        }
    }

    @PluginMethod
    fun recordingStatusIfChanged(call: PluginCall) {
        val (binding, rideId, revision) = try {
            requireRecordingServices()
            val binding = recordingBinding(call, setOf("binding", "clientRideId", "revision"))
            val rideId = call.data.get("clientRideId") as? String ?: error("Invalid recording identifier")
            canonicalRideUuid(rideId)
            val number = (call.data.get("revision") as? Number)?.toDouble() ?: error("Invalid recording revision")
            require(number.isFinite() && number >= 0 && number <= 9007199254740991.0 && number == number.toLong().toDouble())
            Triple(binding, rideId, number.toLong())
        } catch (_: Exception) {
            call.reject("Native recording unavailable")
            return
        }
        submit(sessionWorker, call) {
            val native = requireRecordingServices()
            native.sessions.withRecordingOwner(binding, false) { owner ->
                val (unchanged, draft) = native.recording.loadIfChanged(owner, rideId, revision)
                if (unchanged) JSObject().apply { put("unchanged", true) }
                else recordingSnapshot(draft)
            }
        }
    }

    @PluginMethod
    fun recordingStatus(call: PluginCall) {
        val binding = try {
            requireRecordingServices()
            recordingBinding(call, setOf("binding"))
        } catch (_: Exception) {
            call.reject("Native recording unavailable")
            return
        }
        submit(sessionWorker, call) {
            val native = requireRecordingServices()
            native.sessions.withRecordingOwner(binding, false) { owner ->
                recordingSnapshot(native.recording.load(owner))
            }
        }
    }

    @PluginMethod
    fun recordingStart(call: PluginCall) {
        val (binding, localOnly) = try {
            requireRecordingServices()
            val binding = recordingBinding(call, setOf("binding", "localOnly"))
            val localOnly = call.data.get("localOnly") as? Boolean ?: error("Invalid recording startup mode")
            binding to localOnly
        } catch (_: Exception) {
            call.reject("Native recording unavailable")
            return
        }
        val host = activity
        if (host == null || destroyed.get()) {
            call.reject("Application unavailable")
            return
        }
        submit(sessionWorker, call) {
            val native = requireRecordingServices()
            val available = { !destroyed.get() && activity === host }
            RecordingLaunch.verify(host, available)
            val draft = native.sessions.withRecordingStartOwner(binding, localOnly) { owner ->
                RecordingLaunch.verify(host, available)
                native.recording.prepare(owner)
            }
            RecordingLaunch.start(host, native.recording, draft, available)
            JSObject().apply {
                put("clientRideId", draft.rideId)
                put("startedAt", draft.startedAt)
                put("ready", true)
            }
        }
    }

    @PluginMethod
    fun recordingStop(call: PluginCall) {
        val arguments = try {
            requireRecordingServices()
            val binding = recordingBinding(call, setOf("binding", "clientRideId"))
            val rideId = canonicalRideUuid(call.data.get("clientRideId") as? String ?: error("Invalid ride identity"))
            binding to rideId
        } catch (_: Exception) {
            call.reject("Invalid recording stop request")
            return
        }
        submit(sessionWorker, call) {
            val native = requireRecordingServices()
            native.sessions.stopRecordingForBinding(arguments.first) { owner ->
                native.recording.stop(owner, arguments.second)
            }
            JSObject().apply { put("stopped", true) }
        }
    }

    @PluginMethod
    fun recordingStopActive(call: PluginCall) {
        val binding = try {
            requireRecordingServices()
            recordingBinding(call, setOf("binding"))
        } catch (_: Exception) {
            call.reject("Invalid recording stop request")
            return
        }
        submit(sessionWorker, call) {
            val native = requireRecordingServices()
            native.sessions.stopRecordingForBinding(binding) { owner ->
                native.recording.stopActive(owner)
            }
            JSObject().apply { put("stopped", true) }
        }
    }

    private fun recordingRevision(call: PluginCall): Long {
        val value = call.data.get("revision") as? Number ?: error("Invalid recording revision")
        val revision = value.toDouble()
        require(revision.isFinite() && revision >= 0 && revision <= 9007199254740991.0 && revision == revision.toLong().toDouble())
        return revision.toLong()
    }

    @PluginMethod
    fun recordingUpload(call: PluginCall) {
        val binding: String
        val rideId: String
        val revision: Long
        val title: String
        try {
            requireRecordingServices()
            binding = recordingBinding(call, setOf("binding", "clientRideId", "revision", "title"))
            rideId = canonicalRideUuid(call.data.get("clientRideId") as? String ?: error("Invalid recording identity"))
            revision = recordingRevision(call)
            title = RideUpload.validateTitle(call.data.get("title") as? String ?: error("Invalid ride title"))
        } catch (_: Exception) {
            call.reject("Invalid recording upload request")
            return
        }
        submit(sessionWorker, call) {
            val native = requireRecordingServices()
            native.sessions.withRecordingOwner(binding, true) { owner ->
                val upload = native.recording.freezeUpload(owner, rideId, revision, title)
                val request = NativeRequest(
                    "POST", "/api/rides",
                    mapOf("x-skater-session" to binding, "content-type" to "application/json"),
                    upload.body,
                )
                val response = native.sessions.process(request)
                if (response.status != 201) {
                    JSObject().apply {
                        put("status", response.status)
                        put("savedRideId", JSONObject.NULL)
                    }
                } else {
                    val savedId = RideUpload.verifyResponse(upload, response)
                    native.sessions.withRecordingOwner(binding, false) { confirmedOwner ->
                        check(confirmedOwner.accountUuid == owner.accountUuid &&
                            confirmedOwner.credentialScope == owner.credentialScope) { "Recording ownership changed" }
                        native.recording.acknowledgeUpload(confirmedOwner, upload)
                    }
                    JSObject().apply {
                        put("status", 201)
                        put("savedRideId", savedId)
                    }
                }
            }
        }
    }

    @PluginMethod
    fun recordingDiscard(call: PluginCall) {
        val binding: String
        val rideId: String
        val revision: Long
        try {
            requireRecordingServices()
            binding = recordingBinding(call, setOf("binding", "clientRideId", "revision", "confirmed"))
            require(call.data.get("confirmed") == true) { "Explicit discard confirmation required" }
            rideId = canonicalRideUuid(call.data.get("clientRideId") as? String ?: error("Invalid recording identity"))
            revision = recordingRevision(call)
        } catch (_: Exception) {
            call.reject("Invalid recording discard request")
            return
        }
        submit(sessionWorker, call) {
            val native = requireRecordingServices()
            native.sessions.withRecordingOwner(binding, false) { owner ->
                native.recording.discard(owner, rideId, revision)
                JSObject().apply { put("discarded", true) }
            }
        }
    }

    /** External destinations must use the restricted openExternal command. */
    override fun shouldOverrideLoad(url: Uri): Boolean? {
        val trusted = url.toString() in setOf(
            "https://localhost",
            "https://localhost/",
            "https://localhost/index.html",
        )
        return if (trusted) null else true
    }

    override fun handleOnResume() {
        super.handleOnResume()
        synchronized(locationHostLock) {
            locationHostResumed = !destroyed.get()
            locationSocket?.setForeground(locationHostResumed)
        }
    }

    override fun handleOnPause() {
        synchronized(locationHostLock) {
            locationHostResumed = false
            locationSocket?.setForeground(false)
        }
        super.handleOnPause()
    }

    override fun handleOnDestroy() {
        destroyed.set(true)
        synchronized(locationHostLock) {
            locationHostResumed = false
            locationSocket?.dispose()
            locationSocket = null
            services = null
        }
        // Never interrupt a dispatched credential-changing operation.
        // Queued operations observe destroyed and return without dispatch.
        sessionWorker.shutdown()
        tileWorker.shutdown()
        geocoderWorker.shutdown()
        offlineMutationWorker.shutdown()
        offlineReadWorker.shutdown()
        offlineControlWorker.shutdown()
        locationControlWorker.shutdown()
        super.handleOnDestroy()
    }

    private fun integer(objectValue: JSONObject, key: String): Int {
        val value = objectValue.get(key) as? Number ?: error("Invalid integer")
        val number = value.toDouble()
        require(number.isFinite() && number >= 0 && number <= Int.MAX_VALUE && number == number.toInt().toDouble())
        return number.toInt()
    }

    private fun parseRequest(value: JSONObject): NativeRequest {
        require(value.keys().asSequence().toSet() == setOf("method", "path", "headers", "body"))
        val method = value.get("method") as? String ?: error("Invalid method")
        val path = value.get("path") as? String ?: error("Invalid path")
        val rawHeaders = value.getJSONObject("headers")
        require(rawHeaders.length() <= 5)
        val headers = rawHeaders.keys().asSequence().associateWith { key ->
            rawHeaders.get(key) as? String ?: error("Invalid header")
        }
        val body = if (value.isNull("body")) null else value.get("body") as? String ?: error("Invalid body")
        return NativeRequest(method, path, headers, body)
    }
}
