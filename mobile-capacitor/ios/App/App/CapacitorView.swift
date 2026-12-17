import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        PiDeckBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

/// Registers plugins that live in this target rather than in a pod. `cap sync` only lists
/// pod-provided plugin classes, so the updater has to be registered explicitly.
class PiDeckBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(AppUpdaterPlugin())
        bridge?.registerPluginInstance(LanHttpPlugin())
    }
}
