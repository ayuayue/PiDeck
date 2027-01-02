import type { SessionRuntimeEvent, SessionRuntimeTarget } from "../../shared/types";

export function bindingKey(target: SessionRuntimeTarget) {
	return JSON.stringify([target.sessionId, target.agentId, target.runtimeGeneration]);
}
type Decision = { kind: "succeeded" } | { kind: "failed"; error: string } | { kind: "budget"; reason: "tokens" | "cost"; error: string };

/**
 * Run 事件状态机（终态判定契约）。
 *
 * 为什么不能用 isTurnActive 缺失/false 判定完成：agents:runtime-state 事件大多是
 * 「局部补丁」——emitStreamingStatePatch（消息 flush 时 50ms 节流）与工具边沿事件
 * 只带 isStreaming/isExecutingTool，不带 isTurnActive；若把缺失字段当作 false，
 * run 会在首个流式补丁/首个工具结束时被误判为「回合已结束」→ 立即 finalize(succeeded)
 * 并 stopRuntime 杀掉 pi 进程，会话文件来不及落盘（表现为历史会话打开空白、0 token）。
 *
 * 因此终态只信 agents:state（AgentTab 快照，emitState 在 agent_settled/error/退出时发出）：
 *   idle    → 回合真正完成（settled 是 pi 的最终稳定点，无重试/压缩排队）→ succeeded
 *   error   → 回合出错（agent_end 带 error 时 tab.status 置 error）→ failed
 *   closed  → pi 进程在回合结束前退出 → failed（防止 run 挂到 timeoutMs）
 *   running → 回合开始证据（turnStarted）。DSH 控制态只有 idle/running 两值
 *             （dshRuntimeControl：turn/start → running），applyControl 在状态变化时
 *             必发 agents:state 快照；pi 只在 agent_settled/error/退出时发快照，
 *             收到 running 快照同样说明回合已开始。DSH 纯对话回合没有工具边沿、
 *             runtime-state 也没有 isTurnActive，只能靠 running 快照确认「回合开始过」
 *             ——否则 dispatch 后残留的 idle 快照会把 run 误判成完成。
 * runtime-state 只用于 turnStarted 记账、工具步数指标与预算校验。
 */

export class RunObservation {
	stepCount = 0;
	private wasExecutingTool = false;
	private turnStarted = false;
	inputTokens?: number;
	outputTokens?: number;
	costUsd?: number;
	decision?: Decision;

	// While send is in flight keep only counters and the first decisive edge.
	// No metrics, aborts or completion are published before ownership is known.
	observe(event: SessionRuntimeEvent, budget: { maxTokens?: number; maxCostUsd?: number }) {
		if (this.decision) return;
		const channel = event.sourceChannel;
		const payload = event.payload;
		if (typeof channel !== "string" || !channel.includes("state") || !isRecord(payload)) return;
		if (!channel.includes("runtime-state")) {
			switch (payload.status) {
				case "error":
					this.decision = { kind: "failed", error: typeof payload.error === "string" ? payload.error : "Runtime error" };
					break;
				case "closed":
					this.decision = { kind: "failed", error: "Runtime process exited before the run finished" };
					break;
				case "running":
					this.turnStarted = true;
					break;
				case "idle":
					if (this.turnStarted) this.decision = { kind: "succeeded" };
					break;
			}
			return;
		}
		const state = payload.state;
		if (!isRecord(state)) return;
		const tool = state.isExecutingTool === true;
		if (tool && !this.wasExecutingTool) this.stepCount++;
		if (tool || state.isTurnActive === true) this.turnStarted = true;
		this.wasExecutingTool = tool;
		const { inputTokens, outputTokens, cost } = state;
		if (typeof inputTokens === "number") this.inputTokens = inputTokens;
		if (typeof outputTokens === "number") this.outputTokens = outputTokens;
		if (typeof cost === "number") this.costUsd = cost;
		if (budget.maxTokens && typeof inputTokens === "number" && typeof outputTokens === "number" && inputTokens + outputTokens >= budget.maxTokens) {
			this.decision = { kind: "budget", reason: "tokens", error: "Exceeded token budget (" + (inputTokens + outputTokens) + " >= " + budget.maxTokens + ")" };
		} else if (budget.maxCostUsd && typeof cost === "number" && cost >= budget.maxCostUsd) {
			this.decision = { kind: "budget", reason: "cost", error: "Exceeded cost budget (" + cost + " >= " + budget.maxCostUsd + ")" };
		}
	}
}
function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
