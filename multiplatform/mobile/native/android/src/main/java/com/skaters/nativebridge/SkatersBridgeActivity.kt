package com.skaters.nativebridge

import android.os.Bundle
import com.getcapacitor.BridgeActivity

/** Application host. Register trusted native plugins before loading web assets. */
open class SkatersBridgeActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(SkatersNativePlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
