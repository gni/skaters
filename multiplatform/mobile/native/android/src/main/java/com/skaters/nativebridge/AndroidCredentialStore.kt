package com.skaters.nativebridge

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.NoSuchFileException
import java.nio.file.StandardCopyOption
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal interface CredentialStore {
    fun load(): String?
    fun replace(record: String)
    fun clear()
}

/** Requires exclusive native process ownership. Never call on the UI thread. */
internal class AndroidCredentialStore(context: Context, origin: String, cookieName: String) : CredentialStore {
    private val scope = "$origin|$cookieName"
    private val aad = "skaters-native-session-v1|$scope".toByteArray(Charsets.UTF_8)
    private val identifier = MessageDigest.getInstance("SHA-256").digest(aad)
        .joinToString("") { "%02x".format(it.toInt() and 0xff) }
    private val alias = "skaters_session_v1_$identifier"
    private val directory = File(context.noBackupFilesDir, "native-sessions")
    private val file = File(directory, "$identifier.enc")

    init {
        CookieNames(cookieName)
        require(origin.startsWith("https://") && scope.length <= 512 && scope.all { it.code in 33..126 }) {
            "Invalid native credential scope"
        }
        check(directory.isDirectory || directory.mkdirs()) { "Secure session directory unavailable" }
    }

    private fun key(create: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = store.getKey(alias, null)
        if (existing != null) return existing as? SecretKey ?: error("Invalid secure storage key")
        check(create && !store.containsAlias(alias)) { "Secure storage key unavailable" }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .setUserAuthenticationRequired(false)
                .build())
        }.generateKey()
    }

    private fun encrypt(plain: ByteArray, key: SecretKey): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(aad)
        val iv = cipher.iv
        check(iv.size == 12) { "Invalid encryption parameters" }
        return byteArrayOf(1) + iv + cipher.doFinal(plain)
    }

    private fun decrypt(encoded: ByteArray, key: SecretKey): ByteArray {
        require(encoded.size in 29..541 && encoded[0] == 1.toByte()) { "Invalid encrypted session record" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, encoded.copyOfRange(1, 13)))
        cipher.updateAAD(aad)
        return cipher.doFinal(encoded, 13, encoded.size - 13)
    }

    private fun readEncoded(): ByteArray? {
        val input = try { Files.newInputStream(file.toPath()) } catch (_: NoSuchFileException) { return null }
        return input.use {
            val buffer = ByteArray(542)
            var size = 0
            while (size < buffer.size) {
                val count = it.read(buffer, size, buffer.size - size)
                if (count < 0) break
                size += count
            }
            require(size in 29..541) { "Invalid encrypted session size" }
            buffer.copyOf(size)
        }
    }

    @Synchronized
    fun verifyAvailable() {
        val existing = readEncoded()
        val secretKey = key(create = existing == null)
        if (existing != null) decrypt(existing, secretKey).fill(0)
        val probe = byteArrayOf(1, 2, 3)
        val restored = decrypt(encrypt(probe, secretKey), secretKey)
        try { check(restored.contentEquals(probe)) { "Secure storage verification failed" } }
        finally { restored.fill(0) }
    }

    @Synchronized
    override fun load(): String? {
        val encoded = readEncoded() ?: return null
        val plain = decrypt(encoded, key(create = false))
        try {
            require(plain.size <= 512 && plain.all { it.toInt() in 0..127 }) { "Invalid stored session" }
            if (plain.isEmpty()) return null
            return plain.toString(Charsets.US_ASCII)
        } finally { plain.fill(0) }
    }

    private fun syncDirectory() {
        val descriptor = Os.open(directory.absolutePath, OsConstants.O_RDONLY or OsConstants.O_DIRECTORY, 0)
        try { Os.fsync(descriptor) } finally { Os.close(descriptor) }
    }

    private fun writeRecord(record: String) {
        require(record.length <= 512 && record.all { it.code <= 127 }) { "Invalid session record" }
        val existing = readEncoded()
        val secretKey = key(create = existing == null)
        val plain = record.toByteArray(Charsets.US_ASCII)
        val encoded = try { encrypt(plain, secretKey) } finally { plain.fill(0) }
        val temporary = Files.createTempFile(directory.toPath(), "session-", ".tmp")
        try {
            FileOutputStream(temporary.toFile()).use { output ->
                output.write(encoded)
                output.flush()
                output.fd.sync()
            }
            Files.move(temporary, file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            syncDirectory()
            check(readEncoded()?.contentEquals(encoded) == true) { "Secure session write verification failed" }
        } finally { Files.deleteIfExists(temporary) }
    }

    @Synchronized
    override fun replace(record: String) {
        require(record.isNotEmpty()) { "Missing session record" }
        writeRecord(record)
    }

    @Synchronized
    override fun clear() {
        // Atomically replace the previous credential with an encrypted tombstone.
        // A failed invalidation must prevent subsequent credential-changing requests.
        writeRecord("")
    }
}
