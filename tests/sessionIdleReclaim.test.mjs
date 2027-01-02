/**
 * 空闲会话回收：时间维度的缓存淘汰（2026-12 长跑内存轮）。
 *
 * 判据与保护集是纯策略（session-cache-policy），这里验证写路径真的按判据执行：
 * 只淘汰「久未写入 + 无活跃信号」的条目；聚焦 / 打开 Tab / 仍有 agent 绑定 / 刚写入
 * 的一律保留；草稿存放在 composer 域，不随消息缓存回收。切回语义与 LRU 淘汰相同
 * （磁盘是权威副本），所以断言只覆盖「谁被保留」而不是内容。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createStore } from "jotai/vanilla";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const atoms = loadTsCommonJs("src/renderer/src/atoms/index.ts");

const IDLE_MS = 60_000;
const NOW = 10_000_000;

function entry(updatedAt) {
	return { messages: [], revision: 0, source: "disk", updatedAt };
}

function seedCache(store, entries) {
	store.set(atoms.sessionMessagesCacheAtom, Object.fromEntries(entries.map(([id, updatedAt]) => [id, entry(updatedAt)])));
	store.set(
		atoms.sessionMessageLruAtom,
		entries.map(([id]) => id),
	);
}

test("空闲回收：只淘汰久未写入且无活跃信号的条目（含不可见无运行时的旧 Tab），草稿保留", () => {
	const store = createStore();
	seedCache(store, [
		["stale", NOW - IDLE_MS * 4],
		["fresh", NOW - 1_000],
		["idle-bg-tab", NOW - IDLE_MS * 4],
		["live-bg-tab", NOW - IDLE_MS * 4],
		["nosession-tab", NOW - IDLE_MS * 4],
		["visible-split", NOW - IDLE_MS * 4],
		["focused", NOW - IDLE_MS * 4],
		["bound-agent", NOW - IDLE_MS * 4],
		["starting-no-agent", NOW - IDLE_MS * 4],
		["detached", NOW - IDLE_MS * 4],
	]);
	store.set(atoms.sessionTabIdsAtom, ["idle-bg-tab", "live-bg-tab", "nosession-tab", "visible-split"]);
	store.set(atoms.sessionRecordsAtom, {
		"nosession-tab": { id: "nosession-tab", noSession: true },
	});
	store.set(atoms.currentSessionIdAtom, "focused");
	store.set(atoms.sessionRuntimeByIdAtom, {
		"live-bg-tab": { runtimeGeneration: 1, status: "idle", updatedAt: NOW, agentId: "agent-live" },
		"bound-agent": { runtimeGeneration: 2, status: "running", updatedAt: NOW, agentId: "agent-1" },
		"starting-no-agent": { runtimeGeneration: 1, status: "starting", updatedAt: NOW },
		detached: { runtimeGeneration: 1, status: "detached", updatedAt: NOW },
	});
	store.set(atoms.sessionDraftByIdAtom, { stale: "还没发出去的一句话" });

	assert.equal(store.set(atoms.reclaimIdleSessionStateAtom, { now: NOW, idleMs: IDLE_MS, visibleSessionIds: new Set(["visible-split"]) }), 3);
	assert.deepEqual(Object.keys(store.get(atoms.sessionMessagesCacheAtom)).sort(), ["bound-agent", "focused", "fresh", "live-bg-tab", "nosession-tab", "starting-no-agent", "visible-split"]);
	assert.deepEqual(store.get(atoms.sessionMessageLruAtom), ["fresh", "live-bg-tab", "nosession-tab", "visible-split", "focused", "bound-agent", "starting-no-agent"]);
	assert.equal(store.get(atoms.sessionDraftByIdAtom).stale, "还没发出去的一句话", "草稿不归消息缓存管，必须原样保留");
	// 第二轮没有可回收项：返回 0，且不重建 atom 值（订阅者不会被无谓唤醒）
	const cacheRef = store.get(atoms.sessionMessagesCacheAtom);
	assert.equal(store.set(atoms.reclaimIdleSessionStateAtom, { now: NOW, idleMs: IDLE_MS, visibleSessionIds: new Set(["visible-split"]) }), 0);
	assert.equal(store.get(atoms.sessionMessagesCacheAtom), cacheRef);
});

test("空闲回收：detach 后已不可能再渲染的 DSH 回显整段清除", () => {
	const store = createStore();
	seedCache(store, [["stale", NOW - IDLE_MS * 4]]);
	store.set(atoms.sessionRuntimeByIdAtom, {
		stale: { runtimeGeneration: 3, status: "idle", updatedAt: NOW, agentId: "agent-3", backend: "dsh" },
	});
	store.set(atoms.recordAskEchoAtom, {
		sessionId: "stale",
		request: { agentId: "agent-3", requestId: "req-1", method: "select", title: "选一个", options: ["A", "B"] },
		response: { value: "A" },
	});
	assert.ok(store.get(atoms.askEchoBySessionIdAtomFamily("stale")), "前置：回显已记录");
	// detach 后 agentId 消失：回显注入判据（agentId + 代匹配）永远不成立，保留只是占着整段回答文本
	store.set(atoms.sessionRuntimeByIdAtom, { stale: { runtimeGeneration: 3, status: "detached", updatedAt: NOW } });

	assert.equal(store.set(atoms.reclaimIdleSessionStateAtom, { now: NOW, idleMs: IDLE_MS }), 1);
	assert.equal(store.get(atoms.askEchoBySessionIdAtomFamily("stale")), undefined);
});

test("空闲回收：没有缓存条目时不动 LRU 与其他会话状态", () => {
	const store = createStore();
	store.set(atoms.sessionMessageLruAtom, ["ghost"]);
	const reading = { anchors: [{ rowId: "m1", offsetPx: 10 }] };
	store.set(atoms.rememberTimelineReadingAtom, { sessionId: "stale", branchKey: "branch", snapshot: reading });
	assert.equal(store.set(atoms.reclaimIdleSessionStateAtom, { now: NOW, idleMs: IDLE_MS }), 0);
	assert.deepEqual(store.get(atoms.sessionMessageLruAtom), ["ghost"]);
	assert.equal(store.get(atoms.timelineReadingByBranchAtom).get("branch")?.snapshot, reading);
});
