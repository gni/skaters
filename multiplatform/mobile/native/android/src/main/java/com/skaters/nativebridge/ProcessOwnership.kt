package com.skaters.nativebridge

import android.content.Context
import java.io.Closeable
import java.io.File
import java.nio.channels.FileChannel
import java.nio.channels.FileLock
import java.nio.file.StandardOpenOption

internal class ProcessOwnership private constructor(
    private val channel: FileChannel,
    private val lock: FileLock,
) : Closeable {
    companion object {
        fun acquire(context: Context): ProcessOwnership {
            val file = File(context.noBackupFilesDir, "skaters-native-owner.lock")
            val channel = FileChannel.open(file.toPath(), StandardOpenOption.CREATE, StandardOpenOption.WRITE)
            try {
                val lock = channel.tryLock() ?: error("Native session already owned")
                return ProcessOwnership(channel, lock)
            } catch (error: Exception) {
                channel.close()
                throw IllegalStateException("Unable to acquire exclusive native session ownership")
            }
        }
    }

    fun isHeld(): Boolean = channel.isOpen && lock.isValid

    @Synchronized
    override fun close() {
        try { if (lock.isValid) lock.release() } finally { channel.close() }
    }
}
