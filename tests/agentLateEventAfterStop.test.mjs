import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const traceCallbacks = new Map();
const { AgentManager } = loadTsCommonJs("src/main/pi/AgentManager.ts", {
	stubs: {
		"./modelTrace/ModelTraceServer": {
			getModelTraceServer: () => ({
				ready: true,
				registerAgent: (agentId, callback) => {
					traceCallbacks.set(agentId, callback);
					return { url: "http://127.0.0.1/trace/test", token: "test-token" };
				},
				unregisterAgent: (agentId) => traceCallbacks.delete(agentId),
			}),
		},
	},
});

/**
 * M2 回归：stop()（agents.delete + clearAgentState → clearStreamGate 删封印）后，
 * 迟到 pi 流式事件不得为死 agentId 重建 messages/streamingAgents 键并外发——
 * 六处流式分支守卫补 `!runtime`（message_start/update/end +
 * tool_execution_start/end/update），拒绝「agents map 里已无 runtime」的迟到事件。
 */

function createManager() {
	const manager = new AgentManager(
		() => ({ id: "project-1", name: "Project", path: "C:/project" }),
		() => null,
		{ get: () => ({}) },
		{},
	);
	const runtime = {
		tab: {
			id: "agent-live",
			projectId: "project-1",
			cwd: "C:/project",
			title: "Session",
			status: "running",
			sessionPath: "C:/project/.pi/sessions/xxx.jsonl",
			sessionEnvironment: "native",
			sessionSource: "pi",
			createdAt: 1,
		},
		process: { client: { request: async () => ({ success: true, data: {} }) } },
	};
	manager.agents.set("agent-live", runtime);
	return manager;
}

const assistantStart = {
	type: "message_start",
	message: { role: "assistant", content: [{ type: "text", text: "" }] },
};

test("stop() 后迟到的 message_start 不得为死 agentId 重建消息（M2 回归）", () => {
	const manager = createManager();
	// agent-dead 从未注册 runtime：模拟 stop() 已 agents.delete + clearAgentState
	// （clearStreamGate 删掉了封印，这正是旧代码的泄漏窗口）
	manager.handlePiEvent("agent-dead", assistantStart);
	assert.equal(manager.messages.has("agent-dead"), false, "不得为死 agentId 重建 messages 键");
	assert.equal(manager.streamingAgents.has("agent-dead"), false, "不得重激活流式状态");
});

test("活 runtime 的 message_start 照常建流（护栏：不误伤正常路径）", () => {
	const manager = createManager();
	manager.handlePiEvent("agent-live", assistantStart);
	assert.equal(manager.streamingAgents.has("agent-live"), true);
});

test("停止封印后迟到的重试事件不重建状态卡或活动阶段", () => {
	const manager = createManager();
	const runtime = manager.agents.get("agent-live");
	runtime.tab.activity = { phase: "waiting_response", totalStartedAt: 10, phaseStartedAt: 20 };
	manager.sealAgentStream("agent-live");
	manager.clearActivity("agent-live");

	manager.handlePiEvent("agent-live", { type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 1000, errorMessage: "late" });
	manager.handlePiEvent("agent-live", { type: "auto_retry_end", attempt: 1, maxAttempts: 3, success: false, errorMessage: "late" });

	assert.equal(runtime.tab.status, "running", "迟到重试不能覆盖停止收口期间的运行状态");
	assert.equal(runtime.tab.activity, undefined, "迟到重试不能复活活动阶段");
	assert.equal(manager.messages.has("agent-live"), false, "迟到事件不得再创建重试卡/错误消息");
});

test("迟到的重试结束不能把新回复阶段退回等待或标成失败", () => {
	const manager = createManager();
	manager.handlePiEvent("agent-live", { type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 1000 });
	manager.advanceActivity("agent-live", "responding");

	manager.handlePiEvent("agent-live", { type: "auto_retry_end", attempt: 1, maxAttempts: 3, success: true });
	assert.equal(manager.agents.get("agent-live").tab.activity.phase, "responding");
	assert.equal(manager.agents.get("agent-live").tab.status, "running");
	assert.equal(manager.messages.get("agent-live")[0].meta.status, "success");

	manager.handlePiEvent("agent-live", { type: "auto_retry_end", attempt: 1, maxAttempts: 3, success: false, errorMessage: "stale failure" });
	assert.equal(manager.agents.get("agent-live").tab.activity.phase, "responding");
	assert.equal(manager.agents.get("agent-live").tab.status, "running");
});

test("最后一次尝试等待响应时收到的重试失败应正常收口", () => {
	const manager = createManager();
	manager.handlePiEvent("agent-live", { type: "auto_retry_start", attempt: 3, maxAttempts: 3, delayMs: 1000 });
	manager.advanceActivity("agent-live", "waiting_response");

	manager.handlePiEvent("agent-live", { type: "auto_retry_end", attempt: 3, maxAttempts: 3, success: false, finalError: "HTTP 429" });

	assert.equal(manager.agents.get("agent-live").tab.status, "error");
	assert.equal(manager.agents.get("agent-live").tab.activity, undefined, "终态失败立即清理活动阶段");
	assert.equal(manager.messages.get("agent-live")[0].meta.status, "error");
});

