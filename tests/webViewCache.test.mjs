import assert from "node:assert/strict";
import test from "node:test";
import { clearWebViewCache, parseWebViewCache, readWebViewCache, snapshotWebView, writeWebViewCache } from "../src/renderer/src/web/webViewCache.ts";

const state = {
	projects: [{ id: "p1", name: "笔记", path: "/notes", pinned: true }],
	sessions: [
		{ id: "s1", projectId: "p1", title: "今天", status: "ready", backend: "pi", updatedAt: 5 },
		{ id: "s2", projectId: "p1", title: "昨天", status: "ready" },
	],
	runtimes: [{ sessionId: "s1", agentId: "a1", status: "idle" }],
	pendingUiRequests: [{ sessionId: "s1", requestId: "ask" }],
};

test("snapshot keeps projects and sessions but drops pending asks", () => {
	const snapshot = snapshotWebView({ state, activeSessionId: "s1", messages: { s1: [{ id: "m1", role: "user", parts: [{ type: "text", text: "你好" }] }] } });
	assert.equal(snapshot.state.projects[0].name, "笔记");
	assert.equal(snapshot.state.sessions[1].title, "昨天");
	assert.equal(snapshot.activeSessionId, "s1");
	assert.equal(snapshot.state.pendingUiRequests, undefined);
	assert.equal(snapshot.messages.s1[0].parts[0].text, "你好");
});

test("snapshot strips oversized payloads and keeps the active session when trimming", () => {
	const huge = "data:" + "a".repeat(20_000);
	const messages = {
		s1: [{ id: "m1", role: "user", parts: [{ type: "file", url: huge, text: "b".repeat(9_000) }] }],
		s2: Array.from({ length: 40 }, (_, index) => ({ id: `old-${index}`, role: "user", parts: [{ type: "text", text: "x".repeat(40_000) }] })),
	};
	const snapshot = snapshotWebView({ state, activeSessionId: "s1", messages });
	assert.equal(snapshot.messages.s1[0].parts[0].url, "");
	assert.equal(snapshot.messages.s1[0].parts[0].text.length, 8_000);
	assert.ok(snapshot.messages.s1);
	assert.equal(JSON.stringify(snapshot).length <= 1_200_000, true);
});

test("corrupt or empty cache does not pretend to be a saved view", () => {
	assert.equal(parseWebViewCache({ version: 1, activeSessionId: "", state: { projects: [], sessions: [], runtimes: [] }, messages: {} }), null);
	assert.equal(parseWebViewCache({ version: 2, activeSessionId: "s1", state, messages: {} }), null);
	assert.equal(parseWebViewCache(null), null);
	const storage = { getItem: () => "{", setItem() {}, removeItem() {} };
	assert.equal(readWebViewCache(storage), null);
});

test("write and clear round-trip through the provided storage", () => {
	const saved = new Map();
	const storage = {
		getItem: (key) => saved.get(key) ?? null,
		setItem: (key, value) => saved.set(key, value),
		removeItem: (key) => saved.delete(key),
	};
	writeWebViewCache({ state, activeSessionId: "s1", messages: {} }, storage);
	const restored = readWebViewCache(storage);
	assert.equal(restored.state.sessions[0].title, "今天");
	assert.equal(restored.state.sessions[0].backend, "pi");
	clearWebViewCache(storage);
	assert.equal(readWebViewCache(storage), null);
});
