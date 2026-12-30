package app.pideck.remote;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.widget.Toast;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;

/** Only the system picker may span a trip to the background. Cancel active transfers on pause. */
final class DocumentSave {
    static final int FIRST_REQUEST = 5;
    final int requestCode;
    private final MainActivity activity;
    private final Workspace owner;
    private final FileDownload file;
    private final String login;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable timeout = () -> finish(R.string.download_failed);
    private AlertDialog progress;
    private Thread worker;
    private volatile HttpURLConnection connection;
    private volatile boolean cancelled;

    DocumentSave(MainActivity activity, Workspace owner, FileDownload file) {
        this.activity = activity;
        this.owner = owner;
        this.file = file;
        requestCode = activity.nextSaveRequest();
        login = cookie();
    }

    private String cookie() {
        return FileDownload.cookie(owner.endpoint, CookieManager.getInstance().getCookie(owner.endpoint.origin + "/api/download"));
    }

    void choose() {
        if (login == null) { finish(R.string.download_denied); return; }
        Intent create = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("application/octet-stream").putExtra(Intent.EXTRA_TITLE, file.name);
        try {
            activity.startActivityForResult(create, requestCode);
        } catch (ActivityNotFoundException | SecurityException e) { finish(R.string.download_failed); }
    }

    void picked(int result, Intent data) {
        if (cancelled || progress != null) return;
        if (result != Activity.RESULT_OK || !owner.canDownload()) { finish(0); return; }
        Uri uri = data == null ? null : data.getData();
        if (uri == null || !"content".equals(uri.getScheme()) || uri.getAuthority() == null || uri.getAuthority().isEmpty()
                || uri.getAuthority().contains("@") || uri.getAuthority().equals(activity.getPackageName() + ".photos")
                || data.getClipData() != null || (data.getFlags() & Intent.FLAG_GRANT_WRITE_URI_PERMISSION) == 0) {
            finish(R.string.download_failed);
            return;
        }
        if (!login.equals(cookie())) { finish(R.string.download_denied); return; }
        progress = new AlertDialog.Builder(activity).setMessage(R.string.downloading)
                .setNegativeButton(android.R.string.cancel, (dialog, which) -> finish(0))
                .setOnCancelListener(dialog -> finish(0)).create();
        progress.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        progress.show();
        main.postDelayed(timeout, 45000);
        worker = new Thread(() -> {
            try {
                connection = (HttpURLConnection) new URL(owner.endpoint.origin + "/api/download").openConnection();
                if (cancelled) return;
                byte[] bytes = file.fetch(connection, owner.endpoint, login);
                main.post(() -> write(uri, bytes));
            } catch (FileDownload.Rejected e) {
                int message = switch (e.status) {
                    case 401, 403 -> R.string.download_denied;
                    case 413 -> R.string.download_large;
                    default -> R.string.download_failed;
                };
                main.post(() -> finish(message));
            } catch (IOException | RuntimeException e) {
                main.post(() -> finish(R.string.download_failed));
            } finally {
                HttpURLConnection request = connection;
                connection = null;
                if (request != null) request.disconnect();
            }
        }, "project-download");
        worker.start();
    }

    private void write(Uri uri, byte[] bytes) {
        if (cancelled || !owner.canDownload()) { finish(0); return; }
        if (!login.equals(cookie())) { finish(R.string.download_denied); return; }
        worker = new Thread(() -> {
            if (cancelled) return;
            try (var output = activity.getContentResolver().openOutputStream(uri, "wt")) {
                if (output == null) throw new IOException();
                for (int i = 0; i < bytes.length; i += 65536) {
                    if (cancelled) return;
                    output.write(bytes, i, Math.min(bytes.length - i, 65536));
                }
            } catch (IOException | RuntimeException e) {
                main.post(() -> finish(R.string.download_failed));
                return;
            }
            main.post(() -> finish(R.string.download_saved));
        }, "project-save");
        worker.start();
    }

    void paused() { if (progress != null) finish(0); }

    void finish(int message) {
        if (cancelled) return;
        cancelled = true;
        main.removeCallbacks(timeout);
        if (progress != null) progress.dismiss();
        if (worker != null) worker.interrupt();
        HttpURLConnection request = connection;
        if (request != null) new Thread(request::disconnect, "cancel-download").start();
        if (owner.save == this) owner.save = null;
        if (message != 0 && owner.canDownload()) Toast.makeText(activity, message, Toast.LENGTH_LONG).show();
    }
}
