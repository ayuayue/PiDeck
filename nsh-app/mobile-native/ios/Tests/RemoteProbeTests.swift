import XCTest
@testable import PiDeckMobile

final class RemoteProbeTests: XCTestCase {
    private let secure = "https://desk.lab.ts.net:18443"
    private let local = "http://192.168.1.20:80"

    func testProbeRejectsAnythingExceptCanonicalOriginsAndRequiresLANConsent() throws {
        XCTAssertNil(RemoteProbe(origin: local, includeLAN: false))
        for raw in [secure + "/#pair=12345678", secure + "?pair=12345678", secure + "/", " " + secure,
                    secure.uppercased(), secure + "/icon.svg", "https://desk.lab.ts.net:443",
                    "https://user@desk.lab.ts.net:18443", "https://desk.lab.ts.net.example:18443",
                    "http://127.0.0.1:80", "http://192.168.01.20:80", "http://example.test:80"] {
            XCTAssertNil(RemoteProbe(origin: raw, includeLAN: true), raw)
        }
        for origin in [secure, local] {
            let probe = try XCTUnwrap(RemoteProbe(origin: origin, includeLAN: origin == local))
            let request = probe.request
            XCTAssertEqual(request.url?.absoluteString, origin + "/icon.svg")
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertNil(request.httpBody)
            XCTAssertNil(request.httpBodyStream)
            XCTAssertFalse(request.httpShouldHandleCookies)
            XCTAssertTrue(request.allHTTPHeaderFields?.isEmpty ?? true)
            XCTAssertEqual(request.cachePolicy, .reloadIgnoringLocalCacheData)
            XCTAssertEqual(request.timeoutInterval, 3)
        }
        let config = RemoteProbe.configuration()
        XCTAssertNil(config.httpCookieStorage)
        XCTAssertFalse(config.httpShouldSetCookies)
        XCTAssertNil(config.urlCredentialStorage)
        XCTAssertNil(config.urlCache)
        XCTAssertFalse(config.waitsForConnectivity)
        XCTAssertEqual(config.timeoutIntervalForResource, 3)
    }

    func testOnlineRequiresExactResponseURLStatusAndMarker() throws {
        let probe = try XCTUnwrap(RemoteProbe(origin: secure, includeLAN: false))
        let url = try XCTUnwrap(probe.request.url)
        func result(_ status: Int, _ marker: String?, at address: URL? = nil) throws -> RemoteProbe.Result {
            let fields = marker.map { ["x-pideck-remote": $0] } ?? [:]
            let response = try XCTUnwrap(HTTPURLResponse(url: address ?? url, statusCode: status,
                                                        httpVersion: "HTTP/1.1", headerFields: fields))
            return probe.result(for: response)
        }
        XCTAssertEqual(try result(200, "1"), .online)
        XCTAssertEqual(try result(200, nil), .unverified)
        XCTAssertEqual(try result(200, "11"), .unverified)
        XCTAssertEqual(try result(200, "1, 1"), .unverified)
        XCTAssertEqual(try result(200, "1", at: url.appendingPathComponent("other")), .unverified)
        for status in [204, 301, 302, 307, 308, 401, 500] {
            XCTAssertEqual(try result(status, "1"), .unverified)
        }
    }

    func testRedirectDelegateNeverFollowsEvenSameOrigin() async throws {
        let probe = try XCTUnwrap(RemoteProbe(origin: secure, includeLAN: false))
        let url = try XCTUnwrap(probe.request.url)
        let session = URLSession(configuration: RemoteProbe.configuration())
        defer { session.invalidateAndCancel() }
        let task = session.dataTask(with: probe.request) // Suspended throughout the test.
        let response = try XCTUnwrap(HTTPURLResponse(url: url, statusCode: 302, httpVersion: nil, headerFields: nil))
        let redirect = await ProbeDelegate().urlSession(session, task: task, willPerformHTTPRedirection: response,
                                                       newRequest: probe.request)
        XCTAssertNil(redirect)
    }

    @MainActor func testManualCheckUsesOnlySelectedRecentsAndNeverChangesLastLoadOrPairing() async throws {
        let suite = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set([local, secure + "/#pair=11223344", "http://localhost:80"], forKey: "origins")
        let recent = RecentComputers(defaults: defaults)
        let link = try XCTUnwrap(Connection(secure + "/#pair=00123456"))
        recent.remember(link)
        link.pageLoaded = false
        recent.finished(link)
        XCTAssertTrue(recent.checks.isEmpty)
        XCTAssertTrue(recent.checking.isEmpty)
        var requests: [String] = []
        let job = try XCTUnwrap(recent.refresh(includeLAN: false) { probe in
            requests.append(probe.request.url?.absoluteString ?? "")
            return .online
        })
        XCTAssertNil(recent.refresh(includeLAN: true) { _ in XCTFail("Overlapping check"); return .online })
        await job.value
        recent.rename(secure, to: "Office")
        XCTAssertEqual(recent.names[secure], "Office")
        XCTAssertEqual(requests, [secure + "/icon.svg"])
        XCTAssertEqual(recent.checks[secure]?.result, .online)
        XCTAssertNil(recent.checks[local])
        XCTAssertEqual(recent.lastLoad, [secure: false])
        XCTAssertEqual(link.takeURL().absoluteString, secure + "/#pair=00123456")
        XCTAssertEqual(defaults.stringArray(forKey: "origins"), [secure, local])
        XCTAssertNil(recent.refresh(includeLAN: false) { _ in XCTFail("Cooldown"); return .online })
        XCTAssertTrue(RecentComputers(defaults: defaults).checks.isEmpty)
        recent.remove(secure)
        XCTAssertNil(recent.checks[secure])
    }

    @MainActor func testLANOnlyListCanBeSkippedOrCancelledBeforeFirstRequest() async throws {
        let suite = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set([local], forKey: "origins")
        let recent = RecentComputers(defaults: defaults)
        XCTAssertNil(recent.refresh(includeLAN: false) { _ in XCTFail("No LAN permission"); return .online })
        XCTAssertFalse(recent.coolingDown)
        let job = try XCTUnwrap(recent.refresh(includeLAN: true) { _ in
            XCTFail("Cancelled before dispatch")
            return .online
        })
        XCTAssertEqual(recent.checking, [local])
        recent.cancelRefresh()
        await job.value
        XCTAssertTrue(recent.checks.isEmpty)
        XCTAssertTrue(recent.checking.isEmpty)
        XCTAssertNil(recent.refresh(includeLAN: true) { _ in XCTFail("Cancelled during cooldown"); return .online })
    }

    @MainActor func testRemovalCancelsBatchAndIgnoresLateResultEvenAfterReadding() async throws {
        let suite = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set([local, secure], forKey: "origins")
        let recent = RecentComputers(defaults: defaults)
        let link = try XCTUnwrap(Connection(local))
        var calls = 0
        let job = try XCTUnwrap(recent.refresh(includeLAN: true) { probe in
            calls += 1
            XCTAssertEqual(probe.request.url?.absoluteString, self.local + "/icon.svg")
            recent.remove(self.local)
            recent.remember(link)
            XCTAssertTrue(Task.isCancelled)
            return .unreachable
        })
        await job.value
        XCTAssertEqual(calls, 1)
        XCTAssertTrue(recent.checks.isEmpty)
        XCTAssertTrue(recent.checking.isEmpty)
        XCTAssertTrue(recent.coolingDown)
    }
}
