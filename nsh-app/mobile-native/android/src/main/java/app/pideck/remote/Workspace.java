package app.pideck.remote;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.util.Arrays;

/** A WebView belongs to exactly one computer. No native JS bridge or external intent forwarding. */
final class Workspace {
    static final int PICK = 2;
    private static final String[] TYPES = {"image/jpeg", "image/png", "image/webp"};
    final WebView view;
    final Endpoint endpoint;
    private ValueCallback<Uri[]> picker;
    private boolean closed;

    @SuppressLint("SetJavaScriptEnabled")
    Workspace(MainActivity activity, Endpoint target) {
        endpoint = target;
        view = new WebView(activity);
        view.setSaveEnabled(false);
        view.setBackgroundColor(activity.getColor(R.color.paper));
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false);
        WebSettings settings = view.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setGeolocationEnabled(false);
        settings.setDomStorageEnabled(true);
        settings.setJavaScriptEnabled(true);
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (!request.isForMainFrame() || request.isRedirect() || !"GET".equals(request.getMethod())) return true;
                if (target.allowsPage(url)) return false;
                if (!closed && request.hasGesture()) activity.switchTo(Endpoint.parse(url));
                return true;
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                return target.allows(request.getUrl().toString()) ? null : new WebResourceResponse("text/plain", "UTF-8", null);
            }

            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
                if (!target.allowsPage(url)) {
                    v.stopLoading();
                    failed();
                }
            }

            @Override public void onPageFinished(WebView v, String url) {
                if (!closed && target.allowsPage(url)) {
                    v.clearHistory();
                    activity.pageResult(Workspace.this, true);
                }
            }

            @Override public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) failed();
            }

            @Override public void onReceivedHttpError(WebView v, WebResourceRequest request, WebResourceResponse error) {
                if (request.isForMainFrame()) failed();
            }

            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                failed();
                return true;
            }

            private void failed() {
                activity.runOnUiThread(() -> { if (!closed) activity.pageResult(Workspace.this, false); });
            }
        });
        view.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> result, FileChooserParams params) {
                if (closed || picker != null || !target.allowsPage(v.getUrl()) || !activity.unlocked()) return false;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("image/*").putExtra(Intent.EXTRA_MIME_TYPES, TYPES)
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                picker = result;
                try {
                    activity.startActivityForResult(intent, PICK);
                } catch (android.content.ActivityNotFoundException e) {
                    finishPick(null);
                    Toast.makeText(activity, R.string.choose_failed, Toast.LENGTH_SHORT).show();
                }
                return true;
            }
        });
    }

    void picked(int result, Intent data) {
        if (picker == null) return;
        if (result != Activity.RESULT_OK || data == null) {
            finishPick(null);
            return;
        }
        ClipData clip = data.getClipData();
        int count = clip == null ? 1 : clip.getItemCount();
        try {
            if (count < 1 || count > 4) throw new IllegalArgumentException();
            Uri[] images = new Uri[count];
            for (int i = 0; i < count; ++i) {
                Uri uri = clip == null ? data.getData() : clip.getItemAt(i).getUri();
                if (uri == null || !"content".equals(uri.getScheme()) || !Arrays.asList(TYPES).contains(
                        view.getContext().getContentResolver().getType(uri))) throw new IllegalArgumentException();
                images[i] = uri;
            }
            finishPick(images);
        } catch (SecurityException | IllegalArgumentException e) {
            finishPick(null);
            Toast.makeText(view.getContext(), R.string.choose_failed, Toast.LENGTH_SHORT).show();
        }
    }

    private void finishPick(Uri[] images) {
        ValueCallback<Uri[]> callback = picker;
        picker = null;
        if (callback != null) callback.onReceiveValue(images);
    }

    void close() {
        closed = true;
        finishPick(null);
        view.destroy();
    }
}
