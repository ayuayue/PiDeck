import XCTest
import WebKit
@testable import PiDeckMobile

final class ConnectionTests: XCTestCase {
    private let secure = "https://desk-2.lab.ts.net:18443"

    func testPairingIsUsedOnlyForTheFirstLoad() throws {
        let link = try XCTUnwrap(Connection(secure + "/#pair=00123456"))
        XCTAssertFalse(link.requiresConfirmation)
        XCTAssertEqual(link.origin, secure)
        XCTAssertEqual(link.takeURL().absoluteString, secure + "/#pair=00123456")
        XCTAssertEqual(link.takeURL().absoluteString, secure + "/")
        XCTAssertEqual(Connection("https://A.B.ts.net:18443")?.origin, "https://a.b.ts.net:18443")
        XCTAssertEqual(Connection(" https://extra.x.y.ts.net:18443/ ")?.origin, "https://extra.x.y.ts.net:18443")
        let maxHost = String(repeating: String(repeating: "a", count: 60) + ".", count: 4) + "xx.ts.net"
        XCTAssertNotNil(Connection("https://" + maxHost + ":18443/#pair=12345678"))
        XCTAssertNil(Connection("https://a" + maxHost + ":18443"))
    }

    func testPrivateRangesAndExplicitPorts() throws {
        for address in ["10.0.0.0:1", "172.16.0.1:80", "172.31.255.255:65535", "192.168.1.1:8080"] {
            let link = try XCTUnwrap(Connection("http://" + address + "/#pair=00000000"))
            XCTAssertTrue(link.requiresConfirmation)
            XCTAssertTrue(link.permits(link.takeURL()))
            XCTAssertTrue(try XCTUnwrap(Connection(link.origin)).requiresConfirmation)
        }
        for host in ["127.0.0.1", "0.0.0.0", "169.254.1.1", "172.15.255.255", "172.32.0.0", "192.169.0.1",
                     "100.64.0.1", "8.8.8.8", "10.1.2", "10.1.1.256", "10.00.1.2", "10.1.+1.2", "10.1..2",
                     "[::1]", "localhost", "167772161", "10.1.2.3.example", "a.b.ts.net"] {
            XCTAssertNil(Connection("http://\(host):8080"), host)
        }
        for port in ["", "0", "01", "65536", "-1", "+80", "１２", "8000:", "999999999999999999999"] {
            XCTAssertNil(Connection("http://192.168.1.2:" + port), port)
        }
    }

    func testRejectsNonCanonicalInputsBeforeURLNormalization() {
        for raw in ["desk.lab.ts.net:18443", "https://a.b.ts.net", "http://10.0.0.1", "https://10.0.0.1:18443",
                    "https://desk.lab.ts.net:443", "https://x.ts.net:18443", "https://extra.x.y.ts.net:18443//",
                    "https://a..ts.net:18443", "https://-a.b.ts.net:18443", "https://a.b-.ts.net:18443",
                    "https://a_b.b.ts.net:18443", "https://a.b.ts.net.evil:18443", "https://é.b.ts.net:18443",
                    "https://" + String(repeating: "a", count: 64) + ".b.ts.net:18443", "https://u:p@a.b.ts.net:18443",
                    "http://@10.1.1.1:80", "http://10.1.1.1:80" + "@10.0.0.1:80", "https://%61.b.ts.net:18443",
                    "https://a. b.ts.net:18443", "https://a.\tb.ts.net:18443", "file:///", "javascript:void(0)"] {
            XCTAssertNil(Connection(raw), raw)
        }
        for suffix in ["//", "/x", "/../", "?", "/?x", "\\", "\n", "#pair=01234567", "/#pair=0123456",
                       "/#pair=012345678", "/#pair=１２３４５６７８", "/#pair=+1234567", "/#pair=12345678#", "/#pair=12345678\n"] {
            XCTAssertNil(Connection(secure + suffix))
            XCTAssertNil(Connection("http://10.1.1.1:80" + suffix))
        }
    }

    func testNavigationRequiresSameRootIncludingPort() throws {
        let link = try XCTUnwrap(Connection(secure))
        XCTAssertTrue(link.permits(URL(string: secure + "/")))
        XCTAssertFalse(link.permits(nil))
        for raw in ["https://other.lab.ts.net:18443/", "https://desk-2.lab.ts.net/", "http://desk-2.lab.ts.net:18443/",
                    "https://user@desk-2.lab.ts.net:18443/", secure + "@evil.test/",
                    secure + "/?x", secure + "/other", secure + "/#x", "about:blank", "data:text/plain,test"] {
            XCTAssertFalse(link.permits(URL(string: raw)), raw)
        }
        let lan = try XCTUnwrap(Connection("http://10.0.0.1:80"))
        XCTAssertTrue(lan.permits(URL(string: "http://10.0.0.1/")))
        XCTAssertFalse(lan.permits(URL(string: "http://10.0.0.1:81/")))
    }

