import Foundation

/// Construct a fresh request from an exact origin. Never consume a Connection's one-time URL.
struct RemoteProbe {
    enum Result: Equatable {
        case online, unverified, unreachable
    }

    private static let timeout: TimeInterval = 3
    let request: URLRequest

    init?(origin: String, includeLAN: Bool) {
        guard let link = Connection(origin), link.origin == origin,
              includeLAN || !link.requiresConfirmation,
              let url = URL(string: link.origin + "/icon.svg") else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: Self.timeout)
        request.httpMethod = "GET"
        request.httpShouldHandleCookies = false
        self.request = request
    }

    static func configuration() -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.waitsForConnectivity = false
        config.timeoutIntervalForRequest = timeout
        config.timeoutIntervalForResource = timeout
        return config
    }

    func result(for response: URLResponse) -> Result {
        guard let http = response as? HTTPURLResponse, http.url == request.url, http.statusCode == 200,
              http.value(forHTTPHeaderField: "X-PiDeck-Remote") == "1" else { return .unverified }
        return .online
    }

    func run() async -> Result {
        let session = URLSession(configuration: Self.configuration(), delegate: ProbeDelegate(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            try Task.checkCancellation()
            // Only inspect headers. Do not buffer or parse an arbitrary response body.
            let (_, response) = try await session.bytes(for: request)
            return result(for: response)
        } catch {
            // The owner discards cancelled tasks before publishing a result.
            return .unreachable
        }
    }
}

final class ProbeDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? {
        nil
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge)
        async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        // Leave certificate verification to the system and refuse all credential requests.
        if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust {
            return (.performDefaultHandling, nil)
        }
        return (.cancelAuthenticationChallenge, nil)
    }
}
