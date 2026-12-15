import Foundation
import Capacitor
import UIKit

/**
 * iOS side of the update bridge.
 *
 * Apple offers no supported in-app install path, so this plugin deliberately refuses to install
 * anything: it reports the installed version and can open an App Store/TestFlight listing that
 * the web layer has already validated against the trusted HTTPS host list. Updates arrive the
 * normal, reviewable way - through the store.
 */
@objc(AppUpdaterPlugin)
public class AppUpdaterPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AppUpdaterPlugin"
    public let jsName = "AppUpdater"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "downloadAndInstall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openStore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openInstallSettings", returnType: CAPPluginReturnPromise),
    ]

    @objc func getInfo(_ call: CAPPluginCall) {
        let bundle = Bundle.main
        let versionName = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        call.resolve([
            "platform": "ios",
            "appId": bundle.bundleIdentifier ?? "",
            "versionName": versionName,
            "versionCode": Self.buildNumber(bundle),
        ])
    }

    @objc func downloadAndInstall(_ call: CAPPluginCall) {
        call.reject(
            "iOS updates are delivered through the App Store or TestFlight",
            "unsupported-platform"
        )
    }

    @objc func openInstallSettings(_ call: CAPPluginCall) {
        call.reject("iOS has no in-app install permission", "unsupported-platform")
    }

    @objc func openStore(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"),
              let route = call.getString("route"),
              let url = URL(string: raw),
              url.scheme?.lowercased() == "https",
              url.user == nil,
              url.password == nil,
              url.port == nil || url.port == 443,
              let host = url.host?.lowercased(),
              Self.isAllowedStoreHost(host, route: route)
        else {
            call.reject("Refusing to open an untrusted store URL", "store-url")
            return
        }

        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:]) { opened in
                if opened {
                    call.resolve(["opened": true])
                } else {
                    call.reject("Could not open the App Store", "store-open-failed")
                }
            }
        }
    }

    private static func buildNumber(_ bundle: Bundle) -> Int {
        let raw = bundle.object(forInfoDictionaryKey: "CFBundleVersion")
        if let number = raw as? NSNumber {
            return number.intValue
        }
        if let text = raw as? String {
            return Int(text) ?? 0
        }
        return 0
    }

    /// The manifest has already chosen a route; the native side must not let a compromised web
    /// layer turn it into a generic browser open. Accept only the exact Apple hosts per route.
    private static func isAllowedStoreHost(_ host: String, route: String) -> Bool {
        switch route {
        case "app-store":
            return host == "apps.apple.com" || host == "itunes.apple.com"
        case "test-flight":
            return host == "testflight.apple.com"
        default:
            return false
        }
    }
}
