import Foundation
import Capacitor

/// One cleartext call to a private IPv4 address. The long-lived device token is not accepted here.
@objc(LanHttpPlugin)
public class LanHttpPlugin: CAPPlugin, CAPBridgedPlugin, URLSessionTaskDelegate {
    public let identifier = "LanHttpPlugin"
    public let jsName = "LanHttp"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
    ]

    public func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    @objc func request(_ call: CAPPluginCall) {
        guard
            let raw = call.getString("url"),
            let authorization = call.getString("authorization"),
            let url = Self.privateApi(raw),
            Self.ticket(authorization)
        else {
            call.reject("Invalid LAN request", "lan-http-invalid")
            return
        }
        let method = (call.getString("method") ?? "GET").uppercased()
        guard ["GET", "HEAD", "POST"].contains(method) else {
            call.reject("Invalid LAN request", "lan-http-invalid")
            return
        }
        let body = call.getString("body")
        if body != nil && (method != "POST" || (body?.count ?? 0) > 1_048_576) {
            call.reject("Invalid LAN request", "lan-http-invalid")
            return
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue(authorization, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.timeoutInterval = 8
        if method == "POST" {
            request.httpBody = Data((body ?? "").utf8)
        }
        let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
        session.dataTask(with: request) { data, response, _ in
            guard let http = response as? HTTPURLResponse else {
                call.reject("LAN request failed", "lan-http-failed")
                return
            }
            let bytes = data ?? Data()
            if bytes.count > 1_048_576 {
                call.reject("LAN request failed", "lan-http-failed")
                return
            }
            call.resolve([
                "status": http.statusCode,
                "contentType": http.value(forHTTPHeaderField: "Content-Type") ?? "",
                "body": String(data: bytes, encoding: .utf8) ?? "",
            ])
        }.resume()
    }

    private static func ticket(_ value: String) -> Bool {
        value.range(of: #"^Bearer pdt_[A-Za-z0-9_-]{43}$"#, options: .regularExpression) != nil
    }

    private static func privateApi(_ raw: String) -> URL? {
        guard
            let parts = URLComponents(string: raw),
            parts.scheme?.lowercased() == "http",
            parts.user == nil,
            parts.password == nil,
            parts.fragment == nil,
            let host = parts.host,
            let port = parts.port,
            (1...65535).contains(port),
            parts.path.hasPrefix("/api/"),
            !parts.path.contains(".."),
            !parts.path.contains("//"),
            parts.query?.lowercased().contains("token=") != true,
            isPrivateIpv4(host),
            let url = parts.url
        else { return nil }
        return url
    }

    private static func isPrivateIpv4(_ host: String) -> Bool {
        let parts = host.split(separator: ".")
        guard parts.count == 4 else { return false }
        let numbers = parts.compactMap { Int($0) }
        guard numbers.count == 4, zip(parts, numbers).allSatisfy({ raw, value in
            value >= 0 && value <= 255 && (raw == "0" || !raw.hasPrefix("0"))
        }) else { return false }
        let first = numbers[0]
        let second = numbers[1]
        return first == 10 || (first == 172 && (16...31).contains(second)) || (first == 192 && second == 168)
    }
}
