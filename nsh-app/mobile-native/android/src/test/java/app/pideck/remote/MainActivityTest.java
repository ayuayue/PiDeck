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
import android.view.WindowInsets;
import android.webkit.WebView;
import android.widget.EditText;
import android.widget.ScrollView;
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

    @Test public void firstConnectionHelpKeepsManualEntryAndDoesNotStartPairing() {
        try (var controller = Robolectric.buildActivity(MainActivity.class)) {
            MainActivity activity = controller.get();
            var prefs = activity.getSharedPreferences("remote", 0);
            prefs.edit().putString("recent", "invalid").commit();
            controller.setup();
            assertTrue(activity.findViewById(R.id.guide).isShown());
            assertTrue(activity.findViewById(R.id.manual).isShown());
            assertFalse(activity.findViewById(R.id.history).isShown());
            EditText address = activity.findViewById(R.id.address);
            address.setText(SAMPLE);
            activity.findViewById(R.id.connection_help).performClick();
            AlertDialog help = ShadowAlertDialog.getLatestAlertDialog();
            assertTrue(help.isShowing());
            TextView message = help.findViewById(android.R.id.message);
            assertEquals(activity.getString(R.string.connection_steps), message.getText().toString());
            accept(help, AlertDialog.BUTTON_POSITIVE);
            assertFalse(help.isShowing());
            assertEquals(SAMPLE, address.getText().toString());
            assertEquals("invalid", prefs.getString("recent", ""));
            assertNull(shadowOf(activity).getNextStartedActivityForResult());
            assertNull(findWebView(activity.findViewById(android.R.id.content)));
            activity.findViewById(R.id.connect).performClick();
            assertTrue(ShadowAlertDialog.getLatestAlertDialog().isShowing());
        }
    }

    @Test public void returningUserCanReconnectDirectlyAndRecoverGuideAfterRemoval() {
        try (var controller = Robolectric.buildActivity(MainActivity.class)) {
            MainActivity activity = controller.get();
            String origin = "https://desk.lab.ts.net:18443";
            activity.getSharedPreferences("remote", 0).edit().putString("recent", origin).commit();
            controller.setup();
            assertFalse(activity.findViewById(R.id.guide).isShown());
            assertFalse(activity.findViewById(R.id.manual).isShown());
            View root = activity.findViewById(android.R.id.content);
            activity.findViewById(R.id.reconnect).performClick();
            assertTrue(activity.findViewById(R.id.connection_progress).isShown());
            activity.findViewById(R.id.cancel_connection).performClick();
            assertNull(findWebView(root));
            assertFalse(activity.findViewById(R.id.retry).isShown());
            activity.findViewById(R.id.reconnect).performClick();
            WebView web = findWebView(root);
            assertEquals(origin + "/", shadowOf(web).getLastLoadedUrl());
            web.getWebViewClient().onRenderProcessGone(web, null);
            activity.findViewById(R.id.connection_help).performClick();
            accept(ShadowAlertDialog.getLatestAlertDialog(), AlertDialog.BUTTON_POSITIVE);
            assertTrue(activity.findViewById(R.id.retry).isShown());
            activity.findViewById(R.id.settings).performClick();
            root.findViewWithTag("remove:" + origin).performClick();
            accept(ShadowAlertDialog.getLatestAlertDialog(), AlertDialog.BUTTON_POSITIVE);
            assertTrue(activity.findViewById(R.id.guide).isShown());
            assertTrue(activity.findViewById(R.id.manual).isShown());
        }
    }

    @Test public void scannerLaunchesAndRequestsCamera() {
        try (var controller = Robolectric.buildActivity(MainActivity.class).setup()) {
            MainActivity activity = controller.get();
            activity.findViewById(R.id.scan).performClick();
            Intent intent = shadowOf(activity).getNextStartedActivityForResult().intent;
            try (var scan = Robolectric.buildActivity(com.journeyapps.barcodescanner.CaptureActivity.class, intent).setup()) {
                assertArrayEquals(new String[]{android.Manifest.permission.CAMERA},
                        shadowOf(scan.get()).getLastRequestedPermission().requestedPermissions);
            }
        }
    }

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
            activity.showSettings(true);
            activity.findViewById(R.id.switch_pc).performClick();
            ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            shadowOf(android.os.Looper.getMainLooper()).idle();
            activity.findViewById(R.id.reconnect).performClick();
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
            activity.showSettings(true);
            activity.findViewById(R.id.switch_pc).performClick();
            ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            shadowOf(android.os.Looper.getMainLooper()).idle();
            assertNotNull(activity.findViewById(R.id.scan));
        }
    }

    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
    public void slowOpenOnlyTimesOutInForegroundAndRetryRequiresNewLANConsentWithoutPairCode() throws IOException {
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
            assertTrue(activity.findViewById(R.id.connection_progress).isShown());
            View progress = activity.findViewById(R.id.connection_progress);
            layoutHome(root, progress, 320, 640);
            assertTrue(activity.findViewById(R.id.cancel_connection).getBottom() <= progress.getHeight());
            screenshot(root, "compact-connecting");
            main.idleFor(java.time.Duration.ofSeconds(13));
            assertNull(findWebView(root));
            assertEquals(activity.getString(R.string.connection_timeout),
                    ((TextView) activity.findViewById(R.id.error)).getText().toString());
            layoutHome(root, activity.findViewById(R.id.error), 320, 640);
            assertTrue(activity.findViewById(R.id.retry).isShown());
            screenshot(root, "compact-timeout");
            activity.findViewById(R.id.retry).performClick();
            assertNull(findWebView(root));
            ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            main.idle();
            WebView retry = findWebView(root);
            assertEquals(SAMPLE + "/", shadowOf(retry).getLastLoadedUrl());
            retry.getWebViewClient().onPageFinished(retry, SAMPLE + "/");
            assertFalse(activity.findViewById(R.id.connection_progress).isShown());
            main.idleFor(java.time.Duration.ofSeconds(31));
            assertSame(retry, findWebView(root));
        }
    }

    @Test public void checkRequiresConsentAndCancelLeavesHistoryUntouched() {
        try (var controller = Robolectric.buildActivity(MainActivity.class)) {
            MainActivity activity = controller.get();
            activity.getSharedPreferences("remote", 0).edit().putString("recent", SAMPLE).commit();
            controller.setup();
            activity.findViewById(R.id.settings).performClick();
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

    private AlertDialog rename(MainActivity activity, String origin) {
        ViewGroup history = activity.findViewById(R.id.history);
        if (!history.isShown()) activity.findViewById(R.id.settings).performClick();
        history.findViewWithTag("rename:" + origin).performClick();
        AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
        assertTrue(dialog.isShowing());
        return dialog;
    }

    private void accept(AlertDialog dialog, int button) {
        dialog.getButton(button).performClick();
        shadowOf(android.os.Looper.getMainLooper()).idle();
    }

    @Test public void localNamePreservesAddressStatusConsentAndPortIsolation() {
        String other = "http://192.168.1.4:48121";
        try (var controller = Robolectric.buildActivity(MainActivity.class)) {
            MainActivity activity = controller.get();
            var prefs = activity.getSharedPreferences("remote", 0);
            prefs.edit().putString("recent", other + "\n" + SAMPLE).commit();
            controller.setup();
            View root = activity.findViewById(android.R.id.content);
            RecentButton entry = root.findViewWithTag(SAMPLE);
            entry.setCheck("10:20 · " + activity.getString(R.string.online));
            AlertDialog dialog = rename(activity, SAMPLE);
            EditText name = dialog.findViewById(R.id.computer_name);
            for (String bad : new String[]{SAMPLE + "/#pair=00123456", "00123456", "a".repeat(33)}) {
                name.setText(bad);
                assertFalse(dialog.getButton(AlertDialog.BUTTON_POSITIVE).isEnabled());
            }
            name.setText("  书房  ");
            accept(dialog, AlertDialog.BUTTON_POSITIVE);
            assertEquals("书房\n" + SAMPLE + "\n10:20 · " + activity.getString(R.string.online), entry.getText().toString());
            assertEquals(other, ((TextView) root.findViewWithTag(other)).getText().toString());
            assertEquals(other + "\n" + SAMPLE, prefs.getString("recent", ""));
            assertFalse(prefs.getAll().toString().contains("00123456"));
            dialog = rename(activity, SAMPLE);
            ((EditText) dialog.findViewById(R.id.computer_name)).setText("办公室");
            accept(dialog, AlertDialog.BUTTON_NEGATIVE);
            entry.setCheck(activity.getString(R.string.checking));
            assertTrue(entry.getText().toString().startsWith("书房\n" + SAMPLE));
            entry.performClick();
            assertNull(findWebView(root));
            accept(ShadowAlertDialog.getLatestAlertDialog(), AlertDialog.BUTTON_POSITIVE);
            assertEquals(SAMPLE + "/", shadowOf(findWebView(root)).getLastLoadedUrl());
            activity.showSettings(true);
            activity.findViewById(R.id.switch_pc).performClick();
            accept(ShadowAlertDialog.getLatestAlertDialog(), AlertDialog.BUTTON_POSITIVE);
            controller.recreate();
            activity = controller.get();
            dialog = rename(activity, SAMPLE);
            name = dialog.findViewById(R.id.computer_name);
            assertEquals("书房", name.getText().toString());
            name.setText("办公室");
            accept(dialog, AlertDialog.BUTTON_POSITIVE);
            assertTrue(prefs.getAll().containsValue("办公室"));
            accept(rename(activity, SAMPLE), AlertDialog.BUTTON_NEUTRAL);
            assertFalse(prefs.getAll().containsValue("办公室"));
            assertEquals(SAMPLE, ((TextView) activity.findViewById(R.id.history).findViewWithTag(SAMPLE)).getText().toString());
        }
    }

    @Test public void lockDismissesNameEditorAndRejectsDelayedSave() {
        try (var controller = Robolectric.buildActivity(MainActivity.class)) {
            MainActivity activity = controller.get();
            var prefs = activity.getSharedPreferences("remote", 0);
            prefs.edit().putString("recent", SAMPLE).commit();
            controller.setup();
            prefs.edit().putBoolean("lock", true).commit();
            AlertDialog editor = rename(activity, SAMPLE);
            assertTrue((editor.getWindow().getAttributes().flags & android.view.WindowManager.LayoutParams.FLAG_SECURE) != 0);
            ((EditText) editor.findViewById(R.id.computer_name)).setText("Office");
            controller.pause().stop();
            assertFalse(editor.isShowing());
            accept(editor, AlertDialog.BUTTON_POSITIVE);
            assertFalse(prefs.getAll().containsValue("Office"));
            assertFalse(activity.unlocked());
        }
    }

    @Test public void removingAndEvictingComputersDropsOnlyTheirNames() {
        try (var controller = Robolectric.buildActivity(MainActivity.class)) {
            MainActivity activity = controller.get();
            String first = "https://first.lab.ts.net:18443";
            var prefs = activity.getSharedPreferences("remote", 0);
            StringBuilder list = new StringBuilder(first);
            for (int i = 1; i <= 8; i++) list.append("\nhttp://10.0.0.1:").append(i);
            prefs.edit().putString("recent", list + "\n" + SAMPLE).commit();
            controller.setup();
            for (String origin : new String[]{first, SAMPLE}) {
                AlertDialog dialog = rename(activity, origin);
                ((EditText) dialog.findViewById(R.id.computer_name)).setText(origin.equals(first) ? "Office" : "Home");
                accept(dialog, AlertDialog.BUTTON_POSITIVE);
            }
            activity.findViewById(R.id.back).performClick();
            ((EditText) activity.findViewById(R.id.address)).setText("https://new.lab.ts.net:18443/#pair=12345678");
            activity.findViewById(R.id.connect).performClick();
            assertFalse(prefs.getAll().toString().contains("12345678"));
            assertFalse(prefs.getAll().containsValue("Home"));
            assertTrue(prefs.getAll().containsValue("Office"));
            activity.showSettings(true);
            activity.findViewById(R.id.switch_pc).performClick();
            accept(ShadowAlertDialog.getLatestAlertDialog(), AlertDialog.BUTTON_POSITIVE);
            activity.findViewById(R.id.settings).performClick();
            activity.findViewById(R.id.history).findViewWithTag("remove:" + first).performClick();
            accept(ShadowAlertDialog.getLatestAlertDialog(), AlertDialog.BUTTON_POSITIVE);
            assertFalse(prefs.getAll().containsValue("Office"));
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

    private void renderFirstConnection(int width, int height, String name) throws IOException {
        try (var controller = Robolectric.buildActivity(MainActivity.class)) {
            MainActivity activity = controller.get();
            activity.getSharedPreferences("remote", 0).edit().remove("recent").commit();
            controller.setup();
            View root = activity.findViewById(android.R.id.content);
            View help = activity.findViewById(R.id.connection_help);
            ScrollView scroll = (ScrollView) activity.findViewById(R.id.connect).getParent().getParent();
            layoutHome(root, scroll, width, height);
            screenshot(root, name + "-first");
            View gear = activity.findViewById(R.id.settings);
            assertTrue(gear.getHeight() >= 48 && gear.getRight() <= help.getLeft());
            assertTrue(((View) gear.getParent()).getBottom() >= height - 32);
            for (int id : new int[]{R.id.connection_help, R.id.scan, R.id.address, R.id.connect}) {
                View action = activity.findViewById(id);
                assertTrue(action.isShown() && action.getWidth() >= 48 && action.getHeight() >= 48);
                assertTrue(action.getBottom() <= height);
            }
            assertTrue(activity.findViewById(R.id.scan).getWidth() <= 521);
            if (width >= 760) return;
            help.performClick();
            AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
            View panel = dialog.getWindow().getDecorView();
            panel.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.AT_MOST));
            panel.layout(0, 0, width, panel.getMeasuredHeight());
            screenshot(panel, name + "-help");
            TextView message = dialog.findViewById(android.R.id.message);
            View parent = (View) message.getParent();
            while (!(parent instanceof ScrollView)) parent = (View) parent.getParent();
            ScrollView body = (ScrollView) parent;
            body.scrollTo(0, body.getChildAt(0).getHeight());
            android.graphics.Rect bounds = new android.graphics.Rect();
            message.getDrawingRect(bounds);
            body.offsetDescendantRectToMyCoords(message, bounds);
            assertTrue(bounds.bottom - body.getScrollY() <= body.getHeight());
            assertTrue(dialog.getButton(AlertDialog.BUTTON_POSITIVE).getHeight() >= 48);
            if (width == 320) {
                assertTrue(body.getScrollY() > 0);
                screenshot(panel, name + "-help-end");
            }
            accept(dialog, AlertDialog.BUTTON_POSITIVE);
            EditText address = activity.findViewById(R.id.address);
            // A focused field starts a scroll animation on resize. Render its settled position.
            scroll.setSmoothScrollingEnabled(false);
            address.requestFocus();
            address.setText("https://desk.lab.ts.net:18443");
            layoutHome(root, scroll, width, height - 240);
            View connect = activity.findViewById(R.id.connect);
            assertTrue(address.hasFocus());
            assertTrue(address.getBottom() - scroll.getScrollY() <= scroll.getHeight());
            connect.requestRectangleOnScreen(new android.graphics.Rect(0, 0, connect.getWidth(), connect.getHeight() + 16), true);
            screenshot(root, name + "-manual");
            assertTrue(address.getTop() >= scroll.getScrollY());
            assertTrue(connect.getBottom() - scroll.getScrollY() <= scroll.getHeight());
        }
    }

    private void layoutHome(View root, View scroll, int width, int height) {
        // The home width cap updates padding during the first layout pass.
        for (int pass = 0; pass < 2; pass++) {
            scroll.requestLayout();
            root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY));
            root.layout(0, 0, width, height);
        }
    }

    private void render(int width, int height, String name) throws IOException {
        renderFirstConnection(width, height, name);
        try (var controller = Robolectric.buildActivity(MainActivity.class)) {
            MainActivity activity = controller.get();
            activity.getSharedPreferences("remote", 0).edit().putString("recent", "https://long-desktop-name.large-network.ts.net:18443\n" + SAMPLE).commit();
            controller.setup();
            View root = activity.findViewById(android.R.id.content);
            activity.findViewById(R.id.reconnect).performClick();
            WebView web = findWebView(root);
            View connecting = activity.findViewById(R.id.connection_progress);
            layoutHome(root, connecting, width, height);
            assertTrue(connecting.isShown());
            assertTrue(activity.findViewById(R.id.cancel_connection).getBottom() <= connecting.getHeight());
            screenshot(root, name + "-connecting");
            var client = web.getWebViewClient();
            String url = shadowOf(web).getLastLoadedUrl();
            client.onPageFinished(web, url);
            assertNull(activity.findViewById(R.id.settings));
            layoutHome(root, web, width, height);
            screenshot(root, name + "-connected");
            // ShadowWebView does not lay out a renderer. Check its actual native viewport.
            View viewport = activity.findViewById(R.id.workbench);
            assertSame(viewport, web.getParent());
            assertEquals(0, viewport.getTop());
            assertEquals(height, viewport.getHeight());
            if (width < 760) {
                View shell = ((ViewGroup) root).getChildAt(0);
                var ime = new WindowInsets.Builder().setVisible(WindowInsets.Type.ime(), true)
                        .setInsets(WindowInsets.Type.ime(), android.graphics.Insets.of(0, 0, 0, 240));
                shell.dispatchApplyWindowInsets(ime.build());
                layoutHome(root, viewport, width, height);
                assertEquals(height - 240, viewport.getHeight());
                shell.dispatchApplyWindowInsets(new WindowInsets.Builder().setVisible(WindowInsets.Type.ime(), false).build());
                layoutHome(root, viewport, width, height);
                assertEquals(height, viewport.getHeight());
            }
            activity.showSettings(true);
            shadowOf(web).getLastEvaluatedJavascriptCallback().onReceiveValue("\"\"");
            layoutHome(root, activity.findViewById(R.id.current_pc), width, height);
            assertTrue(activity.findViewById(R.id.automatic).isShown());
            screenshot(root, name + "-connected-settings");
            activity.findViewById(R.id.switch_pc).performClick();
            ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            shadowOf(android.os.Looper.getMainLooper()).idle();
            ViewGroup history = activity.findViewById(R.id.history);
            activity.findViewById(R.id.settings).performClick();
            ((ViewGroup) history.getChildAt(2)).getChildAt(0).performClick();
            ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            shadowOf(android.os.Looper.getMainLooper()).idle();
            WebView lan = findWebView(root);
            lan.getWebViewClient().onRenderProcessGone(lan, null);
            client.onPageFinished(web, url);
            history = activity.findViewById(R.id.history);
            assertTrue(((TextView)((ViewGroup) history.getChildAt(1)).getChildAt(0)).getText().toString().endsWith(activity.getString(R.string.last_failed)));
            assertTrue(((TextView)((ViewGroup) history.getChildAt(2)).getChildAt(0)).getText().toString().endsWith(activity.getString(R.string.last_opened)));
            ScrollView home = (ScrollView) activity.findViewById(R.id.connect).getParent().getParent();
            layoutHome(root, home, width, height);
            View connect = activity.findViewById(R.id.connect);
            assertTrue(connect.getWidth() <= Math.min(width, 521) && connect.getHeight() >= 48);
            if (width < 760) screenshot(root, name);
            activity.findViewById(R.id.settings).performClick();
            RecentButton entry = history.findViewWithTag(SAMPLE);
            entry.setCheck("10:20 · " + activity.getString(R.string.online));
            AlertDialog editor = rename(activity, SAMPLE);
            String longName = "工作室的设计电脑 · Desktop for projects";
            ((EditText) editor.findViewById(R.id.computer_name)).setText(longName);
            accept(editor, AlertDialog.BUTTON_POSITIVE);
            assertTrue(entry.getText().toString().startsWith(longName + "\n" + SAMPLE));
            assertTrue(entry.getText().toString().contains(activity.getString(R.string.online)));
            assertTrue(entry.getText().toString().endsWith(activity.getString(R.string.last_failed)));
            ScrollView scroll = (ScrollView) history.getParent().getParent();
            layoutHome(root, scroll, width, height);
            assertFalse(activity.findViewById(R.id.scan).isShown());
            android.widget.Switch reminders = activity.findViewById(R.id.reminders);
            assertTrue(reminders.getHeight() >= 48);
            assertTrue(reminders.getBottom() - scroll.getScrollY() <= height);
            if (width == 390) {
                shadowOf(activity.getApplication()).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS);
                reminders.performClick();
                assertTrue(reminders.isChecked());
                reminders.jumpDrawablesToCurrentState();
            }
            for (String prefix : new String[]{"rename:", "remove:"}) {
                TextView action = history.findViewWithTag(prefix + SAMPLE);
                assertTrue(action.getHeight() >= 48 && action.getWidth() >= 48);
                assertEquals(1, action.getLineCount());
            }
            for (int line = 0; line < entry.getLineCount(); line++) assertEquals(0, entry.getLayout().getEllipsisCount(line));
            screenshot(root, name + "-settings");
            scroll.scrollTo(0, scroll.getChildAt(0).getHeight());
            screenshot(root, name + "-history");
            if (width < 760) {
                editor = rename(activity, SAMPLE);
                View panel = editor.getWindow().getDecorView();
                panel.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                        View.MeasureSpec.makeMeasureSpec(height - 240, View.MeasureSpec.AT_MOST));
                panel.layout(0, 0, width, panel.getMeasuredHeight());
                screenshot(panel, name + "-rename");
                EditText field = editor.findViewById(R.id.computer_name);
                if (width == 320) assertTrue(field.getLineCount() > 1);
                assertTrue(field.getLineCount() <= field.getMaxLines());
                for (int button : new int[]{AlertDialog.BUTTON_POSITIVE, AlertDialog.BUTTON_NEGATIVE, AlertDialog.BUTTON_NEUTRAL}) {
                    TextView action = editor.getButton(button);
                    assertTrue(action.getHeight() >= 48 && action.getWidth() >= 48);
                    assertEquals(1, action.getLineCount());
                }
            }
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
