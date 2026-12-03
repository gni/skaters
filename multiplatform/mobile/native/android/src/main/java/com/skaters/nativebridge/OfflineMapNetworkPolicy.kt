package com.skaters.nativebridge

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import java.io.InterruptedIOException

/** Per-transfer policy; never changes the application's default network. */
internal class OfflineMapNetworkPolicy(context: Context, private val allowMetered: Boolean) {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val initialNetwork: Network? = if (allowMetered) null else currentUnmeteredNetwork()

    private fun currentUnmeteredNetwork(): Network {
        val manager = connectivity ?: throw InterruptedIOException("Network cost unavailable")
        val network = manager.activeNetwork ?: throw InterruptedIOException("Network unavailable")
        val capabilities = manager.getNetworkCapabilities(network)
            ?: throw InterruptedIOException("Network cost unavailable")
        if (manager.isActiveNetworkMetered ||
            !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) ||
            !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) ||
            manager.activeNetwork != network) {
            throw InterruptedIOException("Unmetered network required")
        }
        return network
    }

    fun check() {
        if (!allowMetered && currentUnmeteredNetwork() != initialNetwork) {
            throw InterruptedIOException("Download network changed")
        }
    }
}
