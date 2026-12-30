package app.pideck.remote;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.provider.Settings;
import android.widget.Switch;
import android.widget.Toast;

/** Opt-in local status only. Never put the raw page title, origin or session in a notification. */
final class TaskReminders {
    static final int PERMISSION = 4;
    private static final String CHANNEL = "tasks";
    private static final int ID = 1;
    private final MainActivity activity;
    private final SharedPreferences prefs;
    private final NotificationManager manager;
    private int posted;

    TaskReminders(MainActivity activity, SharedPreferences prefs) {
        this.activity = activity;
        this.prefs = prefs;
        manager = activity.getSystemService(NotificationManager.class);
    }

    private boolean needsPermission() {
        return Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED;
    }

    private boolean allowed() {
        if (needsPermission() || !manager.areNotificationsEnabled()) return false;
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
        return channel != null && channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    void bind(Switch toggle) {
        activity.findViewById(R.id.test_notification).setOnClickListener(v -> {
            if (!activity.unlocked()) return;
            if (enabled()) post(R.string.test_message);
            else refresh();
        });
        activity.findViewById(R.id.notification_settings).setOnClickListener(v -> {
            if (!activity.unlocked()) return;
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, activity.getPackageName());
            try { activity.startActivity(intent); }
            catch (android.content.ActivityNotFoundException ignored) {
                Toast.makeText(activity, R.string.reminders_disabled, Toast.LENGTH_LONG).show();
            }
        });
        refresh();
        toggle.setOnClickListener(v -> {
            if (!toggle.isChecked()) {
                prefs.edit().putBoolean(CHANNEL, false).apply();
                clear();
                refresh();
            } else if (needsPermission()) {
                toggle.setChecked(false);
                activity.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, PERMISSION);
            } else permissionResult(true);
        });
    }

    boolean enabled() { return prefs.getBoolean(CHANNEL, false) && allowed(); }

    void refresh() {
        Switch toggle = activity.findViewById(R.id.reminders);
        if (toggle == null) return;
        boolean on = enabled();
        toggle.setChecked(on);
        android.widget.Button test = activity.findViewById(R.id.test_notification);
        test.setEnabled(on);
        test.setTextColor(activity.getColor(on ? R.color.ink : R.color.muted));
    }

    void permissionResult(boolean granted) {
        if (granted) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, activity.getString(R.string.reminders), NotificationManager.IMPORTANCE_DEFAULT);
            channel.setLockscreenVisibility(Notification.VISIBILITY_SECRET);
            manager.createNotificationChannel(channel);
        }
        boolean enabled = granted && allowed();
        prefs.edit().putBoolean(CHANNEL, enabled).apply();
        refresh();
        if (!enabled) Toast.makeText(activity, R.string.reminders_disabled, Toast.LENGTH_SHORT).show();
    }

    static int status(String title) {
        return switch (title == null ? "" : title) {
            case "等待回答 · PiDeck" -> R.string.ask;
            case "等待确认 · PiDeck" -> R.string.waiting;
            case "回复已完成 · PiDeck" -> R.string.completed;
            case "回复中断 · PiDeck" -> R.string.interrupted;
            case "已停止生成 · PiDeck" -> R.string.stopped;
            default -> 0;
        };
    }

    void show(int status) {
        if (status == posted || !enabled()) return;
        if (status == 0) { clear(); return; }
        post(status);
    }

    static Notification.Builder notification(android.content.Context context, int status) {
        Intent open = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(context, CHANNEL).setSmallIcon(R.drawable.notification)
                .setContentTitle(context.getString(R.string.app_name)).setContentText(context.getString(status))
                .setVisibility(Notification.VISIBILITY_SECRET).setLocalOnly(true).setContentIntent(tap);
    }

    private void post(int status) {
        Notification.Builder builder = notification(activity, status).setAutoCancel(true);
        if (status == R.string.test_message) builder.setTimeoutAfter(15000);
        try {
            manager.notify(ID, builder.build());
            if (status != R.string.test_message) posted = status;
        } catch (SecurityException ignored) { /* Permission can change while in the background. */ }
    }

    void clear() {
        manager.cancel(ID);
        posted = 0;
    }
}
