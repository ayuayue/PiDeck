import XCTest
@testable import PiDeckMobile

final class FileDownloadTests: XCTestCase {
    private let prefix = "pideck-download://save?projectId=p&path="
    private let origin = "https://desk.lab.ts.net:18443"
    private let token = String(repeating: "x", count: 43)

    func testCanonicalLinkAndUnambiguousRelativePath() throws {
        let file = try XCTUnwrap(FileDownload(prefix + "dir%2F%E6%96%87%2B%20%23.txt"))
        XCTAssertEqual(file.name, "文+ #.txt")
        XCTAssertEqual(file.path, "dir/文+ #.txt")
        for value in ["", "..", "a%2F..", "a%2F", "a%2F%2Fb", "%2Fa", "a%5Cb", "a%3Ab", ".GiT%2Fa", "a%00",
                      "a%E2%80%AEb", "%FF", "a&path=b", "a#b", "a&x=1", "a+", String(repeating: "b", count: 256)] {
            XCTAssertNil(FileDownload(prefix + value), value)
        }
        XCTAssertNil(FileDownload("pideck-download://other/save?projectId=p&path=a"))
        XCTAssertNil(FileDownload("pideck-download://save?projectId=&path=a"))
    }

    private func cookie(_ url: URL, _ value: String) throws -> HTTPCookie {
        try XCTUnwrap(HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": value], for: url).first)
    }

    func testRequestUsesOnlyCurrentComputerLoginAndNeverPairingFragment() throws {
        let file = try XCTUnwrap(FileDownload(prefix + "dir%2Fa.txt"))
        for host in [origin, "http://192.168.1.2:4711"] {
            let link = try XCTUnwrap(Connection(host + "/#pair=00000000"))
            let url = try XCTUnwrap(URL(string: host + "/api/download"))
            let name = link.requiresConfirmation ? "pideck-lan" : "__Host-pideck"
            let attrs = link.requiresConfirmation ? "Path=/api/" : "Secure; Path=/"
            let login = name + "=" + token
            let line = login + "; HttpOnly; SameSite=Strict; " + attrs
            let valid = try cookie(url, line)
            let other = try cookie(URL(string: "https://other.lab.ts.net:18443/")!, line)
            let request = try file.request(for: link, cookies: [other, valid])
            XCTAssertEqual(request.url, url)
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertFalse(request.httpShouldHandleCookies)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Cookie"), login)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), host)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
            let body = try JSONDecoder().decode([String: String].self, from: XCTUnwrap(request.httpBody))
            XCTAssertEqual(body, ["projectId": "p", "path": "dir/a.txt"])
            XCTAssertEqual(link.takeURL().fragment, "pair=00000000")
            XCTAssertThrowsError(try file.request(for: link, cookies: [other]))
            XCTAssertThrowsError(try file.request(for: link, cookies: [valid, valid]))
            let script = try cookie(url, login + "; " + attrs)
            XCTAssertThrowsError(try file.request(for: link, cookies: [script]))
        }
    }

    func testRejectsRedirectsDenialsAndForeignResponse() throws {
        let url = try XCTUnwrap(URL(string: origin + "/api/download"))
        let request = URLRequest(url: url)
        func check(_ code: Int, _ address: URL, _ type: String = "application/json") throws {
            let http = try XCTUnwrap(HTTPURLResponse(url: address, statusCode: code, httpVersion: nil,
                                                     headerFields: ["Content-Type": type]))
            try FileDownload.validate(http, for: request)
        }
        try check(200, url)
        for code in [204, 301, 302, 307, 308, 401, 403, 413, 503] { XCTAssertThrowsError(try check(code, url)) }
        XCTAssertThrowsError(try check(200, url.appendingPathComponent("other")))
        XCTAssertThrowsError(try check(200, url, "text/html"))
    }

    func testBoundedBase64AndExactName() throws {
        let file = try XCTUnwrap(FileDownload(prefix + "a.txt"))
        func payload(_ encoded: String, name: String = "a.txt") throws -> Data {
            try JSONEncoder().encode(["name": name, "mime": "application/octet-stream", "data": encoded])
        }
        XCTAssertEqual(try file.decode(payload("")), Data())
        XCTAssertThrowsError(try file.decode(payload("????")))
        XCTAssertThrowsError(try file.decode(payload("AA==", name: "../a.txt")))
        let exact = Data(repeating: 0, count: FileDownload.limit)
        XCTAssertEqual(try file.decode(payload(exact.base64EncodedString())), exact)
        XCTAssertThrowsError(try file.decode(payload((exact + Data([0])).base64EncodedString())))
        XCTAssertThrowsError(try file.decode(Data(count: FileDownload.maxResponse + 1)))
    }
}
