package app.pideck.remote;

import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;

import java.io.IOException;
import java.net.CookieHandler;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/** Manual reachability only. Never copy WebView cookies or follow another server's redirect. */
final class ComputerCheck {
    static boolean available(HttpURLConnection request) throws IOException {
        try {
            request.setInstanceFollowRedirects(false);
            request.setUseCaches(false);
            request.setConnectTimeout(3500);
            request.setReadTimeout(3500);
            return request.getResponseCode() == 200 && "1".equals(request.getHeaderField("X-PiDeck-Remote"));
        } finally {
            request.disconnect();
        }
    }

    static boolean check(String origin) {
        Endpoint target = Endpoint.parse(origin);
        // HttpURLConnection uses the process cookie handler if one is registered. Never share it.
        if (target == null || !target.origin.equals(origin) || CookieHandler.getDefault() != null) return false;
        try {
            return available((HttpURLConnection) new URL(origin + "/icon.svg").openConnection());
        } catch (IOException | SecurityException e) {
            return false;
        }
    }

    static void install(MainActivity activity, LinearLayout history, List<String> recent) {
        Button refresh = new Button(activity, null, android.R.attr.borderlessButtonStyle);
        refresh.setText(R.string.check_computers);
        refresh.setTextColor(activity.getColor(R.color.ink));
        history.addView(refresh);
        refresh.setOnClickListener(v -> activity.confirm(R.string.check_computers,
                activity.getString(R.string.check_confirm), R.string.check_computers, () -> {
            if (!refresh.isEnabled() || !refresh.isAttachedToWindow()) return;
            refresh.setEnabled(false);
            refresh.setText(R.string.checking);
            var origins = new ArrayList<>(recent.subList(0, Math.min(10, recent.size())));
            var pool = Executors.newFixedThreadPool(3);
            var cancelled = new AtomicBoolean();
            var main = new Handler(Looper.getMainLooper());
            var listener = new View.OnAttachStateChangeListener() {
                @Override public void onViewAttachedToWindow(View view) {}
                @Override public void onViewDetachedFromWindow(View view) {
                    cancelled.set(true);
                    pool.shutdownNow();
                }
            };
            refresh.addOnAttachStateChangeListener(listener);
            for (String origin : origins) {
                Button go = history.findViewWithTag(origin);
                go.setText(origin + "\n" + activity.getString(R.string.checking));
                pool.execute(() -> {
                    if (cancelled.get()) return;
                    boolean online = check(origin);
                    main.post(() -> {
                        if (cancelled.get()) return;
                        String time = android.text.format.DateFormat.getTimeFormat(activity).format(new java.util.Date());
                        go.setText(origin + "\n" + time + " · " + activity.getString(online ? R.string.online : R.string.offline));
                        origins.remove(origin);
                        if (origins.isEmpty()) {
                            refresh.removeOnAttachStateChangeListener(listener);
                            refresh.setText(R.string.check_computers);
                            refresh.setEnabled(true);
                        }
                    });
                });
            }
            pool.shutdown();
        }));
    }
}
