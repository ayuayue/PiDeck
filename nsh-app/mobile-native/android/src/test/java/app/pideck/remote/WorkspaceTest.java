package app.pideck.remote;

import static org.junit.Assert.*;
import static org.robolectric.Shadows.shadowOf;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.provider.MediaStore;
import android.webkit.WebChromeClient.FileChooserParams;
import android.webkit.WebView;
import android.widget.EditText;
import android.widget.Switch;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;

import java.util.ArrayList;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class WorkspaceTest {
    private static final String ORIGIN = "https://desk.lab.ts.net:18443/";
    private static final String POST = Manifest.permission.POST_NOTIFICATIONS;
    private ActivityController<MainActivity> controller;
    private MainActivity activity;
    private NotificationManager manager;
    private Switch toggle;
    private WebView web;
    private final ArrayList<Uri[]> results = new ArrayList<>();

    @Before public void setup() {
        controller = Robolectric.buildActivity(MainActivity.class).setup();
        activity = controller.get();
        manager = activity.getSystemService(NotificationManager.class);
        toggle = activity.findViewById(R.id.reminders);
    }

    @After public void close() { controller.close(); }

    private void open() {
        ((EditText) activity.findViewById(R.id.address)).setText(ORIGIN);
        activity.findViewById(R.id.connect).performClick();
        web = MainActivityTest.findWebView(activity.findViewById(android.R.id.content));
        web.getWebViewClient().onPageFinished(web, ORIGIN);
    }

    private void download(boolean main, boolean gesture, boolean redirect) {
        navigate("pideck-download://save?projectId=p&path=a%2Fb.txt", main, gesture, redirect);
    }

    private void navigate(String url, boolean main, boolean gesture, boolean redirect) {
        assertTrue(web.getWebViewClient().shouldOverrideUrlLoading(web, new android.webkit.WebResourceRequest() {
            @Override public Uri getUrl() { return Uri.parse(url); }
            @Override public boolean isForMainFrame() { return main; }
            @Override public boolean isRedirect() { return redirect; }
            @Override public boolean hasGesture() { return gesture; }
            @Override public String getMethod() { return "GET"; }
            @Override public java.util.Map<String, String> getRequestHeaders() { return java.util.Collections.emptyMap(); }
        }));
    }

    private void login() {
        android.webkit.CookieManager.getInstance().setCookie(ORIGIN, "__Host-pideck=" + "z".repeat(43) + "; Secure; HttpOnly; Path=/");
    }

    @Test public void downloadRequiresGestureAndCurrentMainPageAndCancellationFreesPicker() {
        open();
        login();
        download(false, true, false);
        download(true, false, false);
        download(true, true, true);
        web.loadUrl("https://other.lab.ts.net:18443/");
        download(true, true, false);
        web.loadUrl(ORIGIN);
        assertNull(shadowOf(activity).getNextStartedActivityForResult());
        download(true, true, false);
        var pick = shadowOf(activity).getNextStartedActivityForResult();
        assertNotNull(pick);
        assertEquals(DocumentSave.FIRST_REQUEST, pick.requestCode);
        assertEquals(Intent.ACTION_CREATE_DOCUMENT, pick.intent.getAction());
        assertEquals("application/octet-stream", pick.intent.getType());
        assertEquals("b.txt", pick.intent.getStringExtra(Intent.EXTRA_TITLE));
        assertNull(pick.intent.getData());
        assertFalse(choose(false));
        download(true, true, false);
        assertNull(shadowOf(activity).getNextStartedActivityForResult());
        controller.pause().stop();
        activity.onActivityResult(pick.requestCode, MainActivity.RESULT_CANCELED, null);
        controller.restart().start().resume();
        assertTrue(choose(false));
    }

    @Test public void lockAndNavigationDropDownloadResults() {
        open();
        login();
        download(true, true, false);
        assertNotNull(shadowOf(activity).getNextStartedActivityForResult());
        activity.getSharedPreferences("remote", 0).edit().putBoolean("lock", true).commit();
        controller.pause().stop();
        activity.onActivityResult(DocumentSave.FIRST_REQUEST, MainActivity.RESULT_OK, new Intent().setData(Uri.parse("file:///local")));
        controller.restart().start().resume();
        assertFalse(activity.unlocked());
        web.getWebViewClient().onPageStarted(web, ORIGIN, null);
        web.getWebViewClient().onPageFinished(web, ORIGIN);
        download(true, true, false);
        assertNull(shadowOf(activity).getNextStartedActivityForResult());
    }

    @Test public void stalePickerResultCannotConsumeNewDownloadAfterNavigation() {
        open();
        login();
        download(true, true, false);
        int first = shadowOf(activity).getNextStartedActivityForResult().requestCode;
        web.getWebViewClient().onPageStarted(web, ORIGIN, null);
        web.getWebViewClient().onPageFinished(web, ORIGIN);
        download(true, true, false);
        int second = shadowOf(activity).getNextStartedActivityForResult().requestCode;
        assertNotEquals(first, second);
        controller.pause();
        activity.onActivityResult(first, MainActivity.RESULT_CANCELED, null);
        controller.resume();
        assertFalse(choose(false));
        controller.pause();
        activity.onActivityResult(second, MainActivity.RESULT_CANCELED, null);
        controller.resume();
        assertTrue(choose(false));
    }

    @Test public void changedLoginAndInvalidSaveDestinationsNeverStartTransfer() {
        open();
        login();
        for (String url : new String[]{"file:///local", "content://" + activity.getPackageName() + ".photos/x", "content://documents/x"}) {
            download(true, true, false);
            var pick = shadowOf(activity).getNextStartedActivityForResult();
            assertNotNull(pick);
            controller.pause().stop();
            if (url.endsWith("documents/x")) android.webkit.CookieManager.getInstance().removeAllCookie();
            activity.onActivityResult(pick.requestCode, MainActivity.RESULT_OK,
                    new Intent().setData(Uri.parse(url)).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION));
            controller.restart().start().resume();
        }
        assertEquals(activity.getString(R.string.download_denied), org.robolectric.shadows.ShadowToast.getTextOfLatestToast());
        assertTrue(choose(false));
    }

    private void title(String value) { web.getWebChromeClient().onReceivedTitle(web, value); }

    @Test public void deniedOrDisabledNotificationsStayOff() {
        assertFalse(toggle.isChecked());
        assertNull(shadowOf(activity).getLastRequestedPermission());
        toggle.performClick();
        var request = shadowOf(activity).getLastRequestedPermission();
        assertArrayEquals(new String[]{POST}, request.requestedPermissions);
        activity.onRequestPermissionsResult(request.requestCode, new String[]{POST}, new int[]{PackageManager.PERMISSION_DENIED});
        assertFalse(toggle.isChecked());
        shadowOf(activity.getApplication()).grantPermissions(POST);
        toggle.performClick();
        assertTrue(toggle.isChecked());
        toggle.performClick();
        open();
        controller.pause().stop();
        title("等待确认 · PiDeck");
        assertEquals(0, manager.getActiveNotifications().length);
    }

    @Test public void notificationTestRequiresOptInAndSystemSettingsTargetThisApp() {
        activity.findViewById(R.id.settings).performClick();
        var test = activity.findViewById(R.id.test_notification);
        assertFalse(test.isEnabled());
        activity.findViewById(R.id.notification_settings).performClick();
        Intent settings = shadowOf(activity).getNextStartedActivity();
        assertEquals(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS, settings.getAction());
        assertEquals(activity.getPackageName(), settings.getStringExtra(android.provider.Settings.EXTRA_APP_PACKAGE));
        shadowOf(activity.getApplication()).grantPermissions(POST);
        toggle.performClick();
        assertTrue(test.isEnabled());
        test.performClick();
        Notification notice = manager.getActiveNotifications()[0].getNotification();
        assertEquals(activity.getString(R.string.test_message), notice.extras.getCharSequence(Notification.EXTRA_TEXT));
        assertEquals(Notification.VISIBILITY_SECRET, notice.visibility);
        assertEquals(15000, notice.getTimeoutAfter());
        toggle.performClick();
        assertFalse(test.isEnabled());
        assertEquals(0, manager.getActiveNotifications().length);
    }

    @Test public void connectedSettingsUseOnlyTheHomePageAction() {
        open();
        assertNull(activity.findViewById(R.id.settings));
        assertTrue(shadowOf(web).getLastEvaluatedJavascript().contains("pideck-settings://open"));
        navigate("pideck-settings://open", true, true, false);
        shadowOf(web).getLastEvaluatedJavascriptCallback().onReceiveValue("\"dark\"");
        assertTrue(((android.widget.RadioButton) activity.findViewById(R.id.dark)).isChecked());
        activity.findViewById(R.id.light).performClick();
        assertTrue(shadowOf(web).getLastEvaluatedJavascript().endsWith("('light')"));
        assertTrue(activity.findViewById(R.id.reminders).isShown());
        assertFalse(web.isShown());
        activity.onBackPressed();
        assertTrue(web.isShown());
        assertSame(web, MainActivityTest.findWebView(activity.findViewById(android.R.id.content)));
        activity.onBackPressed();
        String back = shadowOf(web).getLastEvaluatedJavascript();
        assertTrue(back.contains("返回会话"));
        assertTrue(back.contains("关闭查找"));
        shadowOf(web).getLastEvaluatedJavascriptCallback().onReceiveValue("false");
        assertNull(org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog());
        activity.onBackPressed();
        shadowOf(web).getLastEvaluatedJavascriptCallback().onReceiveValue("true");
        var confirm = org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog();
        assertTrue(confirm.isShowing());
        confirm.getButton(android.app.AlertDialog.BUTTON_NEGATIVE).performClick();
        assertTrue(web.isShown());
        assertFalse(activity.isFinishing());
    }

    @Test public void networkHandoffRechecksLoadedPageOnlyAndUnregistersOnExit() {
        var manager = shadowOf(activity.getSystemService(ConnectivityManager.class));
        var before = new java.util.HashSet<>(manager.getNetworkCallbacks());
        open();
        var callback = manager.getNetworkCallbacks().stream().filter(c -> !before.contains(c)).findFirst().orElseThrow();
        var vpn = org.robolectric.shadows.ShadowNetwork.newInstance(42);
        var wifi = org.robolectric.shadows.ShadowNetworkCapabilities.newInstance();
        shadowOf(wifi).addTransportType(NetworkCapabilities.TRANSPORT_VPN);
        shadowOf(wifi).addTransportType(NetworkCapabilities.TRANSPORT_WIFI);
        var cell = org.robolectric.shadows.ShadowNetworkCapabilities.newInstance();
        shadowOf(cell).addTransportType(NetworkCapabilities.TRANSPORT_VPN);
        shadowOf(cell).addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR);
        var main = shadowOf(android.os.Looper.getMainLooper());
        String initial = shadowOf(web).getLastEvaluatedJavascript();
        callback.onCapabilitiesChanged(vpn, wifi);
        callback.onCapabilitiesChanged(vpn, wifi);
        main.idleFor(java.time.Duration.ofSeconds(1));
        assertEquals(initial, shadowOf(web).getLastEvaluatedJavascript());
        callback.onCapabilitiesChanged(vpn, cell);
        main.idleFor(java.time.Duration.ofSeconds(1));
        String script = shadowOf(web).getLastEvaluatedJavascript();
        assertTrue(script.contains("pideck-network"));
        assertTrue(script.contains("'online'"));
        assertEquals(ORIGIN, web.getUrl());
        activity.onBackPressed();
        callback.onCapabilitiesChanged(vpn, wifi);
        web.loadUrl("https://other.lab.ts.net:18443/");
        main.idleFor(java.time.Duration.ofSeconds(1));
        assertTrue(shadowOf(web).getLastEvaluatedJavascript().contains("pideck-back"));
        controller.pause().stop().destroy();
        assertFalse(manager.getNetworkCallbacks().contains(callback));
    }

    @Test public void settingsKeepTheWebViewAndDoNotExposeComputerControlsInChat() {
        open();
        assertTrue(web.getSettings().getUserAgentString().contains(" PiDeckSettings/1 "));
        String settings = "pideck-settings://open";
        navigate(settings, false, true, false);
        navigate(settings, true, true, true);
        navigate(settings, true, false, false);
        navigate(settings + "?x=1", true, true, false);
        web.loadUrl("https://other.lab.ts.net:18443/");
        navigate(settings, true, true, false);
        web.loadUrl(ORIGIN);
        assertTrue(web.isShown());
        assertFalse(activity.findViewById(R.id.switch_pc).isShown());
        navigate(settings, true, true, false);
        assertFalse(web.isShown());
        assertTrue(activity.findViewById(R.id.switch_pc).isShown());
        assertTrue(activity.findViewById(R.id.reminders).isShown());
        activity.onBackPressed();
        assertTrue(web.isShown());
        activity.onBackPressed();
        assertTrue(shadowOf(web).getLastEvaluatedJavascript().contains("pideck-back"));
        assertFalse(activity.findViewById(R.id.switch_pc).isShown());
        assertFalse(activity.isFinishing());
        assertSame(web, MainActivityTest.findWebView(activity.findViewById(android.R.id.content)));
        assertTrue(web.isShown());
    }

    @Test public void syncRequiresOptInAndLiveWorkAndStopsAfterSettlingOrReturning() {
        shadowOf(activity.getApplication()).grantPermissions(POST);
        open();
        controller.pause().stop();
        assertNull(shadowOf(activity).getNextStartedService());
        controller.restart().start().resume();
        navigate("pideck-settings://open", true, true, false);
        activity.findViewById(R.id.reminders).performClick();
        activity.findViewById(R.id.back).performClick();
        controller.pause();
        assertTrue(shadowOf(web).getLastEvaluatedJavascript().contains("dataset.sync"));
        shadowOf(web).getLastEvaluatedJavascriptCallback().onReceiveValue("false");
        assertNull(shadowOf(activity).getNextStartedService());
        controller.resume().pause();
        var late = shadowOf(web).getLastEvaluatedJavascriptCallback();
        controller.resume();
        late.onReceiveValue("true");
        assertNull(shadowOf(activity).getNextStartedService());
        for (boolean settled : new boolean[]{true, false}) {
            controller.pause();
            shadowOf(web).getLastEvaluatedJavascriptCallback().onReceiveValue("true");
            Intent sync = shadowOf(activity).getNextStartedService();
            assertEquals(TaskSync.class.getName(), sync.getComponent().getClassName());
            assertNull(sync.getExtras());
            controller.stop();
            if (settled) {
                title("回复已完成 · PiDeck");
                shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(5));
                shadowOf(web).getLastEvaluatedJavascriptCallback().onReceiveValue("false");
            }
            controller.restart().start().resume();
            assertEquals(sync.getComponent(), shadowOf(activity).getNextStoppedService().getComponent());
            assertNull(shadowOf(activity).getNextStoppedService());
        }
    }

    @Test public void syncUsesSeparateSilentPrivateNotificationAndDoesNotRestart() {
        var service = Robolectric.buildService(TaskSync.class).create();
        try {
            TaskSync sync = service.get();
            assertEquals(android.app.Service.START_NOT_STICKY, sync.onStartCommand(new Intent(), 0, 1));
            Notification notice = shadowOf(sync).getLastForegroundNotification();
            assertEquals(Notification.VISIBILITY_SECRET, notice.visibility);
            assertEquals(NotificationManager.IMPORTANCE_LOW, manager.getNotificationChannel(notice.getChannelId()).getImportance());
            assertEquals(activity.getString(R.string.syncing), notice.extras.getCharSequence(Notification.EXTRA_TEXT));
            shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(TaskSync.LIMIT_MS));
            assertTrue(shadowOf(sync).isStoppedBySelf());
        } finally { service.destroy(); }
    }

    @Test public void backgroundTransitionKeepsAskAndCompletionButNotCancelledOrStaleTitles() {
        shadowOf(activity.getApplication()).grantPermissions(POST);
        activity.findViewById(R.id.settings).performClick();
        toggle.performClick();
        activity.findViewById(R.id.back).performClick();
        open();
        controller.pause();
        title("等待回答 · PiDeck");
        assertEquals(0, manager.getActiveNotifications().length);
        controller.stop();
        assertEquals(1, manager.getActiveNotifications().length);
        assertEquals("等待回答", manager.getActiveNotifications()[0].getNotification().extras.getCharSequence(Notification.EXTRA_TEXT));
        title("回复已完成 · PiDeck");
        assertEquals("回复已完成", manager.getActiveNotifications()[0].getNotification().extras.getCharSequence(Notification.EXTRA_TEXT));
        controller.restart().start().resume().pause();
        title("等待回答 · PiDeck");
        title("PiDeck");
        controller.stop();
        assertEquals(0, manager.getActiveNotifications().length);
        controller.restart().start().resume().pause();
        title("回复已完成 · PiDeck");
        controller.resume().pause().stop();
        assertEquals(0, manager.getActiveNotifications().length);
    }

    @Test public void onlyUnseenTaskTitlesPostPrivateLocalStatusAndResumeClears() {
        toggle.performClick();
        var request = shadowOf(activity).getLastRequestedPermission();
        shadowOf(activity.getApplication()).grantPermissions(POST);
        activity.onRequestPermissionsResult(request.requestCode, new String[]{POST}, new int[]{PackageManager.PERMISSION_GRANTED});
        assertTrue(toggle.isChecked());
        open();
        // The page emits a status only for unseen tasks, including on the session list.
        title("回复已完成 · PiDeck");
        assertEquals(1, manager.getActiveNotifications().length);
        assertEquals("回复已完成", manager.getActiveNotifications()[0].getNotification().extras.getCharSequence(Notification.EXTRA_TEXT));
        title("PiDeck");
        assertEquals(0, manager.getActiveNotifications().length);
        controller.pause().stop();
        title("等待确认 · PiDeck private");
        assertEquals(0, manager.getActiveNotifications().length);
        web.loadUrl("https://other.lab.ts.net:18443/");
        title("等待确认 · PiDeck");
        assertEquals(0, manager.getActiveNotifications().length);
        web.loadUrl(ORIGIN);
        for (String text : new String[]{"等待确认", "回复已完成", "回复中断", "已停止生成"}) {
            title(text + " · PiDeck");
            assertEquals(1, manager.getActiveNotifications().length);
            Notification n = manager.getActiveNotifications()[0].getNotification();
            assertEquals(Notification.VISIBILITY_SECRET, n.visibility);
            assertTrue((n.flags & Notification.FLAG_LOCAL_ONLY) != 0);
            assertEquals(activity.getString(R.string.app_name), n.extras.getCharSequence(Notification.EXTRA_TITLE));
            assertEquals(text, n.extras.getCharSequence(Notification.EXTRA_TEXT));
            assertTrue(n.contentIntent.isImmutable());
            Intent intent = shadowOf(n.contentIntent).getSavedIntent();
            assertEquals(MainActivity.class.getName(), intent.getComponent().getClassName());
            assertTrue((intent.getFlags() & Intent.FLAG_ACTIVITY_SINGLE_TOP) != 0);
            assertNull(intent.getData());
            assertNull(intent.getExtras());
        }
        title("PiDeck");
        assertEquals(0, manager.getActiveNotifications().length);
        title("等待确认 · PiDeck");
        assertEquals(1, manager.getActiveNotifications().length);
        controller.restart().start().resume();
        assertEquals(0, manager.getActiveNotifications().length);
        shadowOf(activity.getApplication()).denyPermissions(POST);
        controller.pause().stop();
        title("回复中断 · PiDeck");
        assertEquals(0, manager.getActiveNotifications().length);
    }

    @Test public void taskTapUsesOnlyTheLiveOpaqueKeyAndNeverCarriesTitleOrUrl() {
        shadowOf(activity.getApplication()).grantPermissions(POST);
        toggle.performClick();
        open();
        String key = "a".repeat(32);
        title("回复已完成 · PiDeck #bad");
        assertEquals(0, manager.getActiveNotifications().length);
        title("回复已完成 · PiDeck #" + key);
        var stale = shadowOf(web).getLastEvaluatedJavascriptCallback();
        title("PiDeck");
        stale.onReceiveValue("\"旧会话\"");
        assertEquals(0, manager.getActiveNotifications().length);
        title("回复已完成 · PiDeck #" + key);
        shadowOf(web).getLastEvaluatedJavascriptCallback().onReceiveValue("\"复查布局\"");
        Notification notice = manager.getActiveNotifications()[0].getNotification();
        assertEquals("复查布局", notice.extras.getCharSequence(Notification.EXTRA_TITLE));
        assertEquals("回复已完成", notice.extras.getCharSequence(Notification.EXTRA_TEXT));
        assertEquals(Notification.VISIBILITY_SECRET, notice.visibility);
        Intent tap = shadowOf(notice.contentIntent).getSavedIntent();
        assertNull(tap.getExtras());
        assertNull(tap.getData());
        assertEquals(key, tap.getIdentifier());
        // Opening and closing the notification shade must not invalidate a still-visible notification.
        controller.pause().resume();
        controller.pause().newIntent(tap).resume();
        String script = shadowOf(web).getLastEvaluatedJavascript();
        assertTrue(script.contains("pideck-task"));
        assertTrue(script.contains(key));
        assertFalse(script.contains("复查布局"));
    }

    @Test public void notificationReturnKeepsDeviceLockAndExistingWorkspace() {
        shadowOf(activity.getApplication()).grantPermissions(POST);
        toggle.performClick();
        activity.getSharedPreferences("remote", 0).edit().putBoolean("lock", true).commit();
        open();
        controller.pause().stop();
        title("等待确认 · PiDeck");
        Notification notice = manager.getActiveNotifications()[0].getNotification();
        controller.newIntent(shadowOf(notice.contentIntent).getSavedIntent()).restart().start().resume();
        assertFalse(activity.unlocked());
        assertFalse(web.isShown());
        assertSame(web, MainActivityTest.findWebView(activity.findViewById(android.R.id.content)));
        assertEquals(0, manager.getActiveNotifications().length);
    }

    private boolean choose(boolean camera) {
        return choose(camera, false);
    }

    private boolean choose(boolean camera, boolean document) {
        return web.getWebChromeClient().onShowFileChooser(web, results::add, new FileChooserParams() {
            @Override public int getMode() { return camera || document ? MODE_OPEN : MODE_OPEN_MULTIPLE; }
            @Override public String[] getAcceptTypes() { return new String[]{document ? "" : "image/*"}; }
            @Override public boolean isCaptureEnabled() { return camera; }
            @Override public CharSequence getTitle() { return null; }
            @Override public String getFilenameHint() { return null; }
            @Override public Intent createIntent() { throw new AssertionError(); }
        });
    }

    private void returnFile(Intent data) {
        controller.pause().stop();
        activity.onActivityResult(Workspace.PICK, MainActivity.RESULT_OK, data);
        controller.restart().start().resume();
    }

    @Test public void projectUploadAllowsOneDocumentAndDoesNotChangeChatPicker() {
        open();
        Uri file = Uri.parse("content://documents/file.txt");
        assertTrue(choose(false, true));
        Intent picker = shadowOf(activity).getNextStartedActivityForResult().intent;
        assertEquals("*/*", picker.getType());
        assertFalse(picker.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, true));
        assertFalse(picker.hasExtra(Intent.EXTRA_MIME_TYPES));
        returnFile(new Intent().setData(file));
        assertArrayEquals(new Uri[]{file}, results.get(0));
        assertTrue(choose(false, true));
        var clip = android.content.ClipData.newRawUri("a", file);
        clip.addItem(new android.content.ClipData.Item(file));
        Intent multiple = new Intent();
        multiple.setClipData(clip);
        returnFile(multiple);
        assertNull(results.get(1));
        assertTrue(choose(false));
        returnFile(new Intent().setData(file));
        assertNull(results.get(2));
    }

    private Uri capture() {
        assertTrue(choose(true));
        var started = shadowOf(activity).getNextStartedActivityForResult();
        Intent intent = started.intent;
        assertEquals(Workspace.CAMERA, started.requestCode);
        assertEquals(MediaStore.ACTION_IMAGE_CAPTURE, intent.getAction());
        Uri uri = intent.getParcelableExtra(MediaStore.EXTRA_OUTPUT);
        assertEquals("content", uri.getScheme());
        assertEquals(activity.getPackageName() + ".photos", uri.getAuthority());
        assertEquals(1, intent.getClipData().getItemCount());
        assertEquals(uri, intent.getClipData().getItemAt(0).getUri());
        assertEquals(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION, intent.getFlags());
        return uri;
    }

    private void returned(int result, Intent data) {
        controller.pause().stop();
        activity.onActivityResult(Workspace.CAMERA, result, data);
        controller.restart().start().resume();
    }

    @Test public void deniedCameraDoesNotBreakDocumentPicker() {
        open();
        assertTrue(web.getSettings().getUserAgentString().endsWith(" PiDeckRemote/2"));
        assertTrue(choose(true));
        var request = shadowOf(activity).getLastRequestedPermission();
        assertArrayEquals(new String[]{Manifest.permission.CAMERA}, request.requestedPermissions);
        activity.onRequestPermissionsResult(request.requestCode, request.requestedPermissions, new int[]{PackageManager.PERMISSION_DENIED});
        assertNull(results.get(0));
        assertTrue(choose(false));
        var intent = shadowOf(activity).getNextStartedActivityForResult().intent;
        assertEquals(Intent.ACTION_OPEN_DOCUMENT, intent.getAction());
        assertTrue(intent.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false));
    }

    @Test public void cancelledAndEmptyCapturesDeleteOutputAndDoNotTrustReturnedData() {
        shadowOf(activity.getApplication()).grantPermissions(Manifest.permission.CAMERA);
        open();
        for (int code : new int[]{MainActivity.RESULT_CANCELED, MainActivity.RESULT_OK}) {
            Uri output = capture();
            assertFalse(choose(true));
            returned(code, new Intent().setData(Uri.parse("content://other/photo")));
            assertNull(results.get(results.size() - 1));
            assertFalse(photo(output).exists());
        }
        assertEquals(2, results.size());
    }

    private java.io.File photo(Uri uri) {
        return new java.io.File(activity.getCacheDir(), "photos/" + uri.getLastPathSegment());
    }

    @Test public void cameraGrantStartsCaptureAndNavigationDropsStaleResult() {
        open();
        assertTrue(choose(true));
        var request = shadowOf(activity).getLastRequestedPermission();
        shadowOf(activity.getApplication()).grantPermissions(Manifest.permission.CAMERA);
        activity.onRequestPermissionsResult(request.requestCode, request.requestedPermissions, new int[]{PackageManager.PERMISSION_GRANTED});
        Intent intent = shadowOf(activity).getNextStartedActivityForResult().intent;
        assertEquals(MediaStore.ACTION_IMAGE_CAPTURE, intent.getAction());
        Uri output = intent.getParcelableExtra(MediaStore.EXTRA_OUTPUT);
        assertTrue(photo(output).exists());
        web.getWebViewClient().onPageStarted(web, ORIGIN, null);
        assertFalse(photo(output).exists());
        returned(MainActivity.RESULT_OK, null);
        assertEquals(1, results.size());
        assertNull(results.get(0));
    }

    @Test public void providerServesOnlyExactLiveOutputAndSealsBeforeUnlock() throws Exception {
        shadowOf(activity.getApplication()).grantPermissions(Manifest.permission.CAMERA);
        open();
        Uri output = capture();
        CameraPhoto provider = new CameraPhoto();
        assertEquals("image/jpeg", provider.getType(output));
        assertThrows(java.io.FileNotFoundException.class, () -> provider.openFile(Uri.withAppendedPath(output, "other"), "rw"));
        assertThrows(java.io.FileNotFoundException.class, () -> provider.openFile(output.buildUpon().query("extra").build(), "r"));
        try (var fd = provider.openFile(output, "w")) { assertNotNull(fd); }
        controller.pause().stop();
        activity.onActivityResult(Workspace.CAMERA, MainActivity.RESULT_OK, null);
        assertThrows(java.io.FileNotFoundException.class, () -> provider.openFile(output, "w"));
        assertTrue(results.isEmpty());
        controller.restart().start().resume();
        assertNull(results.get(0));
        assertNull(provider.getType(output));
        assertThrows(java.io.FileNotFoundException.class, () -> provider.openFile(output, "r"));
    }

    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
    public void jpegSurvivesFurtherPicksButLockedResultWaitsAndCloseDeletesBoth() throws Exception {
        shadowOf(activity.getApplication()).grantPermissions(Manifest.permission.CAMERA);
        open();
        Uri first = capture();
        try (var stream = new java.io.FileOutputStream(photo(first))) {
            assertTrue(Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 90, stream));
        }
        returned(MainActivity.RESULT_OK, new Intent().setData(Uri.parse("content://other/photo")));
        assertArrayEquals(new Uri[]{first}, results.get(0));
        Uri second = capture();
        java.nio.file.Files.copy(photo(first).toPath(), photo(second).toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        activity.getSharedPreferences("remote", 0).edit().putBoolean("lock", true).commit();
        returned(MainActivity.RESULT_OK, null);
        assertFalse(activity.unlocked());
        assertEquals(1, results.size());
        assertTrue(photo(first).exists());
        controller.pause().stop().destroy();
        assertNull(results.get(1));
        assertNull(new CameraPhoto().getType(first));
        assertFalse(photo(first).exists());
        assertFalse(photo(second).exists());
    }
}
