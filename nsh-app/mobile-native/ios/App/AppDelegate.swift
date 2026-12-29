import LocalAuthentication
import SwiftUI
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting scene: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: nil, sessionRole: scene.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

/// A separate opaque window also covers presented sheets, alerts and WebKit's image picker.
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var shield: UIWindow?
    private var challenge: LAContext?
    private var locked = false
    private var active = false

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let app = UIWindow(windowScene: scene)
        app.rootViewController = UIHostingController(rootView: ComputersView())
        window = app
        let cover = UIWindow(windowScene: scene)
        cover.windowLevel = .alert + 1
        cover.rootViewController = UIHostingController(rootView: PrivacyScreen { [weak self] in self?.unlock() })
        shield = cover
        lockIfEnabled()
        cover.makeKeyAndVisible()
    }

    func sceneWillResignActive(_ scene: UIScene) {
        active = false
        window?.isUserInteractionEnabled = false
        window?.accessibilityElementsHidden = true
        shield?.makeKeyAndVisible()
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        lockIfEnabled()
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        active = true
        revealIfAllowed()
    }

    private func lockIfEnabled() {
        challenge?.invalidate()
        challenge = nil
        locked = UserDefaults.standard.bool(forKey: "deviceLock")
    }

    private func revealIfAllowed() {
        guard active, !locked else { return }
        window?.isUserInteractionEnabled = true
        window?.accessibilityElementsHidden = false
        window?.makeKeyAndVisible()
        shield?.isHidden = true
    }

    private func unlock() {
        guard active, locked, challenge == nil else { return }
        let context = LAContext()
        challenge = context
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: String(localized: "unlock.reason")) {
            [weak self] success, _ in
            DispatchQueue.main.async {
                // A result from before a second trip to the background is no longer valid.
                guard let self, self.challenge === context else { return }
                self.challenge = nil
                self.locked = !success
                self.revealIfAllowed()
            }
        }
    }
}

private struct PrivacyScreen: View {
    let unlock: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            Text(verbatim: "PiDeck").font(.headline.monospaced())
            Button(action: unlock) { Label("unlock", systemImage: "lock").frame(minHeight: 44) }
                .tint(.primary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
    }
}
