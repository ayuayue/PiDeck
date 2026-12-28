/**
 * 用户停止后的会话恢复：abort 标记（cancelling / cancelReason=user_stop）只属于「在途回合」，
 * 回合一旦结算（CLI 回 cancelled 或 RPC 错误收口）就必须清掉。否则 resolvePromptDispatch
 * 会把之后每条新消息都当成「abort in progress」永久拒收——runtime 状态还是 idle，
 * 会话却再也发不出东西（2026-12-28 生产日志实测：点过一次停止后 13 连拒）。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { harness, waitFor } from "./helpers/acpAgentHarness.mjs";

function agentHandler(sessionId, state) {
	return (frame, { writeFromCli }) => {
		if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
		if (frame.method === "session/new") return { sessionId };
		if (frame.method === "session/prompt") {
			state.promptCalls += 1;
			if (state.promptCalls === 1) {
				state.pendingPromptId = frame.id;
				return undefined; // 挂起：等 abort 后由测试按场景回包
			}
			// 后续回合要有可见输出，否则空白回合守卫会拒收（与本次缺陷无关）
			writeFromCli({
				jsonrpc: "2.0",
				method: "session/update",
				params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } },
			});
			return { stopReason: "end_turn" };
		}
		return {};
	};
}

test("用户停止后回合以 cancelled 结算：下一条消息必须能重新派发", async (t) => {
	const state = { promptCalls: 0, pendingPromptId: null };
	const { manager, createAgent, lastProc } = harness(t, { handler: agentHandler("sess-abort-settled", state) });
	const tab = await createAgent();
	const first = manager.sendPrompt({ agentId: tab.id, message: "long task" });
	await waitFor(() => state.pendingPromptId !== null, "first prompt dispatched");
	await manager.abort(tab.id);
	assert.equal(lastProc().methodFrames("session/cancel").length, 1);
	lastProc().writeFromCli({ jsonrpc: "2.0", id: state.pendingPromptId, result: { stopReason: "cancelled" } });
	const firstResult = await first;
	assert.equal(firstResult.accepted, true, "用户停止的 cancelled 回合按成功结算（既有语义）");
	// 复现：停止收口之后再发一条消息
	const second = await manager.sendPrompt({ agentId: tab.id, message: "next" });
	assert.equal(second.accepted, true, `停止后的新消息不得被 abort in-progress 永久拒收：${second.error ?? ""}`);
	assert.equal(state.promptCalls, 2, "第二条消息应真正以 session/prompt 帧发出");
});

test("用户停止后 CLI 以 RPC 错误收口（Interrupted by user）：下一条消息必须能重新派发", async (t) => {
	const state = { promptCalls: 0, pendingPromptId: null };
	const { manager, createAgent, lastProc } = harness(t, { handler: agentHandler("sess-abort-rpc-error", state) });
	const tab = await createAgent();
	const first = manager.sendPrompt({ agentId: tab.id, message: "long task" });
	await waitFor(() => state.pendingPromptId !== null, "first prompt dispatched");
	await manager.abort(tab.id);
	lastProc().writeFromCli({ jsonrpc: "2.0", id: state.pendingPromptId, error: { code: -32000, message: "Interrupted by user" } });
	const firstResult = await first;
	assert.equal(firstResult.accepted, false);
	assert.equal(firstResult.cancelled, true, "用户主动停止的 RPC 错误按取消结算");
	const second = await manager.sendPrompt({ agentId: tab.id, message: "next" });
	assert.equal(second.accepted, true, `停止后的新消息不得被 abort in-progress 永久拒收：${second.error ?? ""}`);
	assert.equal(state.promptCalls, 2, "第二条消息应真正以 session/prompt 帧发出");
});
