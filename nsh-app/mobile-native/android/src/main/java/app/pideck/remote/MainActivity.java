package app.pideck.remote;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Insets;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebStorage;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.RadioGroup;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;

import com.journeyapps.barcodescanner.ScanOptions;

import java.util.ArrayList;
import java.util.HashMap;

public final class MainActivity extends Activity {
    private static final int SCAN = 1;
    private static final int AUTH = BiometricManager.Authenticators.BIOMETRIC_STRONG | BiometricManager.Authenticators.DEVICE_CREDENTIAL;
    private final ArrayList<String> recent = new ArrayList<>();
    // Results describe the last page load, not current reachability or pairing.
    private final HashMap<String, Boolean> lastLoad = new HashMap<>();
    private SharedPreferences prefs;
    private FrameLayout shell, content;
    private View settings;
    private Button unlock;
    private CancellationSignal challenge;
    private boolean foreground;
    private Runnable afterUnlock;
    private Workspace workspace;
    private TaskReminders reminders;
    private boolean stopped;
    private TaskReminders.Notice pendingNotice;
    private String tappedTask;
    private AlertDialog dialog;
    private int saveRequest = DocumentSave.FIRST_REQUEST;

    int nextSaveRequest() {
        if (saveRequest > 0xffff) saveRequest = DocumentSave.FIRST_REQUEST;
        return saveRequest++;
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        getWindow().setDecorFitsSystemWindows(false);
        prefs = getSharedPreferences("remote", MODE_PRIVATE);
        reminders = new TaskReminders(this, prefs);
        CameraPhoto.cleanOnLaunch(this);
        for (String origin : prefs.getString("recent", "").split("\n")) {
            Endpoint endpoint = Endpoint.parse(origin);
            if (endpoint != null) recent.add(endpoint.origin);
        }
        shell = new FrameLayout(this);
        shell.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        content = new FrameLayout(this);
        shell.addView(content);
        unlock = button(R.string.unlock, v -> authenticate());
        shell.addView(unlock, new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER));
        setLocked(prefs.getBoolean("lock", false));
        setContentView(shell);
        home();
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::back);
        }
    }

    private int size(int id) { return getResources().getDimensionPixelSize(id); }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private Button button(int label, View.OnClickListener action) {
        Button button = new Button(this, null, android.R.attr.borderlessButtonStyle);
        button.setText(label);
        button.setTextColor(getColor(R.color.ink));
        button.setMinHeight(size(R.dimen.touch_target));
        button.setOnClickListener(action);
        return button;
    }

    private View page(int layout) {
        View page = getLayoutInflater().inflate(layout, content, false);
        content.addView(page);
        page.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            int margin = Math.max(0, (r - l - dp(520)) / 2);
            if (margin != v.getPaddingLeft()) v.setPadding(margin, 0, margin, 0);
        });
        return page;
    }

    private void home() {
        clear();
        View home = page(R.layout.home);
        home.findViewById(R.id.settings).setOnClickListener(v -> showSettings(true));
        home.findViewById(R.id.connection_help).setOnClickListener(v -> showConnectionHelp());
        EditText address = home.findViewById(R.id.address);
        home.findViewById(R.id.connect).setOnClickListener(v -> {
            Endpoint endpoint = Endpoint.parse(address.getText().toString());
            if (endpoint != null) address.setText("");
            connect(endpoint);
        });
        address.setOnEditorActionListener((v, id, event) -> home.findViewById(R.id.connect).performClick());
        home.findViewById(R.id.scan).setOnClickListener(v -> {
            ScanOptions options = new ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                    .setOrientationLocked(false).setBeepEnabled(false).setPrompt(getString(R.string.scan));
            startActivityForResult(options.createScanIntent(this), SCAN);
        });
        if (recent.isEmpty()) {
            home.findViewById(R.id.guide).setVisibility(View.VISIBLE);
            home.findViewById(R.id.manual).setVisibility(View.VISIBLE);
        } else {
            String origin = recent.get(0);
            home.findViewById(R.id.last_pc).setVisibility(View.VISIBLE);
            Button go = home.findViewById(R.id.reconnect);
            go.setVisibility(View.VISIBLE);
            go.setOnClickListener(v -> connect(Endpoint.parse(origin)));
            updateRecent();
        }
        installSettings();
    }

    private void updateRecent() {
        String origin = recent.get(0);
        String name = prefs.getString("name:" + origin, "");
        ((Button) content.findViewById(R.id.reconnect)).setText(name.isEmpty() ? origin : name + "\n" + origin);
    }

    void showSettings(boolean show) {
        if (!unlocked()) return;
        if (show) shell.getWindowInsetsController().hide(WindowInsets.Type.ime());
        content.getChildAt(0).setVisibility(show ? View.GONE : View.VISIBLE);
        settings.setVisibility(show ? View.VISIBLE : View.GONE);
        if (show && workspace != null) workspace.bindAppearance(settings);
    }

    private void installSettings() {
        settings = page(R.layout.settings);
        settings.setVisibility(View.GONE);
        settings.findViewById(R.id.back).setOnClickListener(v -> showSettings(false));
        if (workspace != null) {
            String origin = workspace.endpoint.origin;
            settings.findViewById(R.id.current_pc).setVisibility(View.VISIBLE);
            ((TextView) settings.findViewById(R.id.origin)).setText(origin);
            settings.findViewById(R.id.switch_pc).setOnClickListener(v ->
                    confirm(R.string.leave, getString(R.string.discard), R.string.switch_pc, this::home));
            settings.findViewById(R.id.reload).setOnClickListener(v -> confirm(R.string.reload,
                    getString(R.string.discard), R.string.reload, () -> open(Endpoint.parse(origin))));
        }
        Switch lock = settings.findViewById(R.id.lock);
        lock.setChecked(prefs.getBoolean("lock", false));
        lock.setOnClickListener(v -> {
            if (lock.isChecked() && getSystemService(BiometricManager.class).canAuthenticate(AUTH) != BiometricManager.BIOMETRIC_SUCCESS) {
                lock.setChecked(false);
                toast(R.string.no_lock);
            }
            prefs.edit().putBoolean("lock", lock.isChecked()).apply();
        });
        reminders.bind(settings.findViewById(R.id.reminders));
        LinearLayout history = settings.findViewById(R.id.history);
        if (workspace != null || recent.isEmpty()) {
            history.setVisibility(View.GONE);
            return;
        }
        for (String origin : recent) {
            LinearLayout row = new LinearLayout(this);
            row.setGravity(Gravity.CENTER_VERTICAL);
            RecentButton go = new RecentButton(this, origin, lastLoad.get(origin), prefs.getString("name:" + origin, ""));
            go.setOnClickListener(v -> connect(Endpoint.parse(origin)));
            go.setMinHeight(size(R.dimen.touch_target));
            int gap = size(R.dimen.gap_related);
            go.setPadding(0, gap, gap, gap);
            row.addView(go, new LinearLayout.LayoutParams(0, -2, 1));
            LinearLayout actions = new LinearLayout(this);
            actions.setOrientation(LinearLayout.VERTICAL);
            Button rename = button(R.string.rename, v -> rename(go));
            rename.setTag("rename:" + origin);
            rename.setContentDescription(getString(R.string.rename_label, origin));
            actions.addView(rename);
            Button remove = button(R.string.remove, v -> confirm(R.string.remove, getString(R.string.remove_warning, origin),
                    R.string.remove, () -> forget(origin)));
            remove.setContentDescription(getString(R.string.remove_label, origin));
            remove.setTextColor(getColor(R.color.danger));
            remove.setTag("remove:" + origin);
            actions.addView(remove);
            row.addView(actions);
            history.addView(row);
        }
        ComputerCheck.install(this, history, recent);
    }

    private void showConnectionHelp() {
        if (!unlocked() || (dialog != null && dialog.isShowing())) return;
        dialog = new AlertDialog.Builder(this).setTitle(R.string.connection_help).setMessage(R.string.connection_steps)
                .setPositiveButton(android.R.string.ok, null).create();
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.show();
    }

    private void error(int message) {
        TextView error = content.findViewById(R.id.error);
        if (error == null) return;
        error.setVisibility(View.VISIBLE);
        error.setText(message);
    }

    private static String cleanName(String raw) {
        String name = raw.replaceAll("^[\\p{Z}\\s]+|[\\p{Z}\\s]+$", "");
        if (name.codePointCount(0, name.length()) > 32 || name.matches("[0-9]{8}")
                || name.contains("#pair=") || name.matches("(?s).*[\\p{Cc}\\p{Zl}\\p{Zp}].*")) return null;
        return name;
    }

    private void rename(RecentButton entry) {
        if (!unlocked() || (dialog != null && dialog.isShowing())) return;
        View form = getLayoutInflater().inflate(R.layout.computer_name, null);
        ((TextView) form.findViewById(R.id.computer_origin)).setText(entry.origin);
        EditText field = form.findViewById(R.id.computer_name);
        String current = prefs.getString("name:" + entry.origin, "");
        field.setText(current);
        field.setSelection(current.length());
        AlertDialog.Builder builder = new AlertDialog.Builder(this).setTitle(R.string.rename).setView(form)
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(R.string.save_name, (d, which) -> saveName(entry, field.getText().toString()));
        if (!current.isEmpty()) builder.setNeutralButton(R.string.clear_name, (d, which) -> saveName(entry, ""));
        dialog = builder.create();
        dialog.setOnDismissListener(closed -> { if (dialog == closed) dialog = null; });
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.show();
        Button save = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
        save.setEnabled(false);
        field.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable s) {
                String name = cleanName(s.toString());
                save.setEnabled(name != null && !name.equals(current));
            }
        });
    }

    private void saveName(RecentButton entry, String raw) {
        String name = cleanName(raw);
        if (name == null || !unlocked() || !entry.isAttachedToWindow() || !recent.contains(entry.origin)) return;
        prefs.edit().putString("name:" + entry.origin, name.isEmpty() ? null : name).apply();
        entry.setName(name);
        updateRecent();
    }

    private void save(String dropped) {
        SharedPreferences.Editor edit = prefs.edit().putString("recent", String.join("\n", recent));
        if (dropped != null) {
            lastLoad.remove(dropped);
            edit.remove("name:" + dropped);
        }
        edit.apply();
    }

    private void forget(String origin) {
        recent.remove(origin);
        save(origin);
        WebStorage.getInstance().deleteOrigin(origin);
        expireLogin(origin);
        home();
    }

    private static void expireLogin(String origin) {
        String expire = origin.startsWith("https:") ? "__Host-pideck=; Secure; Path=/" : "pideck-lan=; Path=/api/";
        CookieManager.getInstance().setCookie(origin + "/api/", expire + "; HttpOnly; Max-Age=0; SameSite=Strict");
        CookieManager.getInstance().flush();
    }

    void confirm(int title, String message, int positive, Runnable action) {
        if (!unlocked() || (dialog != null && dialog.isShowing())) return;
        dialog = new AlertDialog.Builder(this).setTitle(title).setMessage(message)
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(positive, (d, which) -> { dialog = null; if (unlocked()) action.run(); }).create();
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.show();
    }

    private void connect(Endpoint target) {
        if (target == null) { error(R.string.invalid); return; }
        if (target.lan) {
            confirm(R.string.lan_title, getString(R.string.lan_warning, target.origin), R.string.connect, () -> open(target));
        } else open(target);
    }

    void switchTo(Endpoint target) {
        if (target == null) { toast(R.string.invalid); return; }
        confirm(R.string.leave, target.origin + "\n\n" + getString(R.string.discard), R.string.switch_pc, () -> connect(target));
    }

    private void open(Endpoint target) {
        clear();
        // Android WebView cookies ignore ports. Never carry a LAN login to a new service on the same IP.
        if (target.lan) {
            String host = target.origin.substring(0, target.origin.lastIndexOf(':') + 1);
            String last = recent.stream().filter(s -> s.startsWith(host)).findFirst().orElse(null);
            if (!target.origin.equals(last)) expireLogin(target.origin);
        }
        recent.remove(target.origin);
        recent.add(0, target.origin);
        save(recent.size() > 10 ? recent.remove(10) : null);
        shell.getWindowInsetsController().hide(WindowInsets.Type.ime());
        workspace = new Workspace(this, target);
        FrameLayout frame = (FrameLayout) getLayoutInflater().inflate(R.layout.workspace, content, false);
        frame.addView(workspace.view, 0);
        workspace.view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        frame.findViewById(R.id.cancel_connection).setOnClickListener(v -> home());
        content.addView(frame);
        installSettings();
        workspace.resume();
        workspace.view.loadUrl(target.link);
    }

    void pageResult(Workspace source, boolean loaded) {
        pageResult(source, loaded, R.string.open_failed);
    }

    void pageResult(Workspace source, boolean loaded, int failure) {
        if (workspace != source) return;
        if (loaded) {
            content.findViewById(R.id.connection_progress).setVisibility(View.GONE);
            source.view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
        }
        lastLoad.put(source.endpoint.origin, loaded);
        if (loaded && settings.isShown()) source.bindAppearance(settings);
        if (!loaded) {
            home();
            error(failure);
            Button retry = content.findViewById(R.id.retry);
            retry.setVisibility(View.VISIBLE);
            String origin = source.endpoint.origin;
            retry.setOnClickListener(v -> connect(Endpoint.parse(origin)));
        }
    }

    void taskNotice(Workspace source, TaskReminders.Notice notice) {
        if (workspace != source || isFinishing()) return;
        pendingNotice = notice;
        if (foreground || stopped) reminders.show(notice);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String key = intent.getIdentifier();
        if (key != null && pendingNotice != null && key.equals(pendingNotice.key())) {
            tappedTask = key;
            deliver();
        }
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        boolean granted = results.length == 1 && results[0] == android.content.pm.PackageManager.PERMISSION_GRANTED;
        if (request == TaskReminders.PERMISSION) reminders.permissionResult(granted);
        if (request == Workspace.CAMERA && workspace != null) {
            Workspace owner = workspace;
            afterUnlock = () -> { if (workspace == owner) owner.cameraPermission(granted); };
            deliver();
        }
    }

    private void clear() {
        reminders.clear();
        pendingNotice = null;
        tappedTask = null;
        afterUnlock = null;
        if (dialog != null) dialog.dismiss();
        content.removeAllViews();
        if (workspace != null) {
            ((FrameLayout) workspace.view.getParent()).removeView(workspace.view);
            workspace.close();
            workspace = null;
        }
    }

    void confirmBackground() {
        confirm(R.string.background_app, getString(R.string.background_hint), R.string.background_app,
                () -> moveTaskToBack(true));
    }

    private void back() {
        if (!unlocked()) finish();
        else if (settings.getVisibility() == View.VISIBLE) showSettings(false);
        else if (workspace != null && content.findViewById(R.id.connection_progress).isShown()) home();
        else if (workspace != null) workspace.back();
        else finish();
    }

    @Override public void onBackPressed() { back(); }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == SCAN) {
            afterUnlock = () -> {
                if (result == RESULT_OK && data != null) connect(Endpoint.parse(data.getStringExtra("SCAN_RESULT")));
                else if (data != null || checkSelfPermission(android.Manifest.permission.CAMERA) != 0) error(R.string.unavailable);
            };
        } else if (workspace != null && workspace.save != null && request == workspace.save.requestCode) {
            DocumentSave save = workspace.save;
            afterUnlock = () -> { if (workspace != null && workspace.save == save) save.picked(result, data); };
        } else if (workspace != null && (request == Workspace.PICK || request == Workspace.CAMERA)) {
            Workspace owner = workspace;
            if (request == Workspace.CAMERA) owner.cameraReturned(result);
            afterUnlock = () -> { if (workspace == owner) owner.picked(request, result, data); };
        }
    }

    boolean unlocked() { return foreground && unlock.getVisibility() != View.VISIBLE; }

    private void setLocked(boolean locked) {
        unlock.setVisibility(locked ? View.VISIBLE : View.GONE);
        content.setVisibility(locked ? View.INVISIBLE : View.VISIBLE);
    }

    private void toast(int message) { Toast.makeText(this, message, Toast.LENGTH_SHORT).show(); }

    private void authenticate() {
        if (!foreground || challenge != null) return;
        CancellationSignal attempt = new CancellationSignal();
        challenge = attempt;
        new BiometricPrompt.Builder(this).setTitle(getString(R.string.unlock)).setAllowedAuthenticators(AUTH).build()
                .authenticate(attempt, getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
                    @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                        if (challenge != attempt) return;
                        challenge = null;
                        setLocked(false);
                        if (workspace != null) workspace.resume();
                        deliver();
                    }
                    @Override public void onAuthenticationError(int code, CharSequence message) {
                        if (challenge != attempt) return;
                        challenge = null;
                        toast(R.string.lock_failed);
                    }
                });
    }

    private void deliver() {
        if (!unlocked()) return;
        Runnable pending = afterUnlock;
        afterUnlock = null;
        if (pending != null) pending.run();
        if (tappedTask != null && workspace != null) {
            showSettings(false);
            workspace.showTask(tappedTask);
            tappedTask = null;
        }
    }

    @Override protected void onStart() {
        super.onStart();
        stopped = false;
        if (workspace != null) workspace.stopSync();
        reminders.clear();
    }

    @Override protected void onResume() {
        super.onResume();
        foreground = true;
        // A transient pause (e.g. notification shade) doesn't clear the posted tap target.
        pendingNotice = reminders.posted();
        reminders.refresh();
        if (!unlocked()) authenticate();
        else {
            if (workspace != null) workspace.resume();
            deliver();
        }
    }

    @Override protected void onPause() {
        foreground = false;
        if (workspace != null) workspace.pause(reminders.enabled() && !isFinishing());
        super.onPause();
    }

    @Override protected void onStop() {
        foreground = false;
        stopped = true;
        if (workspace != null && !isFinishing()) reminders.show(pendingNotice);
        if (prefs.getBoolean("lock", false)) {
            if (dialog != null) dialog.dismiss();
            setLocked(true);
            CancellationSignal pending = challenge;
            challenge = null;
            if (pending != null) pending.cancel();
        }
        super.onStop();
    }

    @Override protected void onDestroy() {
        clear();
        super.onDestroy();
    }
}
