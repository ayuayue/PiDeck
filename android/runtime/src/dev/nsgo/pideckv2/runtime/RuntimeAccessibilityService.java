package dev.nsgo.pideckv2.runtime;

import android.accessibilityservice.AccessibilityService;
import android.graphics.Rect;
import android.graphics.PixelFormat;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.WindowManager;
import android.view.View;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

public final class RuntimeAccessibilityService extends AccessibilityService {
    private static final int MAX_NODES = 200;
    private static final int MAX_DEPTH = 20;
    private static final int MAX_TEXT = 256;
    private static final int MAX_INPUT_PREVIEW = 120;
    private static final long APPROVAL_TIMEOUT_MS = 15000;
    private static volatile RuntimeAccessibilityService instance;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final AtomicLong generationCounter = new AtomicLong();
    private final AtomicLong approvalCounter = new AtomicLong();
    private final AtomicBoolean writeInProgress = new AtomicBoolean();
    // Snapshot and window state are only read or mutated on the Android main thread.
    private final Map<String, NodeRef> currentNodes = new HashMap<>();
    private long currentGeneration;
    private int snapshotWindowId = -1;
    private String snapshotPackageName;
    private WindowManager windowManager;
    private View approvalView;
    private long activeApprovalId;
    private Runnable approvalTimeout;
    private CountDownLatch approvalLatch;
    private boolean[] approvalDecision;
    private NodeRef approvalNode;

    private static final class Fingerprint {
        final String resourceId;
        final String className;
        final int left, top, right, bottom;
        final String text, description;
        final boolean password;

        Fingerprint(AccessibilityNodeInfo node) {
            resourceId = bounded(node.getViewIdResourceName(), 256);
            className = bounded(node.getClassName(), 128);
            Rect rect = new Rect();
            node.getBoundsInScreen(rect);
            left = rect.left; top = rect.top; right = rect.right; bottom = rect.bottom;
            password = node.isPassword();
            text = password ? "" : bounded(node.getText(), MAX_TEXT);
            description = password ? "" : bounded(node.getContentDescription(), MAX_TEXT);
        }

        boolean matches(AccessibilityNodeInfo node) {
            Fingerprint other = new Fingerprint(node);
            return resourceId.equals(other.resourceId) && className.equals(other.className)
                    && left == other.left && top == other.top && right == other.right && bottom == other.bottom
                    && text.equals(other.text) && description.equals(other.description) && password == other.password;
        }
    }

    private static final class NodeRef {
        final int windowId;
        final String packageName;
        final long generation;
        final int[] path;
        final Fingerprint fingerprint;
        NodeRef(int windowId, String packageName, long generation, int[] path, Fingerprint fingerprint) {
            this.windowId = windowId;
            this.packageName = packageName;
            this.generation = generation;
            this.path = path;
            this.fingerprint = fingerprint;
        }
    }

    private static final class WindowIdentity {
        final int windowId;
        final String packageName;
        WindowIdentity(int windowId, String packageName) {
            this.windowId = windowId;
            this.packageName = packageName;
        }
    }

    private static final class ActionContext {
        final WindowIdentity window;
        final long generation;
        final NodeRef node;
        ActionContext(WindowIdentity window, long generation, NodeRef node) {
            this.window = window;
            this.generation = generation;
            this.node = node;
        }
    }

