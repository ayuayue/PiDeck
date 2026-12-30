import SwiftUI
import UniformTypeIdentifiers
import WebKit

struct DesktopView: View {
    let link: Connection
    let store: WKWebsiteDataStore
    let retry: () -> Void
    @State private var failed = false
    @State private var loading = true
    @StateObject private var save = DocumentSave()
    @Environment(\.scenePhase) private var phase

    var body: some View {
        if failed {
            VStack(spacing: 16) {
                Text("load.failed").multilineTextAlignment(.center)
                Button("retry", action: retry).buttonStyle(.borderedProminent).frame(minHeight: 44)
            }.padding().onAppear { link.pageLoaded = false }
        } else {
            DesktopPage(link: link, store: store, save: save, loading: $loading, failed: $failed)
                .overlay { if loading { ProgressView() } }
                .overlay {
                    if save.busy {
                        VStack(spacing: 12) {
                            ProgressView("download.progress")
                            Button("cancel", action: save.cancel).frame(minHeight: 44)
                        }.padding().background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
                    }
                }
                .alert("download.confirm", isPresented: Binding(get: { save.pending != nil }, set: {
                    if !$0 { save.pending = nil }
                }), presenting: save.pending) { file in
                    Button("download.save") { save.confirm(file, link: link) }
                    Button("cancel", role: .cancel, action: save.cancel)
                } message: { file in
                    Text(verbatim: link.origin + "\n\n" + file.path)
                }
                .alert(save.error ?? "download.failed", isPresented: Binding(get: { save.error != nil }, set: {
                    if !$0 { save.cancel() }
                })) { Button("download.dismiss", role: .cancel, action: save.cancel) }
                .fileExporter(isPresented: $save.exporting, document: save.document, contentType: .data,
                              defaultFilename: save.filename, onCompletion: save.completed)
                .onChange(of: save.exporting) { if !$0 { save.releaseDocument() } }
                .onChange(of: phase) { if $0 == .background { save.cancel() } }
                .task(id: loading && phase == .active) {
                    guard loading && phase == .active else { return }
                    do { try await Task.sleep(nanoseconds: 30_000_000_000) } catch { return }
                    if loading && phase == .active && !Task.isCancelled { failed = true }
                }
        }
    }
}

private struct DesktopPage: UIViewRepresentable {
    let link: Connection
    let store: WKWebsiteDataStore
    let save: DocumentSave
    @Binding var loading: Bool
    @Binding var failed: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        config.applicationNameForUserAgent = [config.applicationNameForUserAgent, "PiDeckRemote/2"]
            .compactMap { $0 }.joined(separator: " ")
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        // iOS handles the web composer's image file input using its native picker, without a bridge.
        let page = WKWebView(frame: .zero, configuration: config)
        page.navigationDelegate = context.coordinator
        page.allowsLinkPreview = false
        page.scrollView.contentInsetAdjustmentBehavior = .never
        page.load(URLRequest(url: link.takeURL(), cachePolicy: .reloadIgnoringLocalCacheData))
        return page
    }

    func updateUIView(_ page: WKWebView, context: Context) {}

    static func dismantleUIView(_ page: WKWebView, coordinator: Coordinator) {
        coordinator.cancel()
        page.navigationDelegate = nil
        page.stopLoading()
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate {
        private let view: DesktopPage
        init(_ view: DesktopPage) { self.view = view }

        func cancel() { view.save.cancel() }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            cancel()
            view.loading = true
            view.link.pageLoaded = nil
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let main = action.targetFrame?.isMainFrame == true && !action.shouldPerformDownload &&
                action.request.httpMethod == "GET"
            if let url = action.request.url, url.scheme == "pideck-download" {
                decisionHandler(.cancel)
                if main, action.sourceFrame.isMainFrame, view.link.permits(action.sourceFrame.request.url),
                   !view.loading, !view.failed, action.navigationType == .linkActivated || action.navigationType == .other {
                    view.save.offer(url, from: webView, link: view.link)
                }
                return
            }
            decisionHandler(main && view.link.permits(action.request.url) ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            let allowed = response.isForMainFrame && response.response.mimeType == "text/html" &&
                (response.response as? HTTPURLResponse)?.statusCode == 200 && view.link.permits(response.response.url)
            decisionHandler(allowed ? .allow : .cancel)
            if !allowed && response.isForMainFrame { view.failed = true }
        }

        // The Rust root never redirects. Reject redirects even if a later response would look valid.
        func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
            webView.stopLoading()
            view.failed = true
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            view.link.pageLoaded = true
            view.loading = false
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { view.failed = true }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { view.failed = true }
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { view.failed = true }
    }
}
