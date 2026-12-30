package app.pideck.remote;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

/** Keeps the existing WebView's transfer alive, never duplicates a send or stores credentials. */
public final class TaskSync extends Service {
    static final int LIMIT_MS = 15 * 60 * 1000;
    private final Handler timer = new Handler(Looper.getMainLooper());

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            getSystemService(NotificationManager.class).createNotificationChannel(
                    new NotificationChannel("sync", getString(R.string.syncing), NotificationManager.IMPORTANCE_LOW));
            startForeground(2, TaskReminders.notification(this, R.string.syncing)
                    .setChannelId("sync").setOngoing(true).build());
            timer.postDelayed(() -> stopSelf(startId), LIMIT_MS);
        } catch (IllegalStateException | SecurityException denied) {
            stopSelf(startId);
        }
        return START_NOT_STICKY;
    }

    @Override public void onTimeout(int startId, int type) { stopSelf(startId); }
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public void onDestroy() {
        timer.removeCallbacksAndMessages(null);
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }
}