    @Override public void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
        windowManager = (WindowManager) getSystemService(WINDOW_SERVICE);
    }

    @Override public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null) return;
        CharSequence packageName = event.getPackageName();
        if (packageName != null && getPackageName().contentEquals(packageName)) return;
        int type = event.getEventType();
        boolean contentChanged = type == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED;
        if (type != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED && type != AccessibilityEvent.TYPE_WINDOWS_CHANGED && !contentChanged) return;
        if (snapshotWindowId < 0 || (contentChanged && approvalNode == null)) return;
        try {
            ActiveRoot active = activeRoot();
            if (active.windowId != snapshotWindowId || !active.packageName.equals(snapshotPackageName))
                invalidateNodesOnMain();
            else if (approvalNode != null)
                resolveOnMain(approvalNode, active);
        } catch (Exception unavailable) { invalidateNodesOnMain(); }
    }

    @Override public void onInterrupt() {
        RuntimeService service = RuntimeService.current();
        if (service != null) service.setPhoneControlEnabled(false);
        invalidateControl();
    }

    @Override public boolean onUnbind(android.content.Intent intent) {
        RuntimeService service = RuntimeService.current();
        if (service != null) service.setPhoneControlEnabled(false);
        invalidateControl();
        instance = null;
        return super.onUnbind(intent);
    }

    @Override public void onDestroy() {
        RuntimeService service = RuntimeService.current();
        if (service != null) service.setPhoneControlEnabled(false);
        invalidateControl();
        instance = null;
        super.onDestroy();
    }

    public static boolean isConnected() { return instance != null; }

    /** Revoke snapshots and any pending approval on the service's main thread. */
    static void invalidateControl() {
        RuntimeAccessibilityService service = instance;
        if (service == null) return;
        service.runOnMain(() -> {
            service.invalidateNodesOnMain();
            service.clearApprovalOnMain(service.activeApprovalId, false);
        });
    }

    static String screen() throws Exception {
        RuntimeAccessibilityService service = instance;
        if (service == null) throw new PhoneBridge.HttpException(503, "accessibility_unavailable");
        if (service.writeInProgress.get()) throw new PhoneBridge.HttpException(409, "action_in_progress");
        return service.callOnMain(() -> {
            if (service.writeInProgress.get()) throw new PhoneBridge.HttpException(409, "action_in_progress");
            return service.screenOnMain();
        });
    }

    static void operate(String action, String nodeId, String text, String direction, AtomicBoolean canceled) throws Exception {
        RuntimeAccessibilityService service = instance;
        if (service == null) throw new PhoneBridge.HttpException(503, "accessibility_unavailable");
        service.approveAndOperate(action, nodeId, text, direction, canceled);
    }

    private <T> T callOnMain(Callable<T> task) throws Exception {
        if (Looper.myLooper() == Looper.getMainLooper()) return task.call();
        final Object[] value = new Object[1];
        final Exception[] error = new Exception[1];
        AtomicBoolean canceled = new AtomicBoolean();
        CountDownLatch latch = new CountDownLatch(1);
        if (!main.post(() -> {
            try {
                if (!canceled.get()) value[0] = task.call();
            } catch (Exception e) {
                error[0] = e;
            } finally {
                latch.countDown();
            }
        })) throw new PhoneBridge.HttpException(503, "accessibility_unavailable");
        try {
            if (!latch.await(5, TimeUnit.SECONDS)) {
                canceled.set(true);
                throw new PhoneBridge.HttpException(504, "accessibility_timeout");
            }
        } catch (InterruptedException e) {
            canceled.set(true);
            Thread.currentThread().interrupt();
            throw new PhoneBridge.HttpException(503, "request_interrupted");
        }
        if (error[0] != null) throw error[0];
        @SuppressWarnings("unchecked") T result = (T) value[0];
        return result;
    }

    private void runOnMain(Runnable task) {
        if (Looper.myLooper() == Looper.getMainLooper()) task.run();
        else if (!main.post(task)) writeInProgress.set(false);
    }

    private String screenOnMain() throws Exception {
        if (!controlEnabled()) throw new PhoneBridge.HttpException(403, "phone_control_disabled");
        invalidateNodesOnMain();
        ActiveRoot active = activeRoot();
        long generation = currentGeneration;
        JSONArray nodes = new JSONArray();
        collect(active.root, active.windowId, active.packageName, new int[0], 0, generation, nodes);
        snapshotWindowId = active.windowId;
        snapshotPackageName = active.packageName;
        JSONObject result = new JSONObject();
        result.put("packageName", active.packageName);
        result.put("nodes", nodes);
        return result.toString();
    }

    private void collect(AccessibilityNodeInfo node, int windowId, String packageName, int[] path, int depth,
                         long generation, JSONArray output) throws Exception {
        if (node == null || depth > MAX_DEPTH || output.length() >= MAX_NODES || !node.isVisibleToUser()) return;
        Fingerprint fingerprint = new Fingerprint(node);
        String id = "g" + generation + ":" + output.length();
        JSONObject item = new JSONObject();
        item.put("id", id);
        item.put("text", fingerprint.password ? "" : fingerprint.text);
        item.put("description", fingerprint.password ? "" : fingerprint.description);
        item.put("className", fingerprint.className);
        item.put("clickable", node.isClickable());
        item.put("editable", node.isEditable() && !fingerprint.password);
        item.put("scrollable", node.isScrollable());
        JSONArray rect = new JSONArray();
        rect.put(fingerprint.left).put(fingerprint.top).put(fingerprint.right).put(fingerprint.bottom);
        item.put("bounds", rect);
        output.put(item);
        currentNodes.put(id, new NodeRef(windowId, packageName, generation, path, fingerprint));
        for (int i = 0; i < node.getChildCount() && output.length() < MAX_NODES; i++) {
            int[] childPath = new int[path.length + 1];
            System.arraycopy(path, 0, childPath, 0, path.length);
            childPath[path.length] = i;
            collect(node.getChild(i), windowId, packageName, childPath, depth + 1, generation, output);
        }
    }

    private static String bounded(CharSequence value, int max) {
        if (value == null) return "";
        String text = value.toString();
        return text.length() <= max ? text : text.substring(0, max);
    }

    private void approveAndOperate(String action, String nodeId, String text, String direction, AtomicBoolean canceled) throws Exception {
        if (!writeInProgress.compareAndSet(false, true))
            throw new PhoneBridge.HttpException(409, "action_in_progress");
        final long approvalId = approvalCounter.incrementAndGet();
        try {
            checkRequest(canceled);
            ActionContext context = callOnMain(() -> actionContextOnMain(action, nodeId));
            String actionLabel = RuntimeText.get(this, actionLabel(action));
            String packageLabel = context.window.packageName.isEmpty()
                    ? RuntimeText.get(this, "unknown_package") : context.window.packageName;
            String preview = "input".equals(action) ? inputPreview(text) : null;
            CountDownLatch latch = new CountDownLatch(1);
            boolean[] decision = new boolean[1];
            callOnMain(() -> {
                checkRequest(canceled);
                showApprovalOnMain(approvalId, actionLabel, packageLabel, preview, context.node, latch, decision);
                return null;
            });
            boolean approved;
            try {
                approved = latch.await(APPROVAL_TIMEOUT_MS, TimeUnit.MILLISECONDS) && decision[0];
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new PhoneBridge.HttpException(503, "request_interrupted");
            }
            if (!approved) throw new PhoneBridge.HttpException(403, "action_not_approved");
            if (!controlEnabled()) throw new PhoneBridge.HttpException(403, "phone_control_disabled");
            callOnMain(() -> {
                performApprovedActionOnMain(action, text, direction, context, canceled);
                return null;
            });
        } finally {
            // Also fence a main-thread task that was already validating when its caller timed out.
            canceled.set(true);
            runOnMain(() -> {
                clearApprovalOnMain(approvalId, false);
                invalidateNodesOnMain();
                writeInProgress.set(false);
            });
        }
    }

    private ActionContext actionContextOnMain(String action, String nodeId) throws Exception {
        ActiveRoot active = activeRoot();
        WindowIdentity current = new WindowIdentity(active.windowId, active.packageName);
        if (currentGeneration == 0 || snapshotWindowId != current.windowId
                || !current.packageName.equals(snapshotPackageName))
            throw new PhoneBridge.HttpException(409, "screen_snapshot_required");
        NodeRef ref = null;
        if ("click".equals(action) || "input".equals(action) || "scroll".equals(action)) {
            ref = currentNodes.get(nodeId);
            if (ref == null || ref.generation != currentGeneration)
                throw new PhoneBridge.HttpException(409, "stale_node_id");
            AccessibilityNodeInfo node = resolveOnMain(ref, active);
            if ("input".equals(action) && (node.isPassword() || !node.isEditable()))
                throw new PhoneBridge.HttpException(403, "input_not_allowed");
            if ("click".equals(action) && !node.isClickable())
                throw new PhoneBridge.HttpException(403, "click_not_allowed");
            if ("scroll".equals(action) && !node.isScrollable())
                throw new PhoneBridge.HttpException(403, "scroll_not_allowed");
        }
        return new ActionContext(current, currentGeneration, ref);
    }

    private static String inputPreview(String text) {
        if (text == null) return "";
        String safe = text.replace('\n', ' ').replace('\r', ' ');
        if (safe.length() <= MAX_INPUT_PREVIEW) return safe;
        return safe.substring(0, MAX_INPUT_PREVIEW) + "…";
    }

    private void checkRequest(AtomicBoolean canceled) throws PhoneBridge.HttpException {
        if (canceled.get()) throw new PhoneBridge.HttpException(503, "request_interrupted");
        if (!controlEnabled()) throw new PhoneBridge.HttpException(403, "phone_control_disabled");
    }

    private void performApprovedActionOnMain(String action, String text, String direction, ActionContext context, AtomicBoolean canceled) throws Exception {
        checkRequest(canceled);
        if (currentGeneration != context.generation || snapshotWindowId != context.window.windowId
                || !context.window.packageName.equals(snapshotPackageName))
            throw new PhoneBridge.HttpException(409, "stale_snapshot");
        WindowIdentity active = activeIdentityOnMain();
        if (!sameWindow(context.window, active)) throw new PhoneBridge.HttpException(409, "foreground_window_changed");
        checkRequest(canceled);
        boolean ok;
        switch (action) {
            case "back":
                ok = performGlobalAction(GLOBAL_ACTION_BACK);
                break;
            case "home":
                ok = performGlobalAction(GLOBAL_ACTION_HOME);
                break;
            case "click": {
                AccessibilityNodeInfo node = resolveOnMain(context.node, activeRoot());
                checkRequest(canceled);
                ok = node.isClickable() && node.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                break;
            }
            case "input": {
                AccessibilityNodeInfo node = resolveOnMain(context.node, activeRoot());
                if (node.isPassword() || !node.isEditable())
                    throw new PhoneBridge.HttpException(403, "input_not_allowed");
                android.os.Bundle args = new android.os.Bundle();
                args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text);
                checkRequest(canceled);
                ok = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
                break;
            }
            case "scroll": {
                AccessibilityNodeInfo node = resolveOnMain(context.node, activeRoot());
                if (!node.isScrollable()) throw new PhoneBridge.HttpException(403, "scroll_not_allowed");
                int scrollAction = "backward".equals(direction)
                        ? AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD : AccessibilityNodeInfo.ACTION_SCROLL_FORWARD;
                checkRequest(canceled);
                ok = node.performAction(scrollAction);
                break;
            }
            default:
                throw new PhoneBridge.HttpException(422, "unsupported_action");
        }
        if (!ok) throw new PhoneBridge.HttpException(409, "action_failed");
        invalidateNodesOnMain();
    }

    private AccessibilityNodeInfo resolveOnMain(NodeRef ref, ActiveRoot active) throws Exception {
        if (ref == null || ref.generation != currentGeneration)
            throw new PhoneBridge.HttpException(409, "stale_node_id");
        if (ref.windowId != active.windowId || !ref.packageName.equals(active.packageName))
            throw new PhoneBridge.HttpException(409, "foreground_window_changed");
        AccessibilityNodeInfo node = active.root;
        for (int childIndex : ref.path) {
            if (childIndex < 0 || childIndex >= node.getChildCount())
                throw new PhoneBridge.HttpException(409, "stale_node_id");
            node = node.getChild(childIndex);
            if (node == null) throw new PhoneBridge.HttpException(409, "stale_node_id");
        }
        if (!node.refresh()) throw new PhoneBridge.HttpException(409, "stale_node_id");
        if (!ref.fingerprint.matches(node)) throw new PhoneBridge.HttpException(409, "node_changed");
        return node;
    }

    private ActiveRoot activeRoot() throws Exception {
        for (AccessibilityWindowInfo window : getWindows()) {
            if (window.getType() != AccessibilityWindowInfo.TYPE_APPLICATION || !window.isActive()) continue;
            AccessibilityNodeInfo root = window.getRoot();
            if (root == null) continue;
            String packageName = String.valueOf(root.getPackageName());
            if (getPackageName().equals(packageName)) continue;
            return new ActiveRoot(window.getId(), packageName, root);
        }
        throw new PhoneBridge.HttpException(409, "no_active_application_window");
    }

    private WindowIdentity activeIdentityOnMain() throws Exception {
        ActiveRoot active = activeRoot();
        return new WindowIdentity(active.windowId, active.packageName);
    }

    private static boolean sameWindow(WindowIdentity left, WindowIdentity right) {
        return left.windowId == right.windowId && left.packageName.equals(right.packageName);
    }

    private static final class ActiveRoot {
        final int windowId;
        final String packageName;
        final AccessibilityNodeInfo root;
        ActiveRoot(int id, String pkg, AccessibilityNodeInfo value) {
            windowId = id; packageName = pkg; root = value;
        }
    }

    private boolean controlEnabled() {
        RuntimeService service = RuntimeService.current();
        return service != null && service.isPhoneControlEnabled();
    }

    private String actionLabel(String action) {
        switch (action) {
            case "click": return "phone_action_click";
            case "input": return "phone_action_input";
            case "scroll": return "phone_action_scroll";
            case "back": return "phone_action_back";
            case "home": return "phone_action_home";
            default: return "phone_action_screen";
        }
    }

    private void showApprovalOnMain(long id, String action, String packageName, String preview, NodeRef node,
                                    CountDownLatch latch, boolean[] decision) {
        if (!controlEnabled() || windowManager == null || approvalView != null) {
            decision[0] = false;
            latch.countDown();
            return;
        }
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (getResources().getDisplayMetrics().density * 16);
        panel.setPadding(pad, pad, pad, pad);
        panel.setBackgroundColor(0xfff5f1e9);
        TextView title = new TextView(this);
        title.setText(RuntimeText.get(this, "action_approval_title"));
        title.setTextSize(18);
        panel.addView(title);
        TextView message = new TextView(this);
        String prompt = RuntimeText.get(this, "phone_action_prompt", action, packageName);
        if (preview != null && !preview.isEmpty()) prompt += "\n“" + preview + "”";
        message.setText(prompt);
        panel.addView(message);
        LinearLayout buttons = new LinearLayout(this);
        Button deny = new Button(this);
        deny.setText(RuntimeText.get(this, "deny_action"));
        Button approve = new Button(this);
        approve.setText(RuntimeText.get(this, "approve_action"));
        approve.setFilterTouchesWhenObscured(true);
        buttons.addView(deny, new LinearLayout.LayoutParams(0, -2, 1));
        buttons.addView(approve, new LinearLayout.LayoutParams(0, -2, 1));
        panel.addView(buttons);
        activeApprovalId = id;
        approvalLatch = latch;
        approvalDecision = decision;
        approvalNode = node;
        decision[0] = false;
        deny.setOnClickListener(v -> clearApprovalOnMain(id, false));
        approve.setOnClickListener(v -> clearApprovalOnMain(id, true));
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.TOP;
        try {
            approvalView = panel;
            windowManager.addView(panel, params);
            approvalTimeout = () -> clearApprovalOnMain(id, false);
            main.postDelayed(approvalTimeout, APPROVAL_TIMEOUT_MS);
        } catch (RuntimeException e) {
            approvalView = null;
            activeApprovalId = 0;
            approvalLatch = null;
            approvalDecision = null;
            approvalNode = null;
            decision[0] = false;
            latch.countDown();
        }
    }

    private void clearApprovalOnMain(long id, boolean allow) {
        if (id == 0 || id != activeApprovalId) return;
        if (approvalTimeout != null) main.removeCallbacks(approvalTimeout);
        approvalTimeout = null;
        if (approvalView != null && windowManager != null) {
            try { windowManager.removeView(approvalView); } catch (RuntimeException ignored) { }
        }
        approvalView = null;
        activeApprovalId = 0;
        CountDownLatch latch = approvalLatch;
        approvalLatch = null;
        boolean[] decision = approvalDecision;
        approvalDecision = null;
        approvalNode = null;
        if (decision != null) decision[0] = allow;
        if (latch != null) latch.countDown();
    }

    private void invalidateNodesOnMain() {
        clearApprovalOnMain(activeApprovalId, false);
        currentNodes.clear();
        currentGeneration = generationCounter.incrementAndGet();
        snapshotWindowId = -1;
        snapshotPackageName = null;
    }

}
