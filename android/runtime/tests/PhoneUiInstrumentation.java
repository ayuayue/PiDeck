package dev.nsgo.pideckv2.runtime.uitests;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.*;
import android.content.*;
import android.graphics.Rect;
import android.os.*;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.accessibility.*;
import org.json.*;
import java.io.*;
import java.lang.reflect.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Predicate;

/** Real device interactions; the SDK runner must use a fresh, disposable emulator only. */
public final class PhoneUiInstrumentation extends Instrumentation {
    private static final String RUNTIME = "dev.nsgo.pideckv2.runtime";
    private final ExecutorService readers = Executors.newCachedThreadPool();
    private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor();
    private final List<Request> requests = new CopyOnWriteArrayList<>();
    private UiAutomation ui;
    private Context app;
    private Object service, binder, bridge;
    private ServiceConnection connection;
    private String token, fixturePackage, approve, deny, title;
    private boolean bound, captured;
    private int passed;
    private JSONObject selectedNode;
    private interface Task { void run() throws Exception; }
    private interface Condition { boolean get() throws Exception; }

    @Override public void onCreate(Bundle arguments) { super.onCreate(arguments); start(); }
    @Override public void onStart() {
        Bundle result = new Bundle();
        boolean clean = true;
        String[] labels = {"approved-click", "approved-input", "denied-and-timeout",
                "foreground-window-change", "node-change", "HTTP-disconnect", "disable-and-stop"};
        Task[] cases = {this::approvedClick, this::approvedInput, this::deniedAndTimeout,
                this::windowChange, this::nodeChange, this::disconnect, this::disableAndStop};
        Throwable setupError = null;
        try { setup(); } catch (Throwable error) { setupError = error; }
        try {
            for (int i = 0; i < cases.length; i++) {
                try {
                    if (setupError != null) throw new IllegalStateException("Test setup unavailable", setupError);
                    enable(true); launch(false, null);
                    cases[i].run();
                    passed++; status("PASS " + labels[i] + "\n");
                } catch (Throwable error) {
                    status("FAIL " + labels[i] + "\n" + diagnostic(error));
                    try { recover(); } catch (Throwable recovery) {
                        status("FAIL recovery\n" + diagnostic(recovery)); setupError = recovery;
                    }
                }
            }
            if (passed != 7 && ui != null) shell("screencap -p /data/local/tmp/pideck-phone-ui-failure.png");
        } catch (Throwable error) { clean = false; status("FAIL runner\n" + diagnostic(error)); }
        finally {
            try { closeRequests(); } catch (Throwable error) { clean = false; status("FAIL socket cleanup\n" + diagnostic(error)); }
            try { if (binder != null) enable(false); } catch (Throwable error) { clean = false; status("FAIL disable\n" + diagnostic(error)); }
            try { if (bridge != null) invoke(bridge.getClass(), bridge, "close"); }
            catch (Throwable error) { clean = false; status("FAIL bridge cleanup\n" + diagnostic(error)); }
            try { if (ui != null) shell("settings put secure accessibility_enabled 0"); }
            catch (Throwable error) { clean = false; status("FAIL accessibility cleanup\n" + diagnostic(error)); }
            try { if (ui != null) shell("settings delete secure enabled_accessibility_services"); }
            catch (Throwable error) { clean = false; status("FAIL accessibility list cleanup\n" + diagnostic(error)); }
            try { if (bound) app.unbindService(connection); }
            catch (Throwable error) { clean = false; status("FAIL unbind\n" + diagnostic(error)); }
            readers.shutdownNow(); timer.shutdownNow();
        }
        boolean success = clean && passed == 7;
        result.putString("stream", success ? "PIDECK_PHONE_UI_TESTS_PASSED=7\n" : "Phone UI tests passed=" + passed + "/7\n");
        finish(success ? Activity.RESULT_OK : Activity.RESULT_CANCELED, result);
    }
    private void setup() throws Exception {
        app = getTargetContext(); fixturePackage = getContext().getPackageName();
        check(getContext().getApplicationInfo().targetSdkVersion == 36, "UI APK must target SDK 36");
        check(getContext().getApplicationInfo().minSdkVersion == 28, "UI APK must use min SDK 28");
        ui = getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
        AccessibilityServiceInfo info = ui.getServiceInfo();
        info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
        ui.setServiceInfo(info);
        approve = resource("approve_action"); deny = resource("deny_action"); title = resource("action_approval_title");
        shell("settings put secure enabled_accessibility_services " + RUNTIME + "/.RuntimeAccessibilityService");
        shell("settings put secure accessibility_enabled 1");
        await("accessibility connection", 8000, () -> (Boolean) invoke(type("RuntimeAccessibilityService"), null, "isConnected"));
        CountDownLatch connected = new CountDownLatch(1);
        connection = new ServiceConnection() {
            public void onServiceConnected(ComponentName name, IBinder local) { binder = local; connected.countDown(); }
            public void onServiceDisconnected(ComponentName name) { }
        };
        bound = app.bindService(new Intent().setClassName(app, RUNTIME + ".RuntimeService"), connection, Context.BIND_AUTO_CREATE);
        check(bound && connected.await(5, TimeUnit.SECONDS), "RuntimeService binding failed");
        service = invoke(type("RuntimeService"), null, "current"); check(service != null, "missing current RuntimeService");
        Constructor<?> constructor = type("PhoneBridge").getDeclaredConstructor(String.class); constructor.setAccessible(true);
        token = UUID.randomUUID().toString(); bridge = constructor.newInstance(token);
        invoke(bridge.getClass(), bridge, "start");
        field("bridge", bridge); field("ready", true); enable(true);
    }
    private Class<?> type(String name) throws Exception { return app.getClassLoader().loadClass(RUNTIME + "." + name); }
    private Object invoke(Class<?> owner, Object receiver, String name) throws Exception {
        Method method = owner.getDeclaredMethod(name); method.setAccessible(true);
        try { return method.invoke(receiver); }
        catch (InvocationTargetException error) { throw new Exception(name + " failed", error.getCause()); }
    }
    private void field(String name, Object value) throws Exception {
        Field field = service.getClass().getDeclaredField(name); field.setAccessible(true); field.set(service, value);
    }
    private String resource(String key) {
        int id = app.getResources().getIdentifier(key, "string", RUNTIME);
        check(id != 0, "missing runtime string " + key); return app.getResources().getString(id);
    }
    private void enable(boolean enabled) throws Exception {
        binder.getClass().getMethod("setPhoneControlEnabled", boolean.class).invoke(binder, enabled);
        check(Boolean.valueOf(enabled).equals(binder.getClass().getMethod("isPhoneControlEnabled").invoke(binder)), "control gate=" + enabled);
    }
    private void launch(boolean other, String label) throws Exception {
        // CLEAR_TOP | SINGLE_TOP preserves Main's live counter and removes Other.
        String component = fixturePackage + "/" + PhoneFixtureActivity.class.getName() + (other ? "$Other" : "");
        String output = shell("am start -W -f 0x24000000 -n " + component + (label == null ? "" : " --es label " + label));
        check(!output.contains("Error:"), "fixture launch: " + output);
        await("fixture window", 4000, () -> has(fixturePackage, "Fixture " + (other ? "Other" : "Main")));
        if (label != null) await("fixture label", 4000, () -> has(fixturePackage, label));
    }
    private JSONObject action(String action, String id, String text) throws Exception {
        JSONObject json = new JSONObject().put("action", action);
        if (id != null) json.put("nodeId", id);
        if (text != null) json.put("text", text);
        return json;
    }
    private final class Response {
        final int code; final JSONObject body;
        Response(String raw) throws Exception {
            int headerEnd = raw.indexOf("\r\n\r\n");
            if (headerEnd < 0) throw new EOFException("connection closed before complete HTTP headers; received " + raw.length() + " bytes");
            check(headerEnd > 0, "invalid HTTP response");
            code = Integer.parseInt(raw.substring(0, raw.indexOf("\r\n")).split(" ")[1]);
            body = new JSONObject(raw.substring(headerEnd + 4));
        }
        void expect(int expected, String error) {
            check(code == expected && (error == null || error.equals(body.optString("error"))), "HTTP " + code + " " + body + ", expected " + expected + " " + error);
        }
    }
    private final class Request implements AutoCloseable {
        final long created = SystemClock.elapsedRealtime();
        final Socket socket = new Socket(); final Future<Response> response;
        Request(JSONObject json) throws Exception {
            requests.add(this);
            socket.connect(new InetSocketAddress("127.0.0.1", 18790), 3000); socket.setSoTimeout(20000);
            byte[] body = json.toString().getBytes(StandardCharsets.UTF_8);
            String headers = "POST /phone HTTP/1.1\r\nHost: 127.0.0.1:18790\r\nAuthorization: Bearer " + token
                    + "\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n";
            socket.getOutputStream().write(headers.getBytes(StandardCharsets.US_ASCII));
            socket.getOutputStream().write(body); socket.getOutputStream().flush();
            // Keep the write half open: the real server treats EOF as cancellation.
            response = readers.submit(() -> new Response(read(socket.getInputStream(), 65536)));
        }
        Response get() throws Exception { return response.get(20, TimeUnit.SECONDS); }
        public void close() throws IOException { socket.close(); requests.remove(this); }
    }
    private Response request(JSONObject json) throws Exception { try (Request request = new Request(json)) { return request.get(); } }
    private String node(String description) throws Exception {
        ui.waitForIdle(300, 3000);
        AtomicReference<JSONObject> chosen = new AtomicReference<>();
        String[] previous = new String[1]; long[] stableSince = new long[1]; boolean[] traced = new boolean[1];
        await("stable snapshot for " + description, 4000, () -> {
            Response screen = request(action("screen", null, null)); screen.expect(200, null);
            check(fixturePackage.equals(screen.body.getString("packageName")), "screen is not fixture: " + screen.body);
            JSONArray nodes = screen.body.getJSONArray("nodes");
            for (int i = 0; i < nodes.length(); i++) {
                JSONObject node = nodes.getJSONObject(i);
                if (!description.equals(node.optString("description"))) continue;
                check(node.getBoolean(description.equals("fixture-input") ? "editable" : "clickable"), "fixture node capability");
                AccessibilityNodeInfo live = find(fixturePackage, null, n -> description.contentEquals(n.getContentDescription() == null ? "" : n.getContentDescription()));
                if (live == null) return false;
                try {
                    if (!live.refresh()) return false;
                    Rect bounds = new Rect(); live.getBoundsInScreen(bounds); JSONArray rect = node.getJSONArray("bounds");
                    boolean matches = rect.getInt(0) == bounds.left && rect.getInt(1) == bounds.top
                            && rect.getInt(2) == bounds.right && rect.getInt(3) == bounds.bottom
                            && node.getString("text").contentEquals(live.getText() == null ? "" : live.getText())
                            && node.getString("description").contentEquals(live.getContentDescription() == null ? "" : live.getContentDescription())
                            && node.getString("className").contentEquals(live.getClassName() == null ? "" : live.getClassName());
                    if (!matches) {
                        if (!traced[0]) status("TRACE unstable snapshot=" + node + " liveBounds=" + bounds.flattenToString() + " liveText=" + live.getText() + "\n");
                        traced[0] = true; previous[0] = null; return false;
                    }
                    String signature = node.getString("text") + "\n" + node.getString("description") + "\n" + bounds.flattenToString();
                    long now = SystemClock.elapsedRealtime();
                    if (!signature.equals(previous[0])) { previous[0] = signature; stableSince[0] = now; return false; }
                    if (now - stableSince[0] < 300) return false;
                    chosen.set(node); return true;
                } finally { live.recycle(); }
            }
            return false;
        });
        selectedNode = chosen.get(); return selectedNode.getString("id");
    }
    private Request pending(String id, String text) throws Exception {
        Request request = new Request(action(text == null ? "click" : "input", id, text));
        await("approval visible", 4000, () -> {
            if (request.response.isDone()) {
                Response early = request.get();
                throw new AssertionError("write ended before approval display: HTTP " + early.code + " " + early.body + "; snapshot=" + selectedNode);
            }
            return approval();
        });
        check(!request.response.isDone(), "write completed before confirmation"); return request;
    }
    private void approvedClick() throws Exception {
        int before = count(); String id = node("fixture-action");
        try (Request pending = pending(id, null)) {
            check(count() == before, "click happened before approval");
            status("TRACE approval age before concurrency check=" + (SystemClock.elapsedRealtime() - pending.created) + "ms\n");
            check(!pending.response.isDone(), "pending action ended before concurrency check");
            request(action("screen", null, null)).expect(409, "action_in_progress");
            request(action("click", id, null)).expect(409, "action_in_progress");
            check(count() == before, "concurrent request clicked fixture");
            if (!captured) { shell("screencap -p /data/local/tmp/pideck-phone-ui-approval.png"); captured = true; }
            AccessibilityNodeInfo target = find(fixturePackage, null, n -> "fixture-action".contentEquals(n.getContentDescription() == null ? "" : n.getContentDescription()));
            check(target != null, "fixture action disappeared");
            try {
                check(target.refresh(), "fixture action no longer fresh"); Rect live = new Rect(); target.getBoundsInScreen(live);
                status("TRACE click snapshot=" + selectedNode + " liveBounds=" + live.flattenToString() + " liveText=" + target.getText() + "\n");
            } finally { target.recycle(); }
            tap(approve); pending.get().expect(200, null);
        }
        await("approved click count", 4000, () -> count() == before + 1); absent();
    }
    private void approvedInput() throws Exception {
        String before = input(); String id = node("fixture-input");
        try (Request pending = pending(id, "after-批准")) {
            check(input().equals(before), "input changed before approval"); tap(approve); pending.get().expect(200, null);
        }
        await("approved input", 4000, () -> input().equals("after-批准")); absent();
    }
    private void deniedAndTimeout() throws Exception {
        int before = count(); String id = node("fixture-action");
        try (Request pending = pending(id, null)) { tap(deny); pending.get().expect(403, "action_not_approved"); }
        absent(); stale(id); unchanged(before);
        id = node("fixture-action"); long started = SystemClock.elapsedRealtime();
        try (Request pending = pending(id, null)) {
            pending.get().expect(403, "action_not_approved");
            check(SystemClock.elapsedRealtime() - started >= 15000, "production approval timed out early");
        }
        absent(); stale(id); unchanged(before);
    }
    private void windowChange() throws Exception {
        int before = count(); String id = node("fixture-action");
        try (Request pending = pending(id, null)) {
            long changed = SystemClock.elapsedRealtime(); launch(true, null);
            awaitRevoked("window change revocation", changed, pending);
            pending.get().expect(403, "action_not_approved"); unchanged(0); stale(id);
        }
        launch(false, null); unchanged(before);
    }
    private void nodeChange() throws Exception {
        int before = count(); String id = node("fixture-action");
        try (Request pending = pending(id, null)) {
            long changed = SystemClock.elapsedRealtime(); launch(false, "FixtureChanged");
            awaitRevoked("node change must revoke approval before timeout", changed, pending);
            pending.get().expect(403, "action_not_approved");
        }
        stale(id); unchanged(before);
    }
    private void disconnect() throws Exception {
        int before = count(); String id = node("fixture-action"); Request old = pending(id, null);
        old.close(); await("disconnect revocation", 4000, () -> !approval() && old.response.isDone());
        try { old.get(); throw new AssertionError("closed socket unexpectedly returned a response"); }
        catch (ExecutionException expected) { check(expected.getCause() instanceof IOException, "disconnect reader failed unexpectedly: " + expected); }
        stale(id); unchanged(before);
        id = node("fixture-action");
        try (Request fresh = pending(id, null)) { tap(approve); fresh.get().expect(200, null); }
        await("new request after disconnect", 4000, () -> count() == before + 1); absent();
    }
    private void disableAndStop() throws Exception {
        int before = count(); String id = node("fixture-action");
        try (Request pending = pending(id, null)) {
            enable(false); await("disable revocation", 4000, () -> !approval() && pending.response.isDone());
            pending.get().expect(403, "action_not_approved");
        }
        unchanged(before); enable(true); stale(id); id = node("fixture-action");
        try (Request pending = pending(id, null)) {
            invoke(type("RuntimeService"), service, "stopRuntime");
            await("stop revocation", 4000, () -> !approval() && pending.response.isDone());
            try { Response response = pending.get(); check(response.code != 200, "stop allowed pending click"); }
            catch (ExecutionException error) { check(error.getCause() instanceof IOException, "unexpected stop reader failure: " + error); }
        }
        check(Boolean.FALSE.equals(binder.getClass().getMethod("isPhoneControlEnabled").invoke(binder)), "stop left control enabled");
        unchanged(before);
    }
    private void awaitRevoked(String label, long changed, Request pending) throws Exception {
        long remaining = 4000 - (SystemClock.elapsedRealtime() - changed);
        check(remaining > 0, "timed out: " + label);
        await(label, remaining, () -> !approval() && pending.response.isDone());
    }
    private void stale(String id) throws Exception {
        request(action("click", id, null)).expect(409, null); absent();
    }
    private void absent() throws Exception { await("approval removed", 4000, () -> !approval()); }
    private void unchanged(int expected) throws Exception {
        long end = SystemClock.elapsedRealtime() + 600;
        await("no late click", 1500, () -> { check(count() == expected, "late click: expected " + expected + ", got " + count()); return SystemClock.elapsedRealtime() >= end; });
    }
    private void recover() throws Exception {
        closeRequests(); if (binder == null || ui == null) throw new IllegalStateException("setup did not bind service");
        enable(false); absent(); launch(false, "FixtureRestored");
    }
    private void closeRequests() throws Exception {
        for (Request request : requests) {
            request.close();
            if (request.response != null) await("pending reader closed", 4000, request.response::isDone);
        }
    }
    private AccessibilityNodeInfo find(String pkg, String text, Predicate<AccessibilityNodeInfo> predicate) {
        for (AccessibilityWindowInfo window : ui.getWindows()) {
            if (window.getType() != AccessibilityWindowInfo.TYPE_APPLICATION
                    && window.getType() != AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY) { window.recycle(); continue; }
            AccessibilityNodeInfo root = window.getRoot();
            if (root == null) { window.recycle(); continue; }
            try {
                if (!pkg.contentEquals(root.getPackageName() == null ? "" : root.getPackageName())) continue;
                if (text == null) {
                    AccessibilityNodeInfo match = findIn(root, pkg, predicate); if (match != null) return match;
                } else {
                    AccessibilityNodeInfo match = null;
                    for (AccessibilityNodeInfo node : root.findAccessibilityNodeInfosByText(text)) {
                        try { if (match == null && node.isVisibleToUser() && predicate.test(node)) match = AccessibilityNodeInfo.obtain(node); }
                        finally { node.recycle(); }
                    }
                    if (match != null) return match;
                }
            } finally { root.recycle(); window.recycle(); }
        }
        return null;
    }
    private AccessibilityNodeInfo findIn(AccessibilityNodeInfo node, String pkg, Predicate<AccessibilityNodeInfo> predicate) {
        if (pkg.contentEquals(node.getPackageName() == null ? "" : node.getPackageName()) && node.isVisibleToUser() && predicate.test(node))
            return AccessibilityNodeInfo.obtain(node);
        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo child = node.getChild(i); if (child == null) continue;
            try { AccessibilityNodeInfo match = findIn(child, pkg, predicate); if (match != null) return match; }
            finally { child.recycle(); }
        }
        return null;
    }
    private boolean has(String pkg, String text) {
        AccessibilityNodeInfo node = find(pkg, text, n -> text.contentEquals(n.getText() == null ? "" : n.getText()));
        if (node == null) return false; node.recycle(); return true;
    }
    private boolean approval() { return has(RUNTIME, title); }
    private int count() {
        AccessibilityNodeInfo node = find(fixturePackage, "Fixture count = ", n -> String.valueOf(n.getText()).startsWith("Fixture count = "));
        check(node != null, "fixture count not visible");
        try { return Integer.parseInt(node.getText().toString().substring("Fixture count = ".length())); }
        finally { node.recycle(); }
    }
    private String input() {
        AccessibilityNodeInfo node = find(fixturePackage, null, n -> "fixture-input".contentEquals(n.getContentDescription() == null ? "" : n.getContentDescription()));
        check(node != null, "fixture input not visible"); try { return String.valueOf(node.getText()); } finally { node.recycle(); }
    }
    private void tap(String label) throws Exception {
        AccessibilityNodeInfo node = find(RUNTIME, label, n -> n.isClickable() && label.contentEquals(n.getText() == null ? "" : n.getText()));
        check(node != null, "missing approval button " + label); Rect bounds = new Rect(); node.getBoundsInScreen(bounds); node.recycle();
        check(!bounds.isEmpty(), "approval button has no bounds"); long now = SystemClock.uptimeMillis();
        for (int action : new int[]{MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP}) {
            MotionEvent event = MotionEvent.obtain(now, SystemClock.uptimeMillis(), action, bounds.exactCenterX(), bounds.exactCenterY(), 0);
            event.setSource(InputDevice.SOURCE_TOUCHSCREEN);
            try { check(ui.injectInputEvent(event, true), "approval touch injection failed"); } finally { event.recycle(); }
        }
    }
    private void await(String label, long timeout, Condition condition) throws Exception {
        CountDownLatch done = new CountDownLatch(1); AtomicReference<Throwable> failure = new AtomicReference<>();
        ScheduledFuture<?> probe = timer.scheduleWithFixedDelay(() -> {
            if (done.getCount() == 0) return;
            try { if (condition.get()) done.countDown(); } catch (Throwable error) { failure.set(error); done.countDown(); }
        }, 0, 40, TimeUnit.MILLISECONDS);
        try {
            check(done.await(timeout, TimeUnit.MILLISECONDS), "timed out: " + label);
            if (failure.get() != null) throw new Exception(label, failure.get());
        } finally { done.countDown(); probe.cancel(false); }
    }
    private String shell(String command) throws Exception {
        ParcelFileDescriptor descriptor = ui.executeShellCommand(command);
        ScheduledFuture<?> timeout = timer.schedule(() -> { try { descriptor.close(); } catch (IOException ignored) { } }, 10, TimeUnit.SECONDS);
        try (InputStream input = new ParcelFileDescriptor.AutoCloseInputStream(descriptor)) { return read(input, 65536); }
        finally { timeout.cancel(false); }
    }
    private static String read(InputStream input, int cap) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream(); byte[] buffer = new byte[2048]; int length;
        while ((length = input.read(buffer)) != -1) {
            if (output.size() + length > cap) throw new IOException("response exceeds " + cap + " bytes"); output.write(buffer, 0, length);
        }
        return output.toString("UTF-8");
    }
    private String diagnostic(Throwable error) {
        StringWriter stack = new StringWriter(); error.printStackTrace(new PrintWriter(stack));
        String text = stack.toString(); if (text.length() > 5000) text = text.substring(0, 5000);
        StringBuilder visible = new StringBuilder();
        try {
            if (ui != null) for (AccessibilityWindowInfo window : ui.getWindows()) {
                AccessibilityNodeInfo root = window.getRoot();
                visible.append(" [window type=").append(window.getType()).append(" active=").append(window.isActive())
                        .append(" package=").append(root == null ? "null" : root.getPackageName()).append(']');
                if (root != null) root.recycle(); window.recycle();
            }
            if (ui != null) find(RUNTIME, null, n -> { if (visible.length() < 1500) visible.append(n.getText()).append(' '); return false; });
            if (ui != null && fixturePackage != null) find(fixturePackage, null, n -> { if (visible.length() < 3000) visible.append(n.getText()).append(' '); return false; });
        } catch (Throwable unavailable) { visible.append(" UI unavailable: ").append(unavailable.getClass().getSimpleName()); }
        return text + "\nUI: " + visible + "\n";
    }
    private void status(String stream) { Bundle status = new Bundle(); status.putString("stream", stream); sendStatus(0, status); }
    private static void check(boolean value, String message) { if (!value) throw new AssertionError(message); }
}
