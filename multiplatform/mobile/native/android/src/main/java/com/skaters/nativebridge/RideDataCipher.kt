package com.skaters.nativebridge

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONArray

/** Dedicated, non-exportable recording key. Never shared with session credentials. */
internal class RideDataCipher private constructor(private val key: SecretKey) {
    companion object {
        private const val ALIAS = "skaters.private-rides.aes256.v1"
        private const val MAX_BYTES = 524288

        fun open(allowCreate: Boolean): RideDataCipher {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            val existing = store.getKey(ALIAS, null)
            if (existing != null) return RideDataCipher(existing as? SecretKey ?: error("Invalid recording key"))
            check(allowCreate && !store.containsAlias(ALIAS)) { "Recording encryption key unavailable" }
            val key = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
                init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setKeySize(256)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setRandomizedEncryptionRequired(true)
                    .build())
            }.generateKey()
            return RideDataCipher(key)
        }
    }

    private fun aad(rideId: String, field: String): ByteArray =
        "skaters-private-ride-v1:$rideId:$field".toByteArray(Charsets.UTF_8)

    fun seal(rideId: String, field: String, value: String): String {
        val plain = value.toByteArray(Charsets.UTF_8)
        check(plain.size <= MAX_BYTES && !value.contains('\u0000')) { "Invalid private recording data" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        check(cipher.iv.size == 12) { "Unexpected recording nonce size" }
        cipher.updateAAD(aad(rideId, field))
        return "r1." + Base64.encodeToString(cipher.iv + cipher.doFinal(plain), Base64.NO_WRAP)
    }

    fun open(rideId: String, field: String, token: String): String {
        check(token.startsWith("r1.") && token.length <= 700000) { "Invalid private recording ciphertext" }
        val encoded = token.substring(3)
        val bytes = Base64.decode(encoded, Base64.NO_WRAP)
        check(bytes.size in 28..MAX_BYTES + 28 && Base64.encodeToString(bytes, Base64.NO_WRAP) == encoded) { "Invalid private recording ciphertext" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        cipher.updateAAD(aad(rideId, field))
        val plain = cipher.doFinal(bytes, 12, bytes.size - 12)
        val value = plain.toString(Charsets.UTF_8)
        check(value.toByteArray(Charsets.UTF_8).contentEquals(plain) && !value.contains('\u0000')) { "Invalid private recording data" }
        return value
    }

    fun sealPoint(rideId: String, sequence: Int, point: RidePoint): String {
        check(point.isValid()) { "Invalid recording point" }
        val payload = JSONArray().put(point.latitude).put(point.longitude).put(point.accuracy).toString()
        return seal(rideId, "point:$sequence:${point.recordedAt}", payload)
    }

    fun openPoint(rideId: String, sequence: Int, recordedAt: Long, token: String): RidePoint {
        val values = JSONArray(open(rideId, "point:$sequence:$recordedAt", token))
        check(values.length() == 3) { "Invalid recording point" }
        val point = RidePoint(values.getDouble(0), values.getDouble(1), values.getDouble(2), recordedAt)
        check(point.isValid()) { "Invalid recording point" }
        return point
    }
}
