package app.pideck.remote;

import static org.junit.Assert.*;
import static org.robolectric.Shadows.shadowOf;

import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.EditText;
import android.widget.TextView;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;
import org.robolectric.shadows.ShadowAlertDialog;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35, qualifiers = "zh-rCN-w390dp-h844dp-mdpi")
public class MainActivityTest {
    private static final String SAMPLE = "http://192.168.1.4:48120";

    @Test public void untrustedQrAndTypedUrlsStayOnHome() {
        try (var controller = Robolectric.buildActivity(MainActivity.class).setup()) {
            MainActivity activity = controller.get();
            ((EditText) activity.findViewById(R.id.address)).setText("https://example.org");
            activity.findViewById(R.id.connect).performClick();
            assertEquals(View.VISIBLE, activity.findViewById(R.id.error).getVisibility());
            activity.findViewById(R.id.scan).performClick();
            var scan = shadowOf(activity).getNextStartedActivityForResult();
            assertEquals("QR_CODE", scan.intent.getStringExtra("SCAN_FORMATS"));
            controller.pause().stop();
            activity.onActivityResult(scan.requestCode, MainActivity.RESULT_OK, new Intent().putExtra("SCAN_RESULT", "file:///local"));
            controller.restart().start().resume();
            assertEquals(activity.getString(R.string.invalid), ((TextView)activity.findViewById(R.id.error)).getText().toString());
            assertFalse(activity.getSharedPreferences("remote", 0).contains("recent"));
        }
    }

    @Test public void scannedComputerReopensWithoutReplayingPairCode() {
        try (var controller = Robolectric.buildActivity(MainActivity.class).setup()) {
            MainActivity activity = controller.get();
            String origin = "https://desk.lab.ts.net:18443";
            String link = origin + "/#pair=00001234";
            activity.findViewById(R.id.scan).performClick();
            var scan = shadowOf(activity).getNextStartedActivityForResult();
            controller.pause().stop();
            activity.onActivityResult(scan.requestCode, MainActivity.RESULT_OK, new Intent().putExtra("SCAN_RESULT", link));
            controller.restart().start().resume();
            View root = activity.findViewById(android.R.id.content);
            assertEquals(link, shadowOf(findWebView(root)).getLastLoadedUrl());
            assertEquals(origin, activity.getSharedPreferences("remote", 0).getString("recent", ""));
            activity.onBackPressed();
            ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            shadowOf(android.os.Looper.getMainLooper()).idle();
            ViewGroup history = activity.findViewById(R.id.history);
            ((ViewGroup) history.getChildAt(1)).getChildAt(0).performClick();
            assertEquals(origin + "/", shadowOf(findWebView(root)).getLastLoadedUrl());
        }
    }

    @Test public void coldStartWithDeviceLockHidesHomeAndDefersScans() {
        try (var controller = Robolectric.buildActivity(MainActivity.class)) {
            MainActivity activity = controller.get();
            activity.getSharedPreferences("remote", 0).edit().putBoolean("lock", true).commit();
            controller.setup();
            assertFalse(activity.unlocked());
            assertFalse(activity.findViewById(R.id.scan).isShown());
            activity.onActivityResult(1, MainActivity.RESULT_OK, new Intent().putExtra("SCAN_RESULT", SAMPLE));
            controller.pause().resume();
            assertNull(findWebView(activity.findViewById(android.R.id.content)));
            assertFalse(activity.getSharedPreferences("remote", 0).contains("recent"));
        }
    }

    @Test public void lanNeedsConsentAndStoresOnlyOrigin() {
        try (var controller = Robolectric.buildActivity(MainActivity.class).setup()) {
            MainActivity activity = controller.get();
            String url = SAMPLE + "/#pair=12345678";
            EditText field = activity.findViewById(R.id.address);
            field.setText(url);
            activity.findViewById(R.id.connect).performClick();
            assertEquals("", field.getText().toString());
            var prefs = activity.getSharedPreferences("remote", Context.MODE_PRIVATE);
            assertFalse(prefs.contains("recent"));
            AlertDialog consent = ShadowAlertDialog.getLatestAlertDialog();
            assertTrue(consent.isShowing());
            consent.getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            shadowOf(android.os.Looper.getMainLooper()).idle();
            assertEquals(SAMPLE, prefs.getString("recent", ""));
            WebView web = findWebView(activity.findViewById(android.R.id.content));
            assertNotNull(web);
            assertEquals(url, shadowOf(web).getLastLoadedUrl());
            assertFalse(web.getSettings().getAllowFileAccess());
            assertFalse(web.getSettings().getAllowContentAccess());
            activity.onBackPressed();
            ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            shadowOf(android.os.Looper.getMainLooper()).idle();
            assertNotNull(activity.findViewById(R.id.scan));
        }
    }

    @Test public void slowOpenOnlyTimesOutInForegroundAndRetryRequiresNewLANConsentWithoutPairCode() {
        try (var controller = Robolectric.buildActivity(MainActivity.class).setup()) {
            MainActivity activity = controller.get();
            ((EditText) activity.findViewById(R.id.address)).setText(SAMPLE + "/#pair=12345678");
            activity.findViewById(R.id.connect).performClick();
            ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            var main = shadowOf(android.os.Looper.getMainLooper());
            main.idle();
            View root = activity.findViewById(android.R.id.content);
            WebView original = findWebView(root);
            assertNotNull(original);
            controller.pause().stop();
            main.idleFor(java.time.Duration.ofSeconds(31));
            controller.restart().start().resume();
            assertSame(original, findWebView(root));
            main.idleFor(java.time.Duration.ofSeconds(31));
            assertNull(findWebView(root));
            activity.findViewById(R.id.retry).performClick();
            assertNull(findWebView(root));
            ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            main.idle();
            WebView retry = findWebView(root);
            assertEquals(SAMPLE + "/", shadowOf(retry).getLastLoadedUrl());
            retry.getWebViewClient().onPageFinished(retry, SAMPLE + "/");
            main.idleFor(java.time.Duration.ofSeconds(31));
            assertSame(retry, findWebView(root));
        }
    }

