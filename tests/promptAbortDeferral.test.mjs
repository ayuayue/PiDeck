import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { AgentManager } = loadTsCommonJs("src/main/pi/AgentManager.ts");

/**
 * abort 在飞期间的投递语义（用户反馈：停掉会话后立刻发下一条，消息被吞）。
 *
 * 首次修复把前端的发送状态在 stop 完成后复位了（消息确实发了出去），但下一层又吞了：
 * abort RPC 还在飞时 pi 仍 isStreaming，主进程于是把新 prompt 以 `streamingBehavior: "steer"`
 * 塞过去 —— pi 回 success 并把它放进自己的 steer 队列，然后 abort 收尾把整队清空，
 * jsonl 里没有这条消息。
 *
 * 正确语义与压缩期间同形：此刻不可投递 —— 既不 accepted（会被当已投递丢掉），
 * 也不是失败（用户没做错事），退回队列等 abort settled 后由 drain 自动补发。
 */

function createManager(requestHandler) {
	const manager = new AgentManager(
		() => ({ id: "project-1", name: "Project", path: "C:/project" }),
		() => null,
		{ get: () => ({ rpcTimeout: 30_000 }) },
		{},
		undefined,
		undefined,
		undefined,
		() => "",
	);
	const runtime = {
		tab: {
			id: "agent-1",
			deckSessionId: "session-1",
			runtimeGeneration: 1,
			projectId: "project-1",
			cwd: "C:/project",
			title: "Session",
			status: "idle",
			sessionPath: "C:/project/.pi/sessions/xxx.jsonl",
			sessionEnvironment: "native",
			sessionSource: "pi",
			createdAt: 1,
		},
		process: {
			isRunning: () => true,
			getDiagnostics: () => null,
			stop: () => {},
			client: { request: requestHandler },
		},
	};
	manager.agents.set("agent-1", runtime);
	return { manager, runtime };
}

function messagesOf(manager) {
	return manager.messages.get("agent-1") ?? [];
}

function rejectionCards(manager) {
	return messagesOf(manager).filter((message) => message.role === "error" || message.meta?.i18nKey === "diagnostic.promptRejected");
}

test("abort 在飞期间发送：宿主退回 deferral，不向 pi 发 steer、不写失败消息", async () => {
	const prompts = [];
	const { manager } = createManager(async (payload) => {
		if (payload.type === "prompt") prompts.push(payload);
		return { success: true, data: { disposition: "started" } };
	});
	// 停止请求已发出、还没等到 pi 的 agent_settled
	manager.abortGate.seal("agent-1");

	const result = await manager.sendPrompt({ agentId: "agent-1", message: "继续" });

	assert.equal(result.accepted, false);
	assert.equal(result.deferral, "abort-in-progress", "渲染层靠这个标记把消息留在队列，而不是判失败");
	assert.equal(result.i18nKey, "diagnostic.abortInProgress");
	assert.equal(prompts.length, 0, "abort 在飞时绝不能以 steer 塞给 pi：abort 收尾会清空 steer 队列");
	assert.equal(rejectionCards(manager).length, 0, "abort 窗口里的退回不是「消息发送失败」");
});

test("abort 落定（settled）后同一条消息正常发送（守卫不粘住）", async () => {
	const prompts = [];
	const { manager } = createManager(async (payload) => {
		if (payload.type === "prompt") {
			prompts.push(payload);
			return { success: true, data: { disposition: "started" } };
		}
		return { success: true, data: {} };
	});
	manager.abortGate.seal("agent-1");
	const deferred = await manager.sendPrompt({ agentId: "agent-1", message: "继续" });
	assert.equal(deferred.deferral, "abort-in-progress");

	manager.abortGate.noteAbortSettled("agent-1");
	const accepted = await manager.sendPrompt({ agentId: "agent-1", message: "继续" });
	assert.equal(accepted.accepted, true);
	assert.equal(prompts.length, 1);
});

test("非 abort 窗口不受影响（回归：正常发送照常）", async () => {
	const prompts = [];
	const { manager } = createManager(async (payload) => {
		if (payload.type === "prompt") {
			prompts.push(payload);
			return { success: true, data: { disposition: "started" } };
		}
		return { success: true, data: {} };
	});

	const result = await manager.sendPrompt({ agentId: "agent-1", message: "正常一条" });

	assert.equal(result.accepted, true);
	assert.equal(result.deferral, undefined);
	assert.equal(prompts.length, 1);
});

test("fallback 解除 waiting 但升级仍在飞时仍判 aborting（不误放新的发送）", async () => {
	const prompts = [];
	const { manager } = createManager(async (payload) => {
		if (payload.type === "prompt") prompts.push(payload);
		return { success: true, data: { disposition: "started" } };
	});
	// abort 时建了升级上下文；1.5s 的 fallback 会把 waiting 清掉，但 pi 仍在流式（升级未清）
	manager.abortGate.beginEscalation("agent-1", false);
	assert.equal(manager.abortGate.isAborting("agent-1"), true, "升级在飞期间必须仍视为 aborting");

	const result = await manager.sendPrompt({ agentId: "agent-1", message: "继续" });
	assert.equal(result.deferral, "abort-in-progress");
	assert.equal(prompts.length, 0);

	// 只有真的 settle（noteAbortSettled 同时清 waiting 与升级）后才放行
	manager.abortGate.noteAbortSettled("agent-1");
	assert.equal(manager.abortGate.isAborting("agent-1"), false);
	const accepted = await manager.sendPrompt({ agentId: "agent-1", message: "继续" });
	assert.equal(accepted.accepted, true);
});
