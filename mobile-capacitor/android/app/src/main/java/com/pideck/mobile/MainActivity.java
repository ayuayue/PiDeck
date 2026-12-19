package com.pideck.mobile;

import android.app.AlertDialog;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "PiDeck";
    private boolean presentingCrash;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Must run before super.onCreate: BridgeActivity consumes the registered plugin list
        // while it builds the bridge.
        registerPlugin(AppUpdaterPlugin.class);
        registerPlugin(RelayHttpPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // The barcode plugin posts startScan onto the UI thread and does not catch. That
        // exception used to kill the process before the page could show it.
        installCrashGuard();
    }

    private void installCrashGuard() {
        Thread.setDefaultUncaughtExceptionHandler((thread, throwable) -> {
            Log.e(TAG, "Uncaught exception on " + thread.getName(), throwable);
            if (thread == Looper.getMainLooper().getThread()) return;
            runOnUiThread(() -> presentCrash(throwable));
        });
        new Handler(Looper.getMainLooper()).post(this::guardMainLooper);
    }

    private void guardMainLooper() {
        while (true) {
            try {
                Looper.loop();
                return;
            } catch (Throwable throwable) {
                Log.e(TAG, "UI exception", throwable);
                presentCrash(throwable);
            }
        }
    }

    private void presentCrash(Throwable throwable) {
        if (presentingCrash || isFinishing() || isDestroyed()) return;
        presentingCrash = true;
        try {
            String text = crashText(throwable);
            restoreWebView(text);
            new AlertDialog.Builder(this)
                .setTitle("PiDeck")
                .setMessage(text)
                .setPositiveButton(android.R.string.ok, null)
                .setOnDismissListener(dialog -> presentingCrash = false)
                .show();
        } catch (Throwable error) {
            presentingCrash = false;
            Log.e(TAG, "Could not show crash dialog", error);
        }
    }

    private void restoreWebView(String text) {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        WebView web = getBridge().getWebView();
        web.setBackgroundColor(Color.WHITE);
        if (web.getParent() instanceof ViewGroup parent) parent.bringChildToFront(web);
        web.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('pideck:native-error',{detail:" + JSONObject.quote(text) + "}))",
            null
        );
    }

    static String crashText(Throwable throwable) {
        StringBuilder text = new StringBuilder(throwable.getClass().getName());
        if (throwable.getMessage() != null) text.append(": ").append(throwable.getMessage());
        StackTraceElement[] frames = throwable.getStackTrace();
        int limit = Math.min(frames.length, 8);
        for (int i = 0; i < limit; i++) text.append('\n').append(frames[i]);
        return text.toString();
    }
}
