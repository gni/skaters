package com.skaters.nativebridge

import android.os.SystemClock
import okhttp3.Authenticator
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import java.net.Proxy
import java.util.ArrayDeque
import java.util.UUID
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.math.round

/** Host-scoped foreground connection. Never owns refresh credentials or starts GPS. */
internal class LocationSocketManager(private val config: NativeConfig) {
    companion object {
        private const val PROTOCOL = "skaters.location.v1"
        private const val MAX_MESSAGE_BYTES = 1024
        private const val MAX_PENDING_MESSAGES = 32
        private const val MIN_SEND_INTERVAL_MS = 5000L
        private const val MAX_OPEN_AGE_MS = 45000L
        private const val POLL_LEASE_MS = 15000L
    }

    data class Snapshot(val state: String, val messages: List<String>)

    private class Connection(val id: String) {
        val reservedAt = SystemClock.elapsedRealtime()
        var lastPollAt = reservedAt
        var watchdog: ScheduledFuture<*>? = null
        var socket: WebSocket? = null
        var started = false
        var opened = false
        var broadcasting = false
        var lastSentAt: Long? = null
        val messages = ArrayDeque<String>()
    }

    private val destination = config.backend.newBuilder()
        .encodedPath("/location/ws").query(null).fragment(null).build()
    private val client = OkHttpClient.Builder()
        .connectionSpecs(listOf(skatersTlsConnectionSpec))
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .authenticator(Authenticator.NONE)
        .proxyAuthenticator(Authenticator.NONE)
        .cookieJar(CookieJar.NO_COOKIES)
        .proxy(Proxy.NO_PROXY)
        .connectTimeout(10, TimeUnit.SECONDS)
        .callTimeout(15, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .writeTimeout(10, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val watchdogExecutor = ScheduledThreadPoolExecutor(1) { operation ->
        Thread(operation, "skaters-location-watchdog").apply { isDaemon = true }
    }.apply {
        removeOnCancelPolicy = true
        setExecuteExistingDelayedTasksAfterShutdownPolicy(false)
        setContinueExistingPeriodicTasksAfterShutdownPolicy(false)
    }

    private var foreground = false
    private var destroyed = false
    private var current: Connection? = null

    @Synchronized
    fun setForeground(available: Boolean) {
        foreground = available && !destroyed
        if (!foreground) current?.let(::terminateLocked)
    }

    @Synchronized
    fun dispose() {
        destroyed = true
        foreground = false
        current?.let(::terminateLocked)
        watchdogExecutor.shutdownNow()
    }

    private fun terminateLocked(connection: Connection) {
        if (current === connection) current = null
        connection.watchdog?.cancel(false)
        connection.watchdog = null
        connection.opened = false
        connection.broadcasting = false
        connection.messages.clear()
        val socket = connection.socket
        connection.socket = null
        socket?.cancel()
    }

    private fun openingExpired(connection: Connection): Boolean =
        !connection.opened && SystemClock.elapsedRealtime() - connection.reservedAt >= MAX_OPEN_AGE_MS

    private fun expired(connection: Connection): Boolean = if (connection.opened) {
        SystemClock.elapsedRealtime() - connection.lastPollAt >= POLL_LEASE_MS
    } else openingExpired(connection)

    private fun currentConnectionLocked(id: String): Connection? {
        val connection = current?.takeIf { it.id == id } ?: return null
        if (expired(connection)) {
            terminateLocked(connection)
            return null
        }
        return connection
    }

    private fun startWatchdogLocked(connection: Connection) {
        connection.watchdog = watchdogExecutor.scheduleWithFixedDelay({
            synchronized(this) {
                if (current === connection && expired(connection)) terminateLocked(connection)
            }
        }, 1, 1, TimeUnit.SECONDS)
    }

    /** Reserve synchronously before dispatching authentication work. */
    @Synchronized
    fun reserve(id: String) {
        require(UUID.fromString(id).toString() == id)
        current?.takeIf(::expired)?.let(::terminateLocked)
        check(foreground && !destroyed && current == null) { "Location connection unavailable" }
        val connection = Connection(id)
        current = connection
        try {
            startWatchdogLocked(connection)
        } catch (error: Exception) {
            terminateLocked(connection)
            throw error
        }
    }

    /** Called on the session worker. Never hold this monitor across session verification. */
    fun open(id: String, binding: String, sessions: SessionCoordinator) {
        require(validHex(binding, 64))
        val connection = synchronized(this) {
            val reserved = current ?: error("Location connection cancelled")
            if (openingExpired(reserved)) terminateLocked(reserved)
            check(current === reserved && reserved.id == id && !reserved.started && foreground && !destroyed) { "Location connection unavailable" }
            reserved.started = true
            reserved
        }
        try {
            sessions.openLocationConnection(binding, {
                synchronized(this) { terminateLocked(connection) }
            }) { cookie ->
                synchronized(this) {
                    check(current === connection && foreground && !destroyed && !openingExpired(connection))
                    check(destination.isHttps && destination.host == config.backend.host &&
                        destination.port == config.backend.port && destination.username.isEmpty() &&
                        destination.password.isEmpty())
                    val request = Request.Builder().url(destination)
                        .header("Origin", config.canonicalOrigin)
                        .header("Cookie", cookie)
                        .header("Sec-WebSocket-Protocol", "$PROTOCOL, skaters.session.$binding")
                        .header("Cache-Control", "no-store")
                        .build()
                    connection.socket = client.newWebSocket(request, listener(connection))
                }
            }
        } catch (error: Exception) {
            synchronized(this) { terminateLocked(connection) }
            throw error
        }
    }

    private fun listener(connection: Connection) = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            synchronized(this@LocationSocketManager) {
                if (current !== connection || !foreground || destroyed || openingExpired(connection) ||
                    response.code != 101 || response.priorResponse != null ||
                    response.request.url != destination ||
                    response.headers.values("Sec-WebSocket-Protocol") != listOf(PROTOCOL) ||
                    response.headers.values("Set-Cookie").isNotEmpty()) {
                    terminateLocked(connection)
                    webSocket.cancel()
                    return
                }
                connection.lastPollAt = SystemClock.elapsedRealtime()
                connection.opened = true
            }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            synchronized(this@LocationSocketManager) {
                if (current !== connection || !connection.opened || !foreground) return
                if (expired(connection) || text.isEmpty() || text.length > MAX_MESSAGE_BYTES || text.toByteArray(Charsets.UTF_8).size > MAX_MESSAGE_BYTES ||
                    connection.messages.size >= MAX_PENDING_MESSAGES) {
                    terminateLocked(connection)
                    return
                }
                connection.messages.addLast(text)
            }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            synchronized(this@LocationSocketManager) { terminateLocked(connection) }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            synchronized(this@LocationSocketManager) { terminateLocked(connection) }
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            synchronized(this@LocationSocketManager) { terminateLocked(connection) }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            synchronized(this@LocationSocketManager) { terminateLocked(connection) }
        }
    }