    func testWebSessionsAreEphemeralAndIsolatedByPortAndRemoval() async throws {
        try await MainActor.run {
            let suite = UUID().uuidString
            let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
            defer { defaults.removePersistentDomain(forName: suite) }
            let recent = RecentComputers(defaults: defaults)
            let first = try XCTUnwrap(Connection("http://10.0.0.1:7000"))
            let second = try XCTUnwrap(Connection("http://10.0.0.1:7001"))
            recent.remember(first)
            let session = recent.store(for: first)
            XCTAssertFalse(session.isPersistent)
            recent.remember(second)
            first.pageLoaded = false
            recent.finished(first)
            second.pageLoaded = true
            recent.finished(second)
            XCTAssertEqual(recent.lastLoad, [first.origin: false, second.origin: true])
            XCTAssertTrue(RecentComputers(defaults: defaults).lastLoad.isEmpty)
            XCTAssertTrue(session === recent.store(for: first))
            XCTAssertFalse(session === recent.store(for: second))
            recent.remove(first.origin)
            XCTAssertNil(recent.lastLoad[first.origin])
            recent.remember(first)
            XCTAssertFalse(session === recent.store(for: first))
        }
    }

    @available(iOS 17.0, *)
    func testHTTPSProfileSurvivesRelaunchUntilForgotten() async throws {
        try await MainActor.run {
            let suite = UUID().uuidString
            let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
            defer { defaults.removePersistentDomain(forName: suite) }
            let link = try XCTUnwrap(Connection(secure + "/#pair=12345678"))
            let key = "profile:" + secure
            do {
                let recent = RecentComputers(defaults: defaults)
                recent.remember(link)
                XCTAssertTrue(recent.store(for: link).isPersistent)
            }
            let id = try XCTUnwrap(defaults.string(forKey: key))
            let next = RecentComputers(defaults: defaults)
            XCTAssertTrue(next.store(for: link).isPersistent)
            XCTAssertEqual(defaults.string(forKey: key), id)
            next.remove(secure)
            XCTAssertNil(defaults.string(forKey: key))
            next.remember(link)
            XCTAssertTrue(next.store(for: link).isPersistent)
            XCTAssertNotEqual(defaults.string(forKey: key), id)
            next.remove(secure)
        }
    }

    @MainActor func testNamesStayLocalToSavedOriginsAndSurviveReordering() async throws {
        let suite = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let recent = RecentComputers(defaults: defaults)
        let first = try XCTUnwrap(Connection("http://10.0.0.1:7000/#pair=00123456"))
        let second = try XCTUnwrap(Connection("http://10.0.0.1:7001"))
        recent.rename(first.origin, to: "Unknown")
        XCTAssertTrue(recent.names.isEmpty)
        recent.remember(first)
        recent.remember(second)
        let session = recent.store(for: first)
        recent.rename(first.origin, to: "  书房  ")
        for invalid in ["00123456", "#pair=00123456", "line\nbreak", String(repeating: "a", count: 33)] {
            recent.rename(first.origin, to: invalid)
        }
        XCTAssertEqual(recent.names, [first.origin: "书房"])
        XCTAssertEqual(recent.origins, [second.origin, first.origin])
        XCTAssertTrue(session === recent.store(for: first))
        XCTAssertFalse(String(describing: defaults.persistentDomain(forName: suite)).contains("00123456"))
        recent.remember(first)
        let next = RecentComputers(defaults: defaults)
        XCTAssertEqual(next.names, [first.origin: "书房"])
        next.rename(first.origin, to: "Office")
        XCTAssertEqual(next.names[first.origin], "Office")
        next.rename(first.origin, to: "  ")
        XCTAssertTrue(RecentComputers(defaults: defaults).names.isEmpty)
        XCTAssertEqual(next.origins, [first.origin, second.origin])
    }

    @MainActor func testNamesAreForgottenOnRemovalAndEviction() async throws {
        let suite = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let recent = RecentComputers(defaults: defaults)
        let link = try XCTUnwrap(Connection(secure))
        recent.remember(link)
        recent.rename(secure, to: "Office")
        recent.remove(secure)
        recent.remember(link)
        XCTAssertTrue(RecentComputers(defaults: defaults).names.isEmpty)
        recent.rename(secure, to: "Office")
        for port in 1...10 {
            let new = try XCTUnwrap(Connection("http://10.0.0.1:\(port)"))
            recent.remember(new)
            recent.rename(new.origin, to: "Desk \(port)")
        }
        XCTAssertNil(recent.names[secure])
        XCTAssertEqual(recent.names.count, 10)
        recent.remember(link)
        let next = RecentComputers(defaults: defaults)
        XCTAssertNil(next.names[secure])
        XCTAssertEqual(next.names.count, 9)
    }

    @MainActor func testRecentsDeduplicateAndPersistOnlyValidatedOrigins() async throws {
        let suite = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set([secure + "/#pair=12345678", "http://example.test"], forKey: "origins")
        let recent = RecentComputers(defaults: defaults)
        XCTAssertTrue(recent.origins.isEmpty)
        let link = try XCTUnwrap(Connection(secure + "/#pair=00123456"))
        recent.remember(link)
        recent.remember(try XCTUnwrap(Connection("http://10.0.0.1:9000")))
        recent.remember(link)
        XCTAssertEqual(defaults.stringArray(forKey: "origins"), [secure, "http://10.0.0.1:9000"])
        recent.remove(secure)
        XCTAssertEqual(RecentComputers(defaults: defaults).origins, ["http://10.0.0.1:9000"])
    }
}
