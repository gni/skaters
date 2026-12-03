package com.skaters.nativebridge

import okhttp3.Authenticator
import okhttp3.ConnectionSpec
import okhttp3.CookieJar
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.ResponseBody
import okhttp3.TlsVersion
import okio.BufferedSink
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.Proxy
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

private const val MAX_RESPONSE_BYTES = 4 * 1024 * 1024
private val JSON_MEDIA = "application/json".toMediaType()
private val responseHeaders = setOf(
    "content-type", "x-skaters-next-after", "x-skaters-next-before", "x-request-id", "retry-after",
)

private class ExchangeGuard {
    val attempted = AtomicBoolean(false)
}

private class OneShotJsonBody(private val bytes: ByteArray) : RequestBody() {
    override fun contentType(): MediaType = JSON_MEDIA
    override fun contentLength(): Long = bytes.size.toLong()
    override fun isOneShot(): Boolean = true
    override fun writeTo(sink: BufferedSink) { sink.write(bytes) }
}

internal val skatersTlsConnectionSpec: ConnectionSpec = ConnectionSpec.Builder(ConnectionSpec.MODERN_TLS)
    .tlsVersions(TlsVersion.TLS_1_3)
    .build()

internal fun restrictedHttpClient(timeoutSeconds: Long): OkHttpClient = OkHttpClient.Builder()
    .connectionSpecs(listOf(skatersTlsConnectionSpec))
    .followRedirects(false)
    .followSslRedirects(false)
    .retryOnConnectionFailure(false)
    .authenticator(Authenticator.NONE)
    .proxyAuthenticator(Authenticator.NONE)
    .cookieJar(CookieJar.NO_COOKIES)
    .proxy(Proxy.NO_PROXY)
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(timeoutSeconds, TimeUnit.SECONDS)
    .writeTimeout(timeoutSeconds, TimeUnit.SECONDS)
    .callTimeout(timeoutSeconds, TimeUnit.SECONDS)
    .addNetworkInterceptor { chain ->
        val request = chain.request()
        val guard = request.tag(ExchangeGuard::class.java) ?: throw IOException("Missing exchange guard")
        if (!request.url.isHttps || !guard.attempted.compareAndSet(false, true)) {
            throw IOException("Unexpected network exchange")
        }
        chain.proceed(request)
    }
    .build()

internal fun guardedRequest(): Request.Builder = Request.Builder().tag(ExchangeGuard::class.java, ExchangeGuard())

internal fun readBoundedBody(body: ResponseBody?, limit: Int): ByteArray {
    if (body == null) return ByteArray(0)
    require(body.contentLength() <= limit.toLong()) { "Response exceeds size limit" }
    val output = ByteArrayOutputStream(minOf(limit, 8192))
    body.byteStream().use { input ->
        val buffer = ByteArray(8192)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            require(count <= limit - output.size()) { "Response exceeds size limit" }
            output.write(buffer, 0, count)
        }
    }
    return output.toByteArray()
}

internal fun decodeUtf8(bytes: ByteArray): String = Charsets.UTF_8.newDecoder()
    .onMalformedInput(CodingErrorAction.REPORT)
    .onUnmappableCharacter(CodingErrorAction.REPORT)
    .decode(ByteBuffer.wrap(bytes)).toString()

internal class NativeHttpClient(private val config: NativeConfig) {
    private val client = restrictedHttpClient(30)

    /** Call on the exclusive session worker, never on the UI thread. */
    fun send(session: SessionState, request: NativeRequest): NativeResponse {
        val destination = config.backend.resolve(request.path) ?: error("Invalid API destination")
        require(destination.isHttps && destination.host == config.backend.host &&
            destination.port == config.backend.port && destination.username.isEmpty() &&
            destination.password.isEmpty() && destination.fragment == null &&
            destination.encodedPath == request.path.substringBefore('?')) { "Invalid API destination" }

        val prepared = session.prepare(request, unixNow())
        try {
            val builder = guardedRequest().url(destination).headers(prepared)
                .header("Accept", "application/json")
                .header("Cache-Control", "no-store")
            request.revision?.let { builder.header("X-Skater-Share-Revision", it) }
            val body = if (request.method == "GET" || request.method == "HEAD") null else {
                builder.header("Origin", config.canonicalOrigin)
                    .header("X-Skater-Action", "1")
                    .header("Content-Type", "application/json")
                OneShotJsonBody(request.body?.toByteArray(Charsets.UTF_8) ?: ByteArray(0))
            }
            builder.method(request.method, body)
            return client.newCall(builder.build()).execute().use { response ->
                val status = response.code
                require(status in 200..599 && status !in 300..399) { "Unexpected API response status" }
                val bytes = readBoundedBody(response.body, MAX_RESPONSE_BYTES)
                val text = if (bytes.isEmpty()) null else {
                    val contentTypes = response.headers.values("Content-Type")
                    require(contentTypes.size == 1 && contentTypes.first().substringBefore(';').trim()
                        .equals("application/json", ignoreCase = true)) { "Unexpected API response content type" }
                    decodeUtf8(bytes).also(::validateJson)
                }
                val binding = session.finish(request, status, response.headers, unixNow())
                val safeHeaders = mutableMapOf<String, String>()
                for (name in responseHeaders) {
                    val values = response.headers.values(name)
                    if (values.size == 1 && values.first().length <= 4096) safeHeaders[name] = values.first()
                }
                binding?.let { safeHeaders["x-skater-session"] = it }
                NativeResponse(status, safeHeaders.toMap(), text)
            }
        } catch (error: Exception) {
            session.transportFailed(request)
            throw error
        }
    }
}
