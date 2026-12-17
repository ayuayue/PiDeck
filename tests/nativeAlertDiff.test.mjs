import assert from "node:assert/strict";
import test from "node:test";
import { diffNativeAlerts, enqueueNativeAlert, notificationId, restoreAlertMemory, shouldPostNativeAlert, snapshotAlertMemory } from "../src/renderer/src/mobile/nativeAlertDiff.ts";

const running = { sessions: [{ id: "s1", title: "修通知" }], runtimes: [{ sessionId: "s1", status: "running" }], pendingUiRequests: [] };

test("first snapshot seeds and does not notify", () => {
	const seeded = diffNativeAlerts(null, running);
	assert.deepEqual(seeded.alerts, []);
	assert.equal(seeded.memory.busy.has("s1"), true);
});

test("leaving a busy runtime notifies done once", () => {
	const seeded = diffNativeAlerts(null, running);
	const done = diffNativeAlerts(seeded.memory, { sessions: running.sessions, runtimes: [{ sessionId: "s1", status: "idle" }] });
	assert.deepEqual(done.alerts, [{ kind: "done", sessionId: "s1", sessionTitle: "修通知", question: "" }]);
	assert.deepEqual(diffNativeAlerts(done.memory, { sessions: running.sessions, runtimes: [{ sessionId: "s1", status: "idle" }] }).alerts, []);
});

test("a new ask notifies once and a different session ask still notifies in the foreground", () => {
	const seeded = diffNativeAlerts(null, running);
	const ask = { sessionId: "s1", requestId: "q1", title: "要继续吗" };
	const first = diffNativeAlerts(seeded.memory, { ...running, pendingUiRequests: [ask] });
	assert.equal(first.alerts.length, 1);
	assert.equal(first.alerts[0].kind, "ask");
	assert.equal(first.alerts[0].question, "要继续吗");
	assert.deepEqual(diffNativeAlerts(first.memory, { ...running, pendingUiRequests: [ask] }).alerts, []);
	assert.equal(shouldPostNativeAlert({ active: true, catchUp: false, kind: "ask", sessionId: "s1", visibleSessionId: "s1" }), false);
	assert.equal(shouldPostNativeAlert({ active: true, catchUp: false, kind: "ask", sessionId: "s2", visibleSessionId: "s1" }), true);
	assert.equal(shouldPostNativeAlert({ active: true, catchUp: false, kind: "done", sessionId: "s1", visibleSessionId: "s1" }), false);
	assert.equal(shouldPostNativeAlert({ active: true, catchUp: false, kind: "done", sessionId: "s1", visibleSessionId: "s2" }), true);
	assert.equal(shouldPostNativeAlert({ active: false, catchUp: false, kind: "done", sessionId: "s1", visibleSessionId: "s1" }), true);
	assert.equal(shouldPostNativeAlert({ active: true, catchUp: true, kind: "done", sessionId: "s1", visibleSessionId: "s1" }), true);
});

test("a killed process can still notify from the saved busy snapshot", () => {
	const seeded = diffNativeAlerts(null, running);
	const restored = restoreAlertMemory(snapshotAlertMemory(seeded.memory));
	const done = diffNativeAlerts(restored, { sessions: running.sessions, runtimes: [{ sessionId: "s1", status: "idle" }] });
	assert.equal(done.alerts[0]?.kind, "done");
	assert.equal(restoreAlertMemory({ busy: [], asks: [] }), null);
	assert.equal(restoreAlertMemory({ busy: ["ok", 1, ""], asks: "no" })?.busy.has("ok"), true);
});

test("failed notifications keep one latest alert per session and kind", () => {
	const first = { kind: "done", sessionId: "s1", sessionTitle: "A", question: "" };
	const newer = { kind: "done", sessionId: "s1", sessionTitle: "B", question: "" };
	const ask = { kind: "ask", sessionId: "s1", sessionTitle: "A", question: "q" };
	const queued = enqueueNativeAlert(enqueueNativeAlert([first], newer), ask);
	assert.deepEqual(queued, [newer, ask]);
	const capped = enqueueNativeAlert([first, ask], newer, 1);
	assert.deepEqual(capped, [newer]);
});

test("notification ids stay stable and in the plugin range", () => {
	const id = notificationId("ask", "s1");
	assert.equal(id, notificationId("ask", "s1"));
	assert.notEqual(id, notificationId("done", "s1"));
	assert.equal(id >= 1 && id <= 2_000_000_000, true);
});
