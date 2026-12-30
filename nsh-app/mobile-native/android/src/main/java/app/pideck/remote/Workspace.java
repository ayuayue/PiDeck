package app.pideck.remote;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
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

import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;

/** A WebView belongs to exactly one computer. No native JS bridge or external intent forwarding. */
final class Workspace {
    static final int PICK = 2, CAMERA = 3;
    private static final String[] TYPES = {"image/jpeg", "image/png", "image/webp"};
    final WebView view;
    final Endpoint endpoint;
    private final MainActivity activity;
    private final ArrayList<CameraPhoto.Output> photos = new ArrayList<>();
    private CameraPhoto.Output photo;
    private int requestCode;
    private boolean document;
    private ValueCallback<Uri[]> picker;
    private boolean closed, loaded;
    DocumentSave save;
    private final Runnable deadline;

    boolean canDownload() {
        return !closed && loaded && activity.unlocked() && !activity.isFinishing() && picker == null && endpoint.allowsPage(view.getUrl());
    }

    void pause() {
        view.removeCallbacks(deadline);
        if (save != null) save.paused();
    }

    void resume() {
        view.onResume();
        view.removeCallbacks(deadline);
        if (!loaded) view.postDelayed(deadline, 30000);
    }

    @SuppressLint("SetJavaScriptEnabled")
    Workspace(MainActivity activity, Endpoint target) {
        this.activity = activity;
        endpoint = target;
        deadline = () -> {
            if (!closed && !loaded && activity.unlocked()) activity.pageResult(this, false);
        };
        view = new WebView(activity);
        view.setSaveEnabled(false);
        view.setBackgroundColor(activity.getColor(R.color.paper));
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false);
        WebSettings settings = view.getSettings();
        settings.setUserAgentString(settings.getUserAgentString() + " PiDeckSettings/1 PiDeckRemote/2");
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
                if ("pideck-settings".equals(request.getUrl().getScheme())) {
                    if ("pideck-settings://open".equals(url) && v == view && request.hasGesture() && view.isShown()
                            && canDownload() && save == null) activity.showSettings(true);
                    return true;
                }
                if ("pideck-download".equals(request.getUrl().getScheme())) {
                    if (v == view && request.hasGesture() && canDownload() && save == null) {
                        FileDownload file = FileDownload.parse(url);
                        if (file == null) Toast.makeText(activity, R.string.download_failed, Toast.LENGTH_LONG).show();
                        else {
                            save = new DocumentSave(activity, Workspace.this, file);
                            save.choose();
                        }
                    }
                    return true;
                }
                if (target.allowsPage(url)) return false;
                if (!closed && request.hasGesture()) activity.switchTo(Endpoint.parse(url));
                return true;
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                return target.allows(request.getUrl().toString()) ? null : new WebResourceResponse("text/plain", "UTF-8", null);
            }

            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
                if (!closed) {
                    loaded = false;
                    if (save != null) save.finish(0);
                    if (activity.unlocked()) resume();
                    clearImages();
                    activity.taskTitle(Workspace.this, null);
                }
                if (!target.allowsPage(url)) {
                    v.stopLoading();
                    failed();
                }
            }

            @Override public void onPageFinished(WebView v, String url) {
                if (!closed && target.allowsPage(url)) {
                    loaded = true;
                    v.removeCallbacks(deadline);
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
            @Override public void onReceivedTitle(WebView v, String title) {
                if (!closed && v == view && target.allowsPage(v.getUrl())) activity.taskTitle(Workspace.this, title);
            }

            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> result, FileChooserParams params) {
                if (closed || v != view || save != null || picker != null || !target.allowsPage(v.getUrl()) || !activity.unlocked()) return false;
                picker = result;
                if (params.isCaptureEnabled()) {
                    requestCode = CAMERA;
                    if (params.getMode() != FileChooserParams.MODE_OPEN || !Arrays.asList(params.getAcceptTypes()).contains("image/*")) {
                        finishPick(null);
                    } else if (activity.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                        activity.requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA);
                    } else cameraPermission(true);
                    return true;
                }
                requestCode = PICK;
                document = params.getMode() == FileChooserParams.MODE_OPEN && Arrays.stream(params.getAcceptTypes())
                        .allMatch(type -> type.isEmpty() || type.equals("*/*"));
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType(document ? "*/*" : "image/*")
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                if (!document) intent.putExtra(Intent.EXTRA_MIME_TYPES, TYPES);
                try {
                    activity.startActivityForResult(intent, PICK);
                } catch (ActivityNotFoundException | SecurityException e) {
                    finishPick(null);
                    Toast.makeText(activity, R.string.choose_failed, Toast.LENGTH_SHORT).show();
                }
                return true;
            }
        });
    }

    void cameraPermission(boolean granted) {
        if (requestCode != CAMERA || photo != null) return;
        if (!granted || !activity.unlocked() || !endpoint.allowsPage(view.getUrl())) {
            captureFailed();
            return;
        }
        try {
            photo = new CameraPhoto.Output(activity);
            activity.startActivityForResult(photo.intent(), CAMERA);
        } catch (ActivityNotFoundException | SecurityException | IOException e) {
            captureFailed();
        }
    }

    // Revoke the camera's access immediately, even if device authentication is still pending.
    void cameraReturned(int result) {
        if (photo == null) return;
        photo.seal(activity);
        if (result != Activity.RESULT_OK) {
            photo.discard(activity);
            photo = null;
        }
    }

    private void captureFailed() {
        finishPick(null);
        Toast.makeText(activity, R.string.capture_failed, Toast.LENGTH_SHORT).show();
    }

    void picked(int request, int result, Intent data) {
        if (picker == null || request != requestCode) return;
        if (!activity.unlocked() || !endpoint.allowsPage(view.getUrl()) || result != Activity.RESULT_OK) {
            finishPick(null);
            return;
        }
        if (request == CAMERA) {
            // Ignore returned Intent data. The page may read this File again when sending a draft.
            if (photo == null || !photo.valid()) { captureFailed(); return; }
            Uri uri = photo.uri;
            photos.add(photo);
            photo = null;
            finishPick(new Uri[]{uri});
            return;
        }
        if (data == null) {
            finishPick(null);
            return;
        }
        ClipData clip = data.getClipData();
        int count = clip == null ? 1 : clip.getItemCount();
        try {
            if (count < 1 || count > (document ? 1 : 4)) throw new IllegalArgumentException();
            Uri[] files = new Uri[count];
            for (int i = 0; i < count; ++i) {
                Uri uri = clip == null ? data.getData() : clip.getItemAt(i).getUri();
                if (uri == null || !"content".equals(uri.getScheme()) || (activity.getPackageName() + ".photos").equals(uri.getAuthority())
                        || (!document && !Arrays.asList(TYPES).contains(activity.getContentResolver().getType(uri)))) throw new IllegalArgumentException();
                files[i] = uri;
            }
            finishPick(files);
        } catch (SecurityException | IllegalArgumentException e) {
            finishPick(null);
            Toast.makeText(view.getContext(), R.string.choose_failed, Toast.LENGTH_SHORT).show();
        }
    }

    private void finishPick(Uri[] files) {
        document = false;
        if (photo != null) photo.discard(activity);
        photo = null;
        requestCode = 0;
        ValueCallback<Uri[]> callback = picker;
        picker = null;
        if (callback != null) callback.onReceiveValue(files);
    }

    private void clearImages() {
        finishPick(null);
        for (CameraPhoto.Output image : photos) image.discard(activity);
        photos.clear();
    }

    void close() {
        closed = true;
        view.removeCallbacks(deadline);
        if (save != null) save.finish(0);
        clearImages();
        view.destroy();
    }
}