    @Test public void checkRequiresConsentAndCancelLeavesHistoryUntouched() {
        try (var controller = Robolectric.buildActivity(MainActivity.class)) {
            MainActivity activity = controller.get();
            activity.getSharedPreferences("remote", 0).edit().putString("recent", SAMPLE).commit();
            controller.setup();
            ViewGroup history = activity.findViewById(R.id.history);
            TextView entry = history.findViewWithTag(SAMPLE);
            TextView check = (TextView) history.getChildAt(history.getChildCount() - 1);
            assertEquals(activity.getString(R.string.check_computers), check.getText().toString());
            check.performClick();
            AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
            assertTrue(dialog.isShowing());
            dialog.getButton(AlertDialog.BUTTON_NEGATIVE).performClick();
            shadowOf(android.os.Looper.getMainLooper()).idle();
            assertTrue(check.isEnabled());
            assertEquals(SAMPLE, entry.getText().toString());
            assertNull(findWebView(activity.findViewById(android.R.id.content)));
        }
    }

    static WebView findWebView(View v) {
        if (v instanceof WebView web) return web;
        if (v instanceof ViewGroup group) {
            for (int i = 0; i < group.getChildCount(); i++) {
                WebView found = findWebView(group.getChildAt(i));
                if (found != null) return found;
            }
        }
        return null;
    }

    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
    public void compact() throws IOException { render(320, 640, "compact"); }

    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE) @Config(qualifiers = "zh-rCN-w390dp-h844dp-night-mdpi")
    public void dark() throws IOException { render(390, 844, "dark"); }

    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
    public void tablet() throws IOException {
        render(760, 640, "tablet");
        render(761, 640, "tablet-wide");
    }

    private void render(int width, int height, String name) throws IOException {
        try (var controller = Robolectric.buildActivity(MainActivity.class)) {
            MainActivity activity = controller.get();
            activity.getSharedPreferences("remote", 0).edit().putString("recent", "https://long-desktop-name.large-network.ts.net:18443\n" + SAMPLE).commit();
            controller.setup();
            View root = activity.findViewById(android.R.id.content);
            ViewGroup history = activity.findViewById(R.id.history);
            ((ViewGroup) history.getChildAt(1)).getChildAt(0).performClick();
            WebView web = findWebView(root);
            var client = web.getWebViewClient();
            String url = shadowOf(web).getLastLoadedUrl();
            client.onPageFinished(web, url);
            activity.onBackPressed();
            ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            shadowOf(android.os.Looper.getMainLooper()).idle();
            history = activity.findViewById(R.id.history);
            ((ViewGroup) history.getChildAt(2)).getChildAt(0).performClick();
            ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            shadowOf(android.os.Looper.getMainLooper()).idle();
            WebView lan = findWebView(root);
            lan.getWebViewClient().onRenderProcessGone(lan, null);
            client.onPageFinished(web, url);
            history = activity.findViewById(R.id.history);
            assertTrue(((TextView)((ViewGroup) history.getChildAt(1)).getChildAt(0)).getText().toString().endsWith(activity.getString(R.string.last_failed)));
            assertTrue(((TextView)((ViewGroup) history.getChildAt(2)).getChildAt(0)).getText().toString().endsWith(activity.getString(R.string.last_opened)));
            android.widget.ScrollView scroll = (android.widget.ScrollView) history.getParent().getParent();
            // The home width cap updates padding during the first layout pass.
            for (int pass = 0; pass < 2; pass++) {
                scroll.requestLayout();
                root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY));
                root.layout(0, 0, width, height);
            }
            View connect = activity.findViewById(R.id.connect);
            assertTrue(connect.getWidth() <= Math.min(width, 521) && connect.getHeight() >= 48);
            if (width < 760) screenshot(root, name);
            scroll.scrollTo(0, scroll.getChildAt(0).getHeight());
            android.widget.Switch reminders = activity.findViewById(R.id.reminders);
            assertTrue(reminders.getHeight() >= 48);
            assertTrue(reminders.getBottom() - scroll.getScrollY() <= height);
            if (width == 390) {
                shadowOf(activity.getApplication()).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS);
                reminders.performClick();
                assertTrue(reminders.isChecked());
                reminders.jumpDrawablesToCurrentState();
            }
            screenshot(root, name + "-settings");
        }
    }

    private void screenshot(View root, String name) throws IOException {
        Bitmap bitmap = Bitmap.createBitmap(root.getWidth(), root.getHeight(), Bitmap.Config.ARGB_8888);
        bitmap.eraseColor(root.getContext().getColor(R.color.paper));
        root.draw(new Canvas(bitmap));
        File dir = new File("../../.nsh/android-preview");
        assertTrue(dir.isDirectory() || dir.mkdirs());
        try (FileOutputStream out = new FileOutputStream(new File(dir, name + ".png"))) {
            assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG, 100, out));
        }
    }
}
