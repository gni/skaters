package com.skaters.nativebridge

import android.os.Looper
import okhttp3.Call
import java.io.FileOutputStream
import java.io.InterruptedIOException
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/** One explicit, cancellable transfer. Never reuse a transfer after completion. */
internal class OfflineMapDownload(private val config: NativeConfig) {
    private val started = AtomicBoolean(false)
    private val cancelled = AtomicBoolean(false)
    private val activeCall = AtomicReference<Call?>(null)
    private val client = restrictedHttpClient(300)

    fun cancel() {
        cancelled.set(true)
        activeCall.get()?.cancel()
    }

    fun checkCancelled() {
        if (cancelled.get()) throw InterruptedIOException("Offline map download cancelled")
    }

    /**
     * The package manager owns the exclusive empty staging file, quota reservation,
     * stream closure and failure cleanup. This method never publishes a package.
     * Package metadata must come from a validated native catalog.
     */
    fun download(packageInfo: OfflineMapPackage, output: FileOutputStream, networkPolicy: OfflineMapNetworkPolicy, onProgress: (Long, Long) -> Unit) {
        check(Looper.myLooper() != Looper.getMainLooper()) { "Offline map worker required" }
        check(started.compareAndSet(false, true)) { "Offline map transfer already used" }
        check(output.channel.position() == 0L && output.channel.size() == 0L) { "Invalid staging file" }
        checkCancelled()
        networkPolicy.check()
        val identity = packageInfo.identity
        val destination = config.backend.newBuilder().encodedPath(packageInfo.downloadPath).build()
        check(destination.isHttps && destination.host == config.backend.host && destination.port == config.backend.port &&
            destination.username.isEmpty() && destination.password.isEmpty() && destination.query == null && destination.fragment == null)
        val request = guardedRequest().url(destination)
            .header("Accept", "application/octet-stream")
            .header("Accept-Encoding", "identity")
            .header("Cache-Control", "no-store")
            .get().build()
        val call = client.newCall(request)
        activeCall.set(call)
        try {
            checkCancelled()
            networkPolicy.check()
            call.execute().use { response ->
                networkPolicy.check()
                require(response.code == 200) { "Offline map download unavailable" }
                val types = response.headers.values("Content-Type")
                require(types.size == 1 && types[0].substringBefore(';').trim().equals("application/octet-stream", ignoreCase = true)) {
                    "Invalid offline map response format"
                }
                val encodings = response.headers.values("Content-Encoding")
                require(encodings.isEmpty() || (encodings.size == 1 && encodings[0].equals("identity", ignoreCase = true))) {
                    "Unsupported offline map encoding"
                }
                val body = checkNotNull(response.body)
                val declaredLength = body.contentLength()
                require(declaredLength == -1L || declaredLength == identity.sizeBytes) { "Offline map size mismatch" }
                val digest = MessageDigest.getInstance("SHA-256")
                val buffer = ByteArray(64 * 1024)
                var received = 0L
                var reported = 0L
                onProgress(0, identity.sizeBytes)
                body.byteStream().use { input ->
                    while (true) {
                        checkCancelled()
                        networkPolicy.check()
                        val count = input.read(buffer)
                        if (count < 0) break
                        check(count > 0 && count.toLong() <= identity.sizeBytes - received) { "Offline map size mismatch" }
                        checkCancelled()
                        networkPolicy.check()
                        output.write(buffer, 0, count)
                        digest.update(buffer, 0, count)
                        received += count
                        if (received - reported >= 256 * 1024 || received == identity.sizeBytes) {
                            reported = received
                            onProgress(received, identity.sizeBytes)
                        }
                    }
                }
                checkCancelled()
                check(received == identity.sizeBytes) { "Incomplete offline map download" }
                val hash = digest.digest().joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
                check(hash == identity.sha256) { "Offline map integrity verification failed" }
                output.flush()
                output.fd.sync()
                check(output.channel.size() == identity.sizeBytes) { "Offline map staging size mismatch" }
                checkCancelled()
            }
        } finally {
            activeCall.compareAndSet(call, null)
        }
    }
}
