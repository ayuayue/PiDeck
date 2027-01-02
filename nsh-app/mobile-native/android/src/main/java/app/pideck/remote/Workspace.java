package app.pideck.remote;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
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
import android.widget.RadioGroup;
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
    private static final long CONNECT_TIMEOUT_MS = 12_000;
    private boolean closed, loaded;
    private int noticeRevision;
    DocumentSave save;
    private final Runnable deadline;

    // A VPN may keep the same default Network while its underlying transport changes.
    private final Runnable recheck = this::recheckNetwork;
    private ConnectivityManager networks;
    private final ConnectivityManager.NetworkCallback route = new ConnectivityManager.NetworkCallback() {
        private Network current;
        private int transports;

        @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
            int next = (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ? 1 : 0)
                    | (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ? 2 : 0)
                    | (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) ? 4 : 0);
            if (!closed && current != null && (!network.equals(current) || next != transports)) {
                view.removeCallbacks(recheck);
                view.postDelayed(recheck, 350);
            }
            current = network;
            transports = next;
        }
    };

    private void recheckNetwork() {
        if (closed || !loaded || !activity.unlocked() || !endpoint.allowsPage(view.getUrl())) return;
        // Older desktops already revalidate the current pairing on 'online'. Never reload or switch origins.
        view.evaluateJavascript("if (window.dispatchEvent(new Event('pideck-network',{cancelable:true}))) "
                + "window.dispatchEvent(new Event('online'));", null);
    }

    boolean canDownload() {
        return !closed && loaded && activity.unlocked() && !activity.isFinishing() && picker == null && endpoint.allowsPage(view.getUrl());
    }

    // Older desktops lack a link to device settings. Keep the fallback inside the rail, never over chat.
    private static final String HOME_SETTINGS = """
            (() => {
                const app = document.getElementById('app');
                if (!app) return;
                const install = () => {
                    const rail = app.querySelector('.rail');
                    const footer = rail?.querySelector('footer');
                    if (!footer || rail.querySelector('.home-actions, a.native-settings')) return;
                    const link = document.createElement('a');
                    link.className = 'native-settings';
                    link.href = 'pideck-settings://open';
                    link.textContent = '设备设置';
                    const row = footer.querySelector('.row.meta');
                    (row || footer).prepend(link);
                };
                install();
                new MutationObserver(install).observe(app, { childList: true });
            })()
            """;

    private void taskTitle(String value) {
        int revision = ++noticeRevision;
        int split = value == null ? -1 : value.indexOf(" #");
        int status = TaskReminders.status(split < 0 ? value : value.substring(0, split));
        String key = split < 0 ? null : value.substring(split + 2);
        if (status == 0 || (key != null && !key.matches("[a-f0-9]{32}"))) {
            activity.taskNotice(this, null);
        } else if (key == null) {
            activity.taskNotice(this, new TaskReminders.Notice(status, null, null));
        } else {
            view.evaluateJavascript("document.querySelector('#app .rail')?.dataset.taskTitle", json -> {
                if (revision != noticeRevision || closed || !loaded || !endpoint.allowsPage(view.getUrl())) return;
                String label = null;
                try {
                    Object decoded = new org.json.JSONTokener(json == null ? "null" : json).nextValue();
                    if (decoded instanceof String text && text.length() <= 100) {
                        text = text.replaceAll("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]", " ").trim();
                        if (!text.isEmpty()) label = text;
                    }
                } catch (org.json.JSONException ignored) { /* Keep the fixed status. */ }
                activity.taskNotice(this, new TaskReminders.Notice(status, key, label));
            });
        }
    }

    void showTask(String key) {
        if (closed || !loaded || !activity.unlocked() || !endpoint.allowsPage(view.getUrl()) || !key.matches("[a-f0-9]{32}")) return;
        view.evaluateJavascript("window.dispatchEvent(new CustomEvent('pideck-task',{detail:'" + key + "'}))", null);
    }

    // New pages consume the event. Older desktops expose only the existing on-screen controls.
    private static final String BACK = """
            (() => {
                if (!window.dispatchEvent(new Event('pideck-back', {cancelable:true}))) return false;
                const modal = document.querySelector('dialog[open]');
                if (modal) {
                    modal.querySelector('.panel > .bar button[aria-label="关闭"]')?.click();
                    return false;
                }
                const chat = document.querySelector('#app.in-chat .stage');
                if (!chat) return true;
                const control = chat.querySelector('.message-find:not([hidden]) button[aria-label="关闭查找"]')
                    || chat.querySelector('.chat-head button[aria-label="返回会话"]');
                control?.click();
                return !control;
            })()
            """;

    private static final String APPLY_THEME = """
            value => {
                const root = document.documentElement;
                if (value === 'light' || value === 'dark') root.dataset.theme = value;
                else delete root.dataset.theme;
                root.classList.toggle('auto-dark', !root.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
                try {
                    if (root.dataset.theme) localStorage.setItem('pideck.theme', root.dataset.theme);
                    else localStorage.removeItem('pideck.theme');
                } catch {}
            }
            """;

    void bindAppearance(View settings) {
        RadioGroup choices = settings.findViewById(R.id.appearance);
        View label = settings.findViewById(R.id.appearance_label);
        choices.setVisibility(View.GONE);
        label.setVisibility(View.GONE);
        if (!loaded || closed || !endpoint.allowsPage(view.getUrl())) return;
        view.evaluateJavascript("document.documentElement.dataset.theme || ''", value -> {
            if (closed || !loaded || !activity.unlocked() || !endpoint.allowsPage(view.getUrl())) return;
            choices.setOnCheckedChangeListener(null);
            choices.check("\"light\"".equals(value) ? R.id.light : "\"dark\"".equals(value) ? R.id.dark : R.id.automatic);
            label.setVisibility(View.VISIBLE);
            choices.setVisibility(View.VISIBLE);
            choices.setOnCheckedChangeListener((group, id) -> {
                if (closed || !loaded || !activity.unlocked() || !group.isShown() || !endpoint.allowsPage(view.getUrl())) return;
                String theme = id == R.id.light ? "light" : id == R.id.dark ? "dark" : "";
                view.evaluateJavascript("(" + APPLY_THEME + ")('" + theme + "')", null);
            });
        });
    }

    void back() {
        if (closed || !activity.unlocked() || !view.isShown()) return;
        if (!loaded || !endpoint.allowsPage(view.getUrl())) {
            activity.confirmBackground();
            return;
        }
        view.evaluateJavascript(BACK, unhandled -> {
            if ("true".equals(unhandled) && !closed && loaded && activity.unlocked() && view.isShown()) {
                activity.confirmBackground();
            }
        });
    }

    // Old desktop pages expose only the composer and the single-task status in the rail.
    private static final String NEEDS_SYNC = """
            (() => {
                const rail = document.querySelector('#app .rail');
                if (!rail) return false;
                if (rail.dataset.sync != null) return rail.dataset.sync === 'true';
                return !!document.querySelector('.dock button[aria-label="停止生成"]:not([hidden]), .composer textarea:disabled')
                    || /正在回复|处理中/.test(rail.querySelector('footer button[aria-label="返回当前对话"]')?.textContent || '');
            })()
            """;
    private Runnable watch;
    private boolean syncing;
    private final Runnable pausePage = this::pauseWebView;

    private void pauseWebView() {
        stopSync();
        view.onPause();
    }

    void stopSync() {
        view.removeCallbacks(pausePage);
        if (watch != null) view.removeCallbacks(watch);
        watch = null;
        if (syncing) activity.stopService(new Intent(activity, TaskSync.class));
        syncing = false;
    }

    void pause(boolean reminders) {
        view.removeCallbacks(deadline);
        if (save != null) save.paused();
        // Allow an in-flight POST to finish even without notification permission.
        view.postDelayed(pausePage, reminders ? TaskSync.LIMIT_MS : 35_000);
        if (!reminders || !loaded || closed) return;
        watch = new Runnable() {
            @Override public void run() {
                if (watch != this || closed || !loaded || !endpoint.allowsPage(view.getUrl())) return;
                view.evaluateJavascript(NEEDS_SYNC, result -> {
                    if (watch != this || closed || !loaded || !endpoint.allowsPage(view.getUrl())) return;
                    if (!"true".equals(result)) {
                        if (syncing) pauseWebView();
                        return;
                    }
                    if (!syncing) {
                        try {
                            activity.startForegroundService(new Intent(activity, TaskSync.class));
                            syncing = true;
                        } catch (IllegalStateException | SecurityException denied) {
                            return; // The OS can deny promotion after the activity loses visibility.
                        }
                    }
                    view.postDelayed(this, 5000);
                });
            }
        };
        watch.run();
    }

    void resume() {
        stopSync();
        view.onResume();
        view.removeCallbacks(deadline);
        if (!loaded) view.postDelayed(deadline, CONNECT_TIMEOUT_MS);
    }

    @SuppressLint("SetJavaScriptEnabled")
    Workspace(MainActivity activity, Endpoint target) {
        this.activity = activity;
        endpoint = target;
        deadline = () -> {
            if (!closed && !loaded && activity.unlocked()) activity.pageResult(this, false, R.string.connection_timeout);
        };
        view = new WebView(activity);
        view.setSaveEnabled(false);
        if (!target.lan) {
            ConnectivityManager manager = activity.getSystemService(ConnectivityManager.class);
            try {
                manager.registerDefaultNetworkCallback(route, new Handler(Looper.getMainLooper()));
                networks = manager;
            } catch (RuntimeException unavailable) {
                // The system can deny a callback at its per-app limit. Web heartbeats still run.
            }
        }
        view.setBackgroundColor(activity.getColor(R.color.paper));
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false);
        WebSettings settings = view.getSettings();
        settings.setUserAgentString(settings.getUserAgentString() + " PiDeckTask/1 PiDeckSettings/1 PiDeckRemote/2");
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
                    stopSync();
                    if (save != null) save.finish(0);
                    if (activity.unlocked()) resume();
                    clearImages();
                    taskTitle(null);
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
                    if (target.allowsPage(v.getUrl())) {
                        v.evaluateJavascript("try { const saved = localStorage.getItem('pideck.theme'); "
                                + "if (saved === 'dark' || saved === 'light') (" + APPLY_THEME + ")(saved); } catch {}", null);
                        v.evaluateJavascript(HOME_SETTINGS, null);
                    }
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
                if (!closed && loaded && v == view && target.allowsPage(v.getUrl())) taskTitle(title);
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
        if (networks != null) {
            networks.unregisterNetworkCallback(route);
            networks = null;
        }
        view.removeCallbacks(recheck);
        stopSync();
        view.removeCallbacks(deadline);
        if (save != null) save.finish(0);
        clearImages();
        view.destroy();
    }
}