test("上一个重试 attempt 的迟到失败不能结束当前 attempt", () => {
	const manager = createManager();
	manager.handlePiEvent("agent-live", { type: "auto_retry_start", attempt: 2, maxAttempts: 3, delayMs: 1000 });
	manager.advanceActivity("agent-live", "waiting_response");

	manager.handlePiEvent("agent-live", { type: "auto_retry_end", attempt: 1, maxAttempts: 3, success: false, errorMessage: "stale attempt" });

	assert.equal(manager.agents.get("agent-live").tab.status, "running");
	assert.equal(manager.agents.get("agent-live").tab.activity.phase, "waiting_response");
	assert.equal(manager.messages.get("agent-live")[0].meta.status, "running");
});

test("最终 idle 后迟到的自动压缩不能复活会话或遗留压缩标记", () => {
	const manager = createManager();
	const runtime = manager.agents.get("agent-live");
	runtime.tab.status = "idle";
	manager.sealAgentStream("agent-live");

	manager.handlePiEvent("agent-live", { type: "compaction_start", reason: "auto" });

	assert.equal(runtime.tab.status, "idle");
	assert.equal(runtime.tab.activity, undefined);
	assert.equal(manager.rpcCompactingAgents.has("agent-live"), false);
});

test("封印后显式发起的手动压缩仍可启动", () => {
	const manager = createManager();
	const runtime = manager.agents.get("agent-live");
	runtime.tab.status = "idle";
	manager.sealAgentStream("agent-live");
	manager.compactingAgents.add("agent-live");

	manager.handlePiEvent("agent-live", { type: "compaction_start", reason: "manual" });

	assert.equal(runtime.tab.status, "running");
	assert.equal(manager.rpcCompactingAgents.has("agent-live"), true);
});

test("模型 trace 晚到、失败响应或旧 trace 不得回退/越级活动阶段", () => {
	const manager = createManager();
	manager.advanceActivity("agent-live", "processing_request", true);
	const baseTs = Date.now() + 1_000;
	manager.registerModelTraceSession("agent-live");
	const onTrace = traceCallbacks.get("agent-live");
	assert.equal(typeof onTrace, "function", "注册端点必须提供活动进度回调");

	onTrace({ kind: "request", traceId: "trace-1", ts: baseTs, payloadJson: "{}", payloadBytes: 2, truncated: false });
	assert.equal(manager.agents.get("agent-live").tab.activity.phase, "waiting_response");
	onTrace({ kind: "response", traceId: "trace-1", ts: baseTs + 1, status: 503 });
	assert.equal(manager.agents.get("agent-live").tab.activity.phase, "waiting_response", "HTTP错误响应不代表已有可消费输出");

	onTrace({ kind: "request", traceId: "trace-2", ts: baseTs + 2, payloadJson: "{}", payloadBytes: 2, truncated: false });
	onTrace({ kind: "response", traceId: "trace-1", ts: baseTs + 3, status: 200 });
	assert.equal(manager.agents.get("agent-live").tab.activity.phase, "waiting_response", "旧请求响应不能结束当前等待");
	onTrace({ kind: "response", traceId: "trace-2", ts: baseTs + 4, status: 200 });
	assert.equal(manager.agents.get("agent-live").tab.activity.phase, "waiting_output");

	manager.advanceActivity("agent-live", "responding");
	onTrace({ kind: "request", traceId: "trace-late", ts: baseTs + 5, payloadJson: "{}", payloadBytes: 2, truncated: false });
	assert.equal(manager.agents.get("agent-live").tab.activity.phase, "responding", "HTTP trace不得覆盖已到达的内容阶段");
});

test("六种迟到的消息和工具事件都不能为已停止 runtime 重建状态", () => {
	const manager = createManager();
	manager.agents.delete("agent-live");
	const lateEvents = [
		assistantStart,
		{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "late" } },
		{ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "late" }] } },
		{ type: "tool_execution_start", toolCallId: "call-late", toolName: "bash", args: { command: "echo late" } },
		{ type: "tool_execution_update", toolCallId: "call-late", partialResult: "late" },
		{ type: "tool_execution_end", toolCallId: "call-late", toolName: "bash", result: "late" },
	];

	for (const event of lateEvents) manager.handlePiEvent("agent-live", event);

	assert.equal(manager.messages.has("agent-live"), false, "迟到事件不得重建消息缓存");
	assert.equal(manager.streamingAgents.has("agent-live"), false, "迟到事件不得重建流式状态");
	assert.equal(manager.activeToolCallsByAgent.has("agent-live"), false, "迟到工具事件不得重建工具调用缓存");
	assert.equal(manager.toolExecutingByAgent.has("agent-live"), false, "迟到工具事件不得重建工具执行状态");
});
