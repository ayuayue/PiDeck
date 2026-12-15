import assert from "node:assert/strict";
import test from "node:test";
import { createStore } from "jotai/vanilla";

import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * Live 思考段换 id 时的旧段释放。
 *
 * 主进程 rebind（liveStreamChannel.rebindSegmentFrom/To）与「上一段没等到 History
 * 交接就开新段」都会让旧 id 永远等不到 done/History 释放；旧实现只在清通道/交接时
 * 释放当前 liveId，旧条目 + 它的 atomFamily 实例按轮次无限留在 Map 里。
 */
const atoms = loadTsCommonJs("src/renderer/src/atoms/session-atoms.ts");

function thinkingEvent(sessionId, agentId, payload) {
	return {
		kind: "event",
		sessionId,
		agentId,
		runtimeGeneration: 1,
		sourceChannel: "agents:thinking",
		payload,
	};
}

function messageEvent(sessionId, agentId, messages) {
	return {
		kind: "event",
		sessionId,
		agentId,
		runtimeGeneration: 1,
		sourceChannel: "agents:message",
		payload: { messages },
	};
}

function bind(store, sessionId, agentId = `a-${sessionId}`) {
	store.set(atoms.bindSessionRuntimeAtom, { sessionId, agentId, runtimeGeneration: 1, status: "running" });
	return agentId;
}

function beginThinking(store, sessionId, agentId, id, text, startedAt = 1) {
	store.set(atoms.applySessionRuntimeEventAtom, thinkingEvent(sessionId, agentId, { agentId, id, text, startedAt, endedAt: 0, done: false }));
}

function endThinking(store, sessionId, agentId, id, text, startedAt = 1, endedAt = 2) {
	store.set(atoms.applySessionRuntimeEventAtom, thinkingEvent(sessionId, agentId, { agentId, id, text, startedAt, endedAt, done: true }));
}

function thinkingIds(store) {
	return Object.keys(store.get(atoms.streamingThinkingByIdAtom));
}

test("1000 轮换 id：旧 live 段被释放，表不随轮次增长", () => {
	const store = createStore();
	const sessionId = "s1";
	const agentId = bind(store, sessionId);
	const firstFamily = atoms.streamingThinkingEntryByIdAtomFamily("msg-thinking-m0");

	for (let turn = 0; turn < 1000; turn += 1) {
		const messageId = `m${turn}`;
		const thinkingId = `msg-thinking-${messageId}`;
		beginThinking(store, sessionId, agentId, thinkingId, `reason ${turn}`, turn);
		endThinking(store, sessionId, agentId, thinkingId, `reason ${turn}`, turn, turn + 1);
		// History 没有同段 thinking（provider 不落盘 / 只落正文）：旧实现在这里永久残留。
		store.set(atoms.applySessionRuntimeEventAtom, messageEvent(sessionId, agentId, [{ id: messageId, agentId, role: "assistant", text: "ok", timestamp: turn }]));
		assert.ok(thinkingIds(store).length <= 1, `turn ${turn}: ${thinkingIds(store).join(",")}`);
	}

	assert.deepEqual(thinkingIds(store), ["msg-thinking-m999"]);
	assert.equal(store.get(atoms.liveThinkingIdBySessionAtom)[sessionId], "msg-thinking-m999");
	// atomFamily 实例同样成对释放（remove 后再取是新实例，不是同一缓存 atom）。
	assert.notEqual(atoms.streamingThinkingEntryByIdAtomFamily("msg-thinking-m0"), firstFamily);
});

test("流中换 id（主进程 rebind）：旧 id 条目立即释放，新段继续", () => {
	const store = createStore();
	const sessionId = "s2";
	const agentId = bind(store, sessionId);
	const staleFamily = atoms.streamingThinkingEntryByIdAtomFamily("msg-thinking-old");

	beginThinking(store, sessionId, agentId, "msg-thinking-old", "partial", 10);
	assert.equal(thinkingIds(store).length, 1);
	// rebind / 新段：没有 done，也没有 History 交接
	beginThinking(store, sessionId, agentId, "msg-thinking-new", "partial2", 11);

	assert.deepEqual(thinkingIds(store), ["msg-thinking-new"]);
	assert.equal(store.get(atoms.streamingThinkingByIdAtom)["msg-thinking-new"]?.text, "partial2");
	assert.equal(store.get(atoms.liveThinkingIdBySessionAtom)[sessionId], "msg-thinking-new");
	assert.notEqual(atoms.streamingThinkingEntryByIdAtomFamily("msg-thinking-old"), staleFamily);
});

test("同一 id 被别的会话占用时换认不清对方条目", () => {
	const store = createStore();
	const session1 = "s3";
	const session2 = "s4";
	bind(store, session1);
	const agent2 = bind(store, session2);
	store.set(atoms.streamingThinkingByIdAtom, {
		shared: { sessionId: session1, text: "keep me", startedAt: 1, endedAt: 0, streaming: true },
	});
	store.set(atoms.liveThinkingIdBySessionAtom, { [session2]: "shared" });

	beginThinking(store, session2, agent2, "msg-thinking-s4", "other", 5);

	assert.equal(store.get(atoms.streamingThinkingByIdAtom).shared?.text, "keep me");
	assert.equal(store.get(atoms.streamingThinkingByIdAtom).shared?.sessionId, session1);
	assert.equal(store.get(atoms.streamingThinkingByIdAtom)["msg-thinking-s4"]?.sessionId, session2);
});

