import Foundation

struct FileDownload: Encodable {
    enum Failure: Error { case denied, tooLarge, invalid }
    static let limit = 8 * 1024 * 1024
    static let maxResponse = (limit + 2) / 3 * 4 + 4096
    private static let prefix = "pideck-download://save?projectId="
    let projectId: String
    let path: String
    var name: String { path.components(separatedBy: "/").last ?? "" }

    init?(_ raw: String) {
        guard raw.utf8.count <= 16384, raw.hasPrefix(Self.prefix) else { return nil }
        let fields = String(raw.dropFirst(Self.prefix.count)).components(separatedBy: "&path=")
        guard fields.count == 2, let project = Self.field(fields[0]), let path = Self.field(fields[1]),
              !path.contains(":"), !path.contains("\\"),
              path.components(separatedBy: "/").allSatisfy({ !["", ".", "..", ".git"].contains($0.lowercased()) }) else { return nil }
        projectId = project
        self.path = path
        guard name.utf8.count <= 255, name == name.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
    }

    private static func field(_ encoded: String) -> String? {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'()")
        guard let value = encoded.removingPercentEncoding, !value.isEmpty,
              value.addingPercentEncoding(withAllowedCharacters: allowed) == encoded,
              value.trimmingCharacters(in: .whitespacesAndNewlines) == value,
              value.rangeOfCharacter(from: CharacterSet.controlCharacters.union(.newlines)) == nil else { return nil }
        return value
    }

    func request(for link: Connection, cookies: [HTTPCookie], now: Date = Date()) throws -> URLRequest {
        guard let url = URL(string: link.origin + "/api/download") else { throw Failure.invalid }
        let lan = link.requiresConfirmation
        let matches = cookies.filter {
            $0.name == (lan ? "pideck-lan" : "__Host-pideck") && $0.domain == url.host &&
            $0.path == (lan ? "/api/" : "/") && $0.isHTTPOnly && $0.isSecure == !lan &&
            ($0.expiresDate.map { $0 > now } ?? true)
        }
        guard matches.count == 1, let cookie = matches.first, cookie.value.utf8.count == 43,
              cookie.value.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") })
        else { throw Failure.denied }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue(link.origin, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(cookie.name + "=" + cookie.value, forHTTPHeaderField: "Cookie")
        request.httpBody = try JSONEncoder().encode(self)
        return request
    }

    static func validate(_ response: URLResponse, for request: URLRequest) throws {
        guard let http = response as? HTTPURLResponse, http.url == request.url else { throw Failure.invalid }
        switch http.statusCode {
        case 401, 403: throw Failure.denied
        case 413: throw Failure.tooLarge
        case 200: break
        default: throw Failure.invalid
        }
        guard http.mimeType == "application/json" else { throw Failure.invalid }
        guard http.expectedContentLength <= maxResponse else { throw Failure.tooLarge }
    }

    func decode(_ body: Data) throws -> Data {
        struct Payload: Decodable { let name, mime, data: String }
        guard body.count <= Self.maxResponse else { throw Failure.tooLarge }
        let file = try JSONDecoder().decode(Payload.self, from: body)
        guard file.name.utf8.elementsEqual(name.utf8),
              ["application/octet-stream", "image/png", "image/jpeg", "image/webp", "image/gif"].contains(file.mime),
              file.data.utf8.count % 4 == 0 else { throw Failure.invalid }
        let padding = file.data.hasSuffix("==") ? 2 : file.data.hasSuffix("=") ? 1 : 0
        guard file.data.utf8.count / 4 * 3 - padding <= Self.limit else { throw Failure.tooLarge }
        guard let bytes = Data(base64Encoded: file.data), bytes.count <= Self.limit else { throw Failure.invalid }
        return bytes
    }

    func fetch(_ request: URLRequest) async throws -> Data {
        let config = RemoteProbe.configuration()
        config.timeoutIntervalForRequest = 15
        config.timeoutIntervalForResource = 45
        let session = URLSession(configuration: config, delegate: ProbeDelegate(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        try Task.checkCancellation()
        let (bytes, response) = try await session.bytes(for: request)
        try Self.validate(response, for: request)
        var body = Data()
        for try await byte in bytes {
            guard body.count < Self.maxResponse else { throw Failure.tooLarge }
            if body.count % 16384 == 0 { try Task.checkCancellation() }
            body.append(byte)
        }
        try Task.checkCancellation()
        return try decode(body)
    }
}
