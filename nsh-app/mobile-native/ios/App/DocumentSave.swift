import SwiftUI
import UniformTypeIdentifiers
import WebKit

struct DownloadDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.data] }
    let bytes: Data
    init(_ bytes: Data) { self.bytes = bytes }
    init(configuration: ReadConfiguration) throws { throw CocoaError(.fileReadUnsupportedScheme) }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: bytes)
    }
}

@MainActor final class DocumentSave: ObservableObject {
    @Published var pending: FileDownload?
    @Published var exporting = false
    @Published private(set) var busy = false
    @Published private(set) var error: LocalizedStringKey?
    private(set) var document: DownloadDocument?
    private(set) var filename: String?
    private weak var page: WKWebView?
    private var task: Task<Void, Never>?

    private func available(_ page: WKWebView, _ link: Connection) -> Bool {
        guard let window = page.window else { return false }
        return window.isKeyWindow && window.isUserInteractionEnabled &&
            window.windowScene?.activationState == .foregroundActive && link.pageLoaded == true && link.permits(page.url)
    }

    func offer(_ url: URL, from page: WKWebView, link: Connection) {
        guard available(page, link), pending == nil, !busy, document == nil, error == nil else { return }
        guard let file = FileDownload(url.absoluteString) else { error = "download.failed"; return }
        self.page = page
        pending = file
    }

    // WKNavigationAction doesn't attest to a gesture for location.href. Only this native button starts I/O.
    func confirm(_ file: FileDownload, link: Connection) {
        guard let page, available(page, link), !busy, document == nil else { cancel(); return }
        busy = true
        task = Task { [weak self, weak page] in
            guard let self, let page else { return }
            do {
                let store = page.configuration.websiteDataStore.httpCookieStore
                let cookies = await store.allCookies()
                try Task.checkCancellation()
                guard available(page, link) else { cancel(); return }
                let request = try file.request(for: link, cookies: cookies)
                let bytes = try await file.fetch(request)
                try Task.checkCancellation()
                let current = try file.request(for: link, cookies: await store.allCookies())
                try Task.checkCancellation()
                guard current.value(forHTTPHeaderField: "Cookie") == request.value(forHTTPHeaderField: "Cookie")
                else { throw FileDownload.Failure.denied }
                guard available(page, link) else { cancel(); return }
                filename = file.name
                document = DownloadDocument(bytes)
                exporting = true
            } catch {
                guard !Task.isCancelled else { return }
                switch error {
                case FileDownload.Failure.denied: self.error = "download.denied"
                case FileDownload.Failure.tooLarge: self.error = "download.large"
                default: self.error = "download.failed"
                }
            }
            busy = false
            task = nil
        }
    }

    func cancel() {
        task?.cancel()
        task = nil
        page = nil
        busy = false
        pending = nil
        exporting = false
        releaseDocument()
        error = nil
    }

    // iOS 16 dismisses the exporter without calling onCompletion when the user cancels.
    func releaseDocument() {
        document = nil
        filename = nil
    }

    func completed(_ result: Result<URL, Error>) {
        guard page != nil, !busy, pending == nil else { return }
        cancel()
        if case .failure(let failure) = result, (failure as? CocoaError)?.code != .userCancelled {
            error = "download.failed"
        }
    }
}
