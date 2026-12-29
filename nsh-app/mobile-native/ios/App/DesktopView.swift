import SwiftUI
import WebKit

struct DesktopView: View {
    let link: Connection
    let store: WKWebsiteDataStore
    let retry: () -> Void
    @State private var failed = false
    @State private var loading = true

    var body: some View {
        if failed {
            VStack(spacing: 16) {
                Text("load.failed").multilineTextAlignment(.center)
                Button("retry", action: retry).buttonStyle(.borderedProminent).frame(minHeight: 44)
            }.padding().onAppear { link.pageLoaded = false }
        } else {
            DesktopPage(link: link, store: store, loading: $loading, failed: $failed)
                .overlay { if loading { ProgressView() } }
        }
    }
}

private struct DesktopPage: UIViewRepresentable {
    let link: Connection
    let store: WKWebsiteDataStore
    @Binding var loading: Bool
    @Binding var failed: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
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
        page.navigationDelegate = nil
        page.stopLoading()
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        private let view: DesktopPage
        init(_ view: DesktopPage) { self.view = view }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let allowed = action.targetFrame?.isMainFrame == true && !action.shouldPerformDownload &&
                action.request.httpMethod == "GET" && view.link.permits(action.request.url)
            decisionHandler(allowed ? .allow : .cancel)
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
