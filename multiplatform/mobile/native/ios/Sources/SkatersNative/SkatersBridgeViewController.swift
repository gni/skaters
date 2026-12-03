import UIKit
import Capacitor

/// Application host for the bundled Skaters frontend and restricted native bridge.
@objc(SkatersBridgeViewController)
public final class SkatersBridgeViewController: CAPBridgeViewController {
    public override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(SkatersNativePlugin())
    }
}
