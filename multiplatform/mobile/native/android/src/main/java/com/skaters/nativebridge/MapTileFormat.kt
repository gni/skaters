package com.skaters.nativebridge

import java.nio.ByteBuffer

internal object MapTileFormat {
    const val MAX_BYTES = 512 * 1024
    private val signature = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
    private val header = byteArrayOf(0, 0, 0, 13, 73, 72, 68, 82)

    fun validateCoordinates(z: Int, x: Int, y: Int) {
        require(z in 0..19 && x >= 0 && y >= 0 && x < (1 shl z) && y < (1 shl z)) {
            "Invalid map tile coordinates"
        }
    }

    fun tmsRow(z: Int, x: Int, y: Int): Int {
        validateCoordinates(z, x, y)
        return (1 shl z) - 1 - y
    }

    /** Bounded PNG header validation; image decoding remains with the renderer. */
    fun requireValidPng(bytes: ByteArray) {
        require(bytes.size in 33..MAX_BYTES && bytes.copyOfRange(0, 8).contentEquals(signature) &&
            bytes.copyOfRange(8, 16).contentEquals(header)) { "Invalid map tile" }
        val dimensions = ByteBuffer.wrap(bytes, 16, 8)
        require(dimensions.int in 1..512 && dimensions.int in 1..512) { "Invalid map tile dimensions" }
    }
}
