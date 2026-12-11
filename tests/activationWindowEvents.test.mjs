import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createActivationStartingEvent, createUnboundActivationRuntimeEvent } from "../src/main/sessions/runtime/activationRuntimeEvents.ts";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { emitReplacementSnapshot } = loadTsCommonJs("src/main/sessions/runtime/replacementRuntimeSnapshot.ts");

import { sessionIpcSource } from "./helpers/sessionIpcSources.mjs";
import { mainIpcSource } from "./helpers/mainIpcSources.mjs";
import { readSessionRuntimeCoordinatorSources } from "./helpers/sessionRuntimeCoordinatorSources.mjs";

const sessionIpc = sessionIpcSource;
const mainIndex = mainIpcSource;
const coordinator = readSessionRuntimeCoordinatorSources();
const gateway = readFileSync("src/main/agents/CompositeAgentGateway.ts", "utf8");

/**
 * 2027-03 审计发现 A/B（ACP 激活窗口静默 + 重下发对多后端失效）：
 *
 * A：emitSessionRuntimeEvent 依赖 binding 才转发，而 coordinator.activate 要等
 * create+waitUntilReady 完成才 bind()——ACP 握手 ~8.5s 期间渲染层收不到任何状态，
 * 恢复条停在静态提示、加载动画数据源（status=starting）永远不出现。
 * B：emitReplacementState 只查 pi AgentManager，ACP/DSH 的 tab 查不到直接 return，
 * 换绑/重启后的「状态+消息窗口重下发」对非 pi 后端全部静默失效。
 *
 * 本契约只锚定接线形态（行为回归由 runtimeAtoms/compositeAgentGateway 测试覆盖）。
 */

test("activateRuntime 入口：激活前发合成 starting（hasLiveRuntime 守卫），成功后重下发状态+窗口", () => {
	assert.match(sessionIpc, /if \(!sessionRuntimeCoordinator\.hasLiveRuntime\(sessionId\)\)\s*emitSessionActivating\?\.\(sessionId\);/, "激活窗口的合成 starting 必须以 hasLiveRuntime 守卫（已有活 runtime 不得闪状态）");
	assert.match(sessionIpc, /if \(result\.ok\) \{\s*[^}]*emitReplacementState\(result\.value, true\);/, "激活成功必须立即补发完整 tab 状态 + 消息窗口（deckSessionId/backend 让侧栏配对即时生效）");
	assert.match(sessionIpc, /else if \(!sessionRuntimeCoordinator\.hasLiveRuntime\(sessionId\)\) \{[\s\S]*?emitSessionActivationFailed\?\.\(sessionId\);/, "激活失败且无活 runtime 时必须补发合成 error，否则加载态永挂（失败终态同样因无绑定被丢弃）");
});

test("emitSessionActivating：session 级合成 envelope（agents:state + starting + 当前代数）", () => {
	assert.match(
		mainIndex,
		/function emitSessionActivating\(sessionId: string\): void \{\s*sendSessionRuntimeEnvelope\(createActivationStartingEvent\(sessionId, sessionRuntimeCoordinator, agentEventTags\.agentsState, Date\.now\(\)\)\);\s*\}/,
		"合成事件必须走 agents:state 通道带 starting 载荷（渲染层 agents:state 分支才能吃到）",
	);
	const generations = new Map([
		["target", 3],
		["other", 12],
	]);
	const event = createActivationStartingEvent("target", { currentRuntimeGeneration: (sessionId) => generations.get(sessionId), isActivating: () => true }, "agents:state", 42);
	assert.deepEqual(event, { kind: "event", sessionId: "target", agentId: "", runtimeGeneration: 3, sourceChannel: "agents:state", payload: { status: "starting", activity: { phase: "activating", totalStartedAt: 42, phaseStartedAt: 42 } } });
	assert.match(coordinator, /currentRuntimeGeneration\(sessionId: string\): number \{\s*return this\.generationBySession\.get\(sessionId\) \?\? 0;/, "coordinator 必须公开 bind 前代数读取");
});

test("unbound activation forwards progress, not ready state ahead of the restored snapshot", () => {
	const coordinator = { isActivating: () => true, currentRuntimeGeneration: () => 4 };
	const payload = { status: "starting", activity: { phase: "initializing", totalStartedAt: 1, phaseStartedAt: 2 } };
	assert.equal(createUnboundActivationRuntimeEvent(coordinator, "session", "agents:state", payload)?.payload, payload);
	for (const status of ["idle", "running", "error", "closed"]) {
		assert.equal(createUnboundActivationRuntimeEvent(coordinator, "session", "agents:state", { status }), undefined, status);
	}
	assert.equal(createUnboundActivationRuntimeEvent(coordinator, undefined, "agents:state", payload), undefined);
	assert.equal(createUnboundActivationRuntimeEvent({ ...coordinator, isActivating: () => false }, "session", "agents:state", payload), undefined);
});

test("emitReplacementState：多后端 tab 查找（composite 优先）+ 窗口路由（无窗口实现回退全量）", () => {
	// 2027-03 重构：内联查找提成 findRuntimeTab（activateRuntime / findRuntimeAgent 共用），
	// 不变量不变——必须先问 composite（ACP/DSH 不在 pi manager 列表）。
	assert.match(mainIndex, /function findRuntimeTab\(agentId: string\): AgentTab \| undefined \{\s*return compositeAgentGateway\?\.list\(\)\.find\(\(([a-z]+)\) => \1\.id === agentId\) \?\? agentManager\.list\(\)\.find\(/, "tab 查找必须先走 composite（ACP/DSH 不在 pi manager 列表）");
	for (const backend of ["pi", "acp", "dsh"]) {
		const tab = { id: `agent-${backend}`, backend, status: "idle" };
		const snapshot = { messages: [{ id: "history", role: "user", text: "history" }], totalLength: 17, windowStart: 16, fileVersion: "v1" };
		const events = [];
		const deps = { findTab: (id) => (id === tab.id ? tab : undefined), getMessageWindow: () => snapshot, emit: (id, channel, payload) => events.push({ id, channel, payload }) };
		emitReplacementSnapshot(tab.id, true, deps);
		assert.deepEqual(
			events.map(({ channel }) => channel),
			["agents:message", "agents:state"],
			"history must precede idle",
		);
		assert.deepEqual({ ...events[0].payload }, { agentId: tab.id, ...snapshot }, "window metadata must survive resync");
		assert.equal(events[1].payload, tab);
		events.length = 0;
		emitReplacementSnapshot(tab.id, false, deps);
		assert.deepEqual(events, [{ id: tab.id, channel: "agents:state", payload: tab }]);
		events.length = 0;
		emitReplacementSnapshot("missing", true, deps);
		assert.deepEqual(events, []);
	}
	assert.match(gateway, /getMessageWindow\(agentId: string\)/, "composite 网关必须提供 getMessageWindow 路由");
	assert.match(gateway, /if \(typeof ownerWindow === "function"\) return ownerWindow\.call\(gateway, agentId\);/, "有窗口实现（pi）透传窗口协议；无实现回退 getMessages 全量");
});