test("detach 遇到同 id 被别的会话占用时不删对方条目与 family", () => {
	const store = createStore();
	const session1 = "s7";
	const session2 = "s8";
	bind(store, session1);
	bind(store, session2);
	store.set(atoms.streamingThinkingByIdAtom, {
		shared: { sessionId: session1, text: "keep me", startedAt: 1, endedAt: 0, streaming: true },
	});
	store.set(atoms.liveThinkingIdBySessionAtom, { [session2]: "shared" });
	const sharedFamily = atoms.streamingThinkingEntryByIdAtomFamily("shared");

	store.set(atoms.applySessionRuntimeEventAtom, { kind: "detach", sessionId: session2, agentId: "a-s8", runtimeGeneration: 1, sourceChannel: "agents:runtime", payload: undefined });

	assert.equal(store.get(atoms.streamingThinkingByIdAtom).shared?.text, "keep me");
	assert.equal(atoms.streamingThinkingEntryByIdAtomFamily("shared"), sharedFamily);
	assert.equal(store.get(atoms.liveThinkingIdBySessionAtom)[session2], undefined);
});

test("History 就绪只释放本会话拥有的同 id 思考条目", () => {
	const store = createStore();
	const session1 = "s9";
	const session2 = "s10";
	bind(store, session1);
	bind(store, session2);
	store.set(atoms.streamingThinkingByIdAtom, {
		"msg-thinking-shared": { sessionId: session1, text: "keep me", startedAt: 1, endedAt: 2, streaming: false },
	});
	store.set(atoms.liveThinkingIdBySessionAtom, { [session2]: "msg-thinking-shared" });
	store.set(atoms.sessionMessagesCacheAtom, {
		[session2]: {
			revision: 1,
			messages: [{ id: "shared", agentId: "a-s10", role: "assistant", text: "ok", thinking: "history thinking", timestamp: 1 }],
		},
	});
	const sharedFamily = atoms.streamingThinkingEntryByIdAtomFamily("msg-thinking-shared");

	store.set(atoms.applySessionRuntimeEventAtom, messageEvent(session2, "a-s10", [{ id: "shared", agentId: "a-s10", role: "assistant", text: "ok", thinking: "history thinking", timestamp: 1 }]));

	assert.equal(store.get(atoms.streamingThinkingByIdAtom)["msg-thinking-shared"]?.text, "keep me");
	assert.equal(atoms.streamingThinkingEntryByIdAtomFamily("msg-thinking-shared"), sharedFamily);
	assert.equal(store.get(atoms.liveThinkingIdBySessionAtom)[session2], "msg-thinking-shared");
});

test("detach 收口本会话全部残留段，不动其它会话", () => {
	const store = createStore();
	const session1 = "s5";
	const session2 = "s6";
	const agent1 = bind(store, session1);
	const agent2 = bind(store, session2);
	beginThinking(store, session1, agent1, "msg-thinking-s5", "live", 1);
	store.set(atoms.streamingThinkingByIdAtom, (prev) => ({
		...prev,
		"msg-thinking-early": { sessionId: session1, text: "early leftover", startedAt: 1, endedAt: 2, streaming: false },
	}));
	beginThinking(store, session2, agent2, "msg-thinking-s6", "keep", 1);

	store.set(atoms.applySessionRuntimeEventAtom, { kind: "detach", sessionId: session1, agentId: agent1, runtimeGeneration: 1, sourceChannel: "agents:runtime", payload: undefined });

	assert.deepEqual(thinkingIds(store), ["msg-thinking-s6"]);
	assert.equal(store.get(atoms.liveThinkingIdBySessionAtom)[session1], undefined);
	assert.equal(store.get(atoms.liveThinkingIdBySessionAtom)[session2], "msg-thinking-s6");
});

test("1000 次会话切换 + 交替思考：按会话有界，草稿/待答不被清", () => {
	const store = createStore();
	const sessions = ["a", "b", "c"];
	const agents = Object.fromEntries(sessions.map((sessionId) => [sessionId, bind(store, sessionId)]));
	const ui = store.get(atoms.sessionRuntimeUiByIdAtom);
	store.set(atoms.sessionRuntimeUiByIdAtom, {
		...ui,
		a: {
			agentId: agents.a,
			runtimeGeneration: 1,
			requests: { r1: { request: { id: "r1", kind: "ask" }, status: "pending" } },
			widgets: {},
			editorText: "draft text",
			revision: 1,
		},
	});

	for (let step = 0; step < 1000; step += 1) {
		const sessionId = sessions[step % sessions.length];
		const agentId = agents[sessionId];
		const thinkingId = `msg-thinking-${sessionId}-${step}`;
		beginThinking(store, sessionId, agentId, thinkingId, `r${step}`, step);
		assert.ok(thinkingIds(store).length <= sessions.length);
	}

	assert.equal(thinkingIds(store).length, sessions.length);
	assert.equal(store.get(atoms.sessionRuntimeUiByIdAtom).a?.editorText, "draft text");
	assert.equal(store.get(atoms.sessionRuntimeUiByIdAtom).a?.requests.r1?.status, "pending");
	assert.equal(store.get(atoms.liveThinkingIdBySessionAtom).a, "msg-thinking-a-999");
});
