import Combine
import Foundation
import WebKit

/// Validate the original text, before Foundation can repair whitespace, escapes or authority syntax.
final class Connection: Identifiable {
    let origin: String
    let requiresConfirmation: Bool
    var pageLoaded: Bool?
    private let root: URL
    private var initialURL: URL?

    init?(_ raw: String) {
        let raw = raw.trimmingCharacters(in: .whitespaces)
        guard raw.utf8.count <= 282, raw.utf8.allSatisfy({ (33...126).contains($0) }) else { return nil }
        let parts = raw.components(separatedBy: "/#pair=")
        guard parts.count == 1 || (parts.count == 2 && Self.isCode(parts[1])) else { return nil }
        var base = parts[0].lowercased()
        if parts.count == 1 && base.hasSuffix("/") { base.removeLast() }
        let fields = base.components(separatedBy: ":")
        guard fields.count == 3, fields[1].hasPrefix("//") else { return nil }
        let host = String(fields[1].dropFirst(2))
        let labels = host.components(separatedBy: ".")
        switch fields[0] {
        case "https":
            guard fields[2] == "18443", host.count <= 253, labels.count >= 4, host.hasSuffix(".ts.net"),
                  labels.dropLast(2).allSatisfy(Self.isLabel) else { return nil }
            requiresConfirmation = false
        case "http":
            guard labels.count == 4, let port = UInt16(fields[2]), port > 0, String(port) == fields[2],
                  Self.isPrivateIPv4(labels) else { return nil }
            requiresConfirmation = true
        default:
            return nil
        }
        guard let root = URL(string: base + "/") else { return nil }
        self.root = root
        origin = base
        if parts.count == 2 { initialURL = URL(string: base + "/#pair=" + parts[1]) }
    }

    private static func isCode(_ code: String) -> Bool {
        code.utf8.count == 8 && code.utf8.allSatisfy { (48...57).contains($0) }
    }

    private static func isLabel(_ label: String) -> Bool {
        (1...63).contains(label.count) && label.first != "-" && label.last != "-" &&
            label.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" }
    }

    private static func isPrivateIPv4(_ labels: [String]) -> Bool {
        let bytes = labels.compactMap { UInt8($0) }
        guard bytes.map({ String($0) }) == labels else { return false }
        return bytes[0] == 10 || (bytes[0] == 172 && (16...31).contains(bytes[1])) ||
            (bytes[0] == 192 && bytes[1] == 168)
    }

    /// Reloads must never replay a scanned code, even if the first navigation failed.
    func takeURL() -> URL {
        defer { initialURL = nil }
        return initialURL ?? root
    }

    /// The mobile app is a single document. WebKit may omit the default HTTP port.
    func permits(_ url: URL?) -> Bool {
        guard let url else { return false }
        let parts = url.absoluteString.components(separatedBy: "#pair=")
        guard parts.count == 1 || (parts.count == 2 && Self.isCode(parts[1])) else { return false }
        let base = parts[0]
        if base == root.absoluteString || (parts.count == 1 && base == origin) { return true }
        guard requiresConfirmation, root.port == 80 else { return false }
        let standard = String(origin.dropLast(3))
        return base == standard + "/" || (parts.count == 1 && base == standard)
    }
}

/// Cookies are host-wide. Keep separate stores even for two computers on different ports of one IP.
final class RecentComputers: ObservableObject {
    @Published private(set) var origins: [String]
    @Published private(set) var lastLoad: [String: Bool] = [:]
    private let defaults: UserDefaults
    private var sessions: [String: WKWebsiteDataStore] = [:]
    private static let capacity = 10

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        var clean: [String] = []
        for raw in defaults.stringArray(forKey: "origins") ?? [] {
            guard Connection(raw)?.origin == raw, !clean.contains(raw) else { continue }
            clean.append(raw)
            if clean.count == Self.capacity { break }
        }
        origins = clean
        defaults.set(clean, forKey: "origins")
    }

    func remember(_ link: Connection) {
        let others = origins.filter { $0 != link.origin }
        origins = [link.origin] + Array(others.prefix(Self.capacity - 1))
        for dropped in others.dropFirst(Self.capacity - 1) { discardStore(dropped) }
        defaults.set(origins, forKey: "origins")
    }

    @MainActor func store(for link: Connection) -> WKWebsiteDataStore {
        if let store = sessions[link.origin] { return store }
        let store: WKWebsiteDataStore
        if #available(iOS 17.0, *), !link.requiresConfirmation {
            let key = "profile:" + link.origin
            let id = defaults.string(forKey: key).flatMap(UUID.init(uuidString:)) ?? UUID()
            defaults.set(id.uuidString, forKey: key)
            store = WKWebsiteDataStore(forIdentifier: id)
        } else {
            store = WKWebsiteDataStore.nonPersistent()
        }
        sessions[link.origin] = store
        return store
    }

    func finished(_ link: Connection) {
        if let loaded = link.pageLoaded, origins.contains(link.origin) { lastLoad[link.origin] = loaded }
    }

    private func discardStore(_ origin: String) {
        lastLoad[origin] = nil
        sessions[origin] = nil
        let key = "profile:" + origin
        guard #available(iOS 17.0, *), let raw = defaults.string(forKey: key), let id = UUID(uuidString: raw) else { return }
        defaults.removeObject(forKey: key)
        // A new connection must never reuse this store, even while WebKit finishes releasing the old view.
        Task { @MainActor in try? await WKWebsiteDataStore.remove(forIdentifier: id) }
    }

    func remove(_ origin: String) {
        discardStore(origin)
        origins.removeAll { $0 == origin }
        defaults.set(origins, forKey: "origins")
    }
}
