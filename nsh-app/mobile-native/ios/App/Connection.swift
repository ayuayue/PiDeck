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
@MainActor final class RecentComputers: ObservableObject {
    struct Check {
        let result: RemoteProbe.Result
        let date: Date
    }

    @Published private(set) var origins: [String]
    @Published private(set) var names: [String: String]
    @Published private(set) var lastLoad: [String: Bool] = [:]
    @Published private(set) var checks: [String: Check] = [:]
    @Published private(set) var checking: Set<String> = []
    @Published private(set) var coolingDown = false
    private var refreshTask: Task<Void, Never>?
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
        let saved = defaults.dictionary(forKey: "names") ?? [:]
        var restored: [String: String] = [:]
        for origin in clean {
            if let raw = saved[origin] as? String, let name = Self.cleanName(raw), !name.isEmpty {
                restored[origin] = name
            }
        }
        names = restored
        defaults.set(restored, forKey: "names")
    }

    /// Reject accidental pairing data before writing any display name to preferences.
    static func cleanName(_ raw: String) -> String? {
        let name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard name.unicodeScalars.count <= 32, !name.contains("#pair="),
              !(name.utf8.count == 8 && name.utf8.allSatisfy { (48...57).contains($0) }),
              !name.unicodeScalars.contains(where: { $0.properties.generalCategory == .control || CharacterSet.newlines.contains($0) })
        else { return nil }
        return name
    }

    func rename(_ origin: String, to raw: String) {
        guard origins.contains(origin), let name = Self.cleanName(raw) else { return }
        names[origin] = name.isEmpty ? nil : name
        defaults.set(names, forKey: "names")
    }

    /// Only an explicit user action starts a batch. Recheck membership before every serial request.
    @discardableResult
    func refresh(includeLAN: Bool, probe: @escaping @MainActor (RemoteProbe) async -> RemoteProbe.Result = { await $0.run() })
        -> Task<Void, Never>? {
        guard refreshTask == nil, !coolingDown else { return nil }
        let selected = origins.filter { RemoteProbe(origin: $0, includeLAN: includeLAN) != nil }
        guard !selected.isEmpty else { return nil }
        checking = Set(selected)
        coolingDown = true
        // Cancelling the network batch must not bypass the rate limit.
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            self?.coolingDown = false
        }
        let job = Task { [weak self] in
            for origin in selected {
                guard !Task.isCancelled, let self, self.origins.contains(origin),
                      let target = RemoteProbe(origin: origin, includeLAN: includeLAN) else { break }
                let result = await probe(target)
                guard !Task.isCancelled, self.origins.contains(origin) else { return }
                self.checks[origin] = Check(result: result, date: Date())
                self.checking.remove(origin)
            }
            // A cancelled batch may finish after its replacement has started.
            guard !Task.isCancelled else { return }
            self?.checking.removeAll()
            self?.refreshTask = nil
        }
        refreshTask = job
        return job
    }

    func cancelRefresh() {
        refreshTask?.cancel()
        refreshTask = nil
        checking.removeAll()
    }

    func remember(_ link: Connection) {
        cancelRefresh()
        let others = origins.filter { $0 != link.origin }
        origins = [link.origin] + Array(others.prefix(Self.capacity - 1))
        for dropped in others.dropFirst(Self.capacity - 1) { discardStore(dropped) }
        defaults.set(origins, forKey: "origins")
    }

    func store(for link: Connection) -> WKWebsiteDataStore {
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
        if names.removeValue(forKey: origin) != nil { defaults.set(names, forKey: "names") }
        checks[origin] = nil
        lastLoad[origin] = nil
        sessions[origin] = nil
        let key = "profile:" + origin
        guard #available(iOS 17.0, *), let raw = defaults.string(forKey: key), let id = UUID(uuidString: raw) else { return }
        defaults.removeObject(forKey: key)
        // A new connection must never reuse this store, even while WebKit finishes releasing the old view.
        Task { @MainActor in try? await WKWebsiteDataStore.remove(forIdentifier: id) }
    }

    func remove(_ origin: String) {
        cancelRefresh()
        discardStore(origin)
        origins.removeAll { $0 == origin }
        defaults.set(origins, forKey: "origins")
    }
}