    @Synchronized
    fun poll(id: String): Snapshot {
        val connection = currentConnectionLocked(id) ?: return Snapshot("closed", emptyList())
        if (!connection.opened) return Snapshot("connecting", emptyList())
        connection.lastPollAt = SystemClock.elapsedRealtime()
        val messages = connection.messages.toList()
        connection.messages.clear()
        return Snapshot("open", messages)
    }

    @Synchronized
    fun setBroadcasting(id: String, enabled: Boolean): Boolean {
        val connection = currentConnectionLocked(id) ?: return false
        if (!foreground || !connection.opened) return false
        connection.broadcasting = enabled
        return true
    }

    @Synchronized
    fun sendPosition(id: String, latitude: Double, longitude: Double): Boolean {
        require(latitude.isFinite() && longitude.isFinite() && latitude in -90.0..90.0 && longitude in -180.0..180.0)
        val connection = currentConnectionLocked(id) ?: return false
        if (!foreground || !connection.opened || !connection.broadcasting) return false
        val socket = connection.socket ?: return false
        val now = SystemClock.elapsedRealtime()
        if (socket.queueSize() != 0L || connection.lastSentAt?.let { now - it < MIN_SEND_INTERVAL_MS } == true) return false
        val payload = JSONObject()
            .put("latitude", round(latitude * 1000) / 1000)
            .put("longitude", round(longitude * 1000) / 1000)
            .toString()
        if (!socket.send(payload)) {
            terminateLocked(connection)
            return false
        }
        connection.lastSentAt = now
        return true
    }

    @Synchronized
    fun close(id: String) {
        current?.takeIf { it.id == id }?.let(::terminateLocked)
    }
}
