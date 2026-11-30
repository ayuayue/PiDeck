package dev.nsgo.pideckv2.runtime;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.net.Uri;
import android.os.Bundle;
import android.os.IBinder;
import android.provider.OpenableColumns;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final int PICK_AUTH = 1;
    private static final int PICK_MODELS = 2;
    private static final int PICK_RUNTIME = 3;
    private static final int MAX_CONFIG_BYTES = 1024 * 1024;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private RuntimeService.LocalBinder runtime;
    private boolean bound;
    private boolean binding;
    private boolean visible;
    private final android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable refresh = new Runnable() {
        @Override public void run() {
            if (!visible) return;
            if (runtime != null && runtime.getStatusText() != null) serviceStatus.setText(runtime.getStatusText());
            refreshControlLabel();
            main.postDelayed(this, 500);
        }
    };
    private TextView serviceStatus;
    private TextView status;
    private Button controlButton;

    private final ServiceConnection connection = new ServiceConnection() {
        @Override public void onServiceConnected(ComponentName name, IBinder binder) {
            runtime = (RuntimeService.LocalBinder) binder;
            bound = true;
            refreshControlLabel();
        }
        @Override public void onServiceDisconnected(ComponentName name) {
            runtime = null;
            bound = false;
            refreshControlLabel();
        }
    };

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setTitle(R.string.app_name);
        buildUi();
        acceptRuntimeLink(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        acceptRuntimeLink(intent);
    }

    @Override protected void onStart() {
        super.onStart();
        if (!binding) binding = bindService(new Intent(this, RuntimeService.class), connection, Context.BIND_AUTO_CREATE);
        visible = true;
        main.post(refresh);
    }

    @Override protected void onStop() {
        visible = false;
        main.removeCallbacks(refresh);
        if (binding) {
            unbindService(connection);
            bound = false;
            binding = false;
            runtime = null;
        }
        super.onStop();
    }

    @Override protected void onDestroy() {
        io.shutdownNow();
        super.onDestroy();
    }

    private void buildUi() {
        int pad = (int) (getResources().getDisplayMetrics().density * 20);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(pad, pad, pad, pad);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(content);
        setContentView(scroll);

        TextView title = new TextView(this);
        title.setText(R.string.app_name);
        title.setTextSize(24);
        content.addView(title);
        serviceStatus = new TextView(this);
        serviceStatus.setText(R.string.runtime_stopped);
        content.addView(serviceStatus);
        status = new TextView(this);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        content.addView(status);

        addButton(content, R.string.install, v -> sendService(RuntimeService.ACTION_INSTALL));
        addButton(content, R.string.import_runtime, v -> {
            Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
            picker.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/zip", "application/octet-stream", "application/x-zip-compressed"});
            startActivityForResult(picker, PICK_RUNTIME);
        });
        addButton(content, R.string.start, v -> sendService(RuntimeService.ACTION_START));
        addButton(content, R.string.stop, v -> sendService(RuntimeService.ACTION_STOP));
        addButton(content, R.string.update, v -> sendService(RuntimeService.ACTION_UPDATE));
        addButton(content, R.string.copy_connection, v -> copyConnection());
        addButton(content, R.string.open_pideck, v -> openPiDeck());
        addButton(content, R.string.accessibility_settings, v -> startActivity(new Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS)));
        controlButton = addButton(content, R.string.enable_phone_control, v -> togglePhoneControl());
        addButton(content, R.string.import_auth, v -> pickConfig(PICK_AUTH));
        addButton(content, R.string.import_models, v -> pickConfig(PICK_MODELS));
    }

    private Button addButton(LinearLayout parent, int label, View.OnClickListener listener) {
        Button button = new Button(this);
        button.setText(label);
        button.setOnClickListener(listener);
        parent.addView(button, new LinearLayout.LayoutParams(-1, -2));
        return button;
    }

    // Operation feedback remains readable until the next action; the polling
    // service status has its own view and never replaces this announcement.
    private void sendService(String action) {
        Intent intent = new Intent(this, RuntimeService.class).setAction(action);
        try {
            startForegroundService(intent);
            status.setText(R.string.runtime_working);
            if (!binding) binding = bindService(new Intent(this, RuntimeService.class), connection, Context.BIND_AUTO_CREATE);
        } catch (RuntimeException e) {
            status.setText(R.string.runtime_failed);
        }
    }

    private void refreshControlLabel() {
        if (controlButton != null) {
            boolean enabled = runtime != null && runtime.isPhoneControlEnabled();
            controlButton.setText(enabled ? R.string.disable_phone_control : R.string.enable_phone_control);
        }
    }

    private void togglePhoneControl() {
        if (runtime == null) {
            status.setText(R.string.phone_control_disabled);
            return;
        }
        boolean next = !runtime.isPhoneControlEnabled();
        runtime.setPhoneControlEnabled(next);
        refreshControlLabel();
        if (next && !RuntimeAccessibilityService.isConnected()) {
            status.setText(R.string.phone_control_disabled);
            startActivity(new Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS));
        }
    }

    private void copyConnection() {
        if (runtime == null) {
            status.setText(R.string.runtime_not_ready);
            return;
        }
        String uri = runtime.getConnectionLink();
        if (uri == null) {
            status.setText(R.string.runtime_not_ready);
            return;
        }
        ClipboardManager clipboard = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        clipboard.setPrimaryClip(ClipData.newPlainText("PiDeck Runtime connection", uri));
        status.setText(R.string.connection_copied);
    }

    private void openPiDeck() {
        if (runtime == null || runtime.getConnectionUri() == null) {
            status.setText(R.string.runtime_not_ready);
            return;
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(runtime.getConnectionUri())).setPackage("dev.nsgo.pideckv2"));
        } catch (RuntimeException e) {
            status.setText(R.string.pideck_missing);
        }
    }

    private void acceptRuntimeLink(Intent intent) {
        Uri uri = intent == null ? null : intent.getData();
        if (Intent.ACTION_VIEW.equals(intent == null ? null : intent.getAction()) && uri != null
                && "pideck-runtime".equals(uri.getScheme()) && "open".equals(uri.getHost())) {
            status.setText(R.string.runtime_stopped);
        }
    }

    private void pickConfig(int request) {
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        picker.setType("application/json");
        startActivityForResult(picker, request);
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (result != Activity.RESULT_OK || data == null || data.getData() == null) return;
        if (request == PICK_RUNTIME) {
            startForegroundService(new Intent(this, RuntimeService.class).setAction(RuntimeService.ACTION_IMPORT).setData(data.getData()).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
            return;
        }
        if (request != PICK_AUTH && request != PICK_MODELS) return;
        Uri selected = data.getData();
        String name = request == PICK_AUTH ? "auth.json" : "models.json";
        importConfig(selected, name);
    }

    private void importConfig(Uri selected, String fixedName) {
        io.execute(() -> {
            byte[] bytes;
            try (InputStream in = getContentResolver().openInputStream(selected);
                 ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                if (in == null) throw new IllegalArgumentException("No input stream");
                byte[] buffer = new byte[8192];
                int total = 0;
                int read;
                while ((read = in.read(buffer)) != -1) {
                    total += read;
                    if (total > MAX_CONFIG_BYTES) throw new IllegalArgumentException("Configuration too large");
                    out.write(buffer, 0, read);
                }
                bytes = out.toByteArray();
                org.json.JSONTokener json = new org.json.JSONTokener(new String(bytes, java.nio.charset.StandardCharsets.UTF_8));
                if (!(json.nextValue() instanceof JSONObject) || json.nextClean() != 0) throw new JSONException("Invalid object");
            } catch (Exception e) {
                runOnUiThread(() -> {
                    if (isFinishing() || isDestroyed() || !visible) return;
                    status.setText(R.string.import_invalid);
                    Toast.makeText(this, R.string.import_invalid, Toast.LENGTH_LONG).show();
                });
                return;
            }
            File target = new File(new File(getFilesDir(), "data/agent"), fixedName);
            boolean exists = target.exists();
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed() || !visible) return;
                if (exists) {
                    new AlertDialog.Builder(this)
                            .setTitle(R.string.import_replace_title)
                            .setMessage(getString(R.string.import_replace_message, fixedName))
                            .setNegativeButton(R.string.deny_action, (d, w) -> d.dismiss())
                            .setPositiveButton(R.string.approve_action, (d, w) -> writeConfig(target, bytes))
                            .show();
                } else {
                    writeConfig(target, bytes);
                }
            });
        });
    }

    private void writeConfig(File target, byte[] bytes) {
        io.execute(() -> {
            File temp = new File(target.getParentFile(), "." + target.getName() + "-" + java.util.UUID.randomUUID() + ".tmp");
            try {
                File dir = target.getParentFile();
                if (!dir.exists() && !dir.mkdirs()) throw new java.io.IOException("Cannot create agent directory");
                if (Files.isSymbolicLink(dir.getParentFile().toPath()) || Files.isSymbolicLink(dir.toPath()) || Files.isSymbolicLink(target.toPath())
                        || !dir.getCanonicalPath().startsWith(getFilesDir().getCanonicalPath() + File.separator))
                    throw new java.io.IOException("Unexpected symbolic link");
                try (FileOutputStream out = new FileOutputStream(temp, false)) {
                    out.write(bytes);
                    out.getFD().sync();
                }
                android.system.Os.chmod(temp.getAbsolutePath(), 0600);
                Files.move(temp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
                runOnUiThread(() -> {
                    if (isFinishing() || isDestroyed() || !visible) return;
                    status.setText(R.string.import_done);
                    Toast.makeText(this, R.string.import_done, Toast.LENGTH_SHORT).show();
                });
            } catch (Exception e) {
                temp.delete();
                runOnUiThread(() -> {
                    if (isFinishing() || isDestroyed() || !visible) return;
                    status.setText(R.string.import_failed);
                    new AlertDialog.Builder(this).setTitle(R.string.import_error_title)
                            .setMessage(R.string.import_failed).setPositiveButton(android.R.string.ok, null).show();
                });
            }
        });
    }
}
