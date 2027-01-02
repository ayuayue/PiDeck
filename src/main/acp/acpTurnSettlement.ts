/**
 * ACP 回合结算的纯判定/结果 shaping（sendPrompt 内最难懂的语义收口到这里）：
 * - settleAcpTurn 与 closeThinking：结束投影里的思考、正文和被中断的工具。
 * - resolvePromptDispatch：派发前 4 类前置拒绝（连接死/宿主指令/图片能力/回合中）。
 * - hasTurnOutput：本回合是否有可见产出（assistant/tool 条目），空回合守卫与
 *   失败路径 delivery 判定共用同一口径。
 * - emptyTurnRejection：正常结算但零输出的收口（回滚用户条目后按 rejected 返回）。
 * - escalatedStopRejection：升级强杀后的结果（delivery=unknown，不回填草稿防重发）。
 * 纯函数、可直接单测；副作用（回滚/flush/logger）留在 manager。
 */
import type { AcpStopReason } from "./acpProtocol";
import type { AcpProjectionState } from "./AcpEventProjector";

import type { ChatMessage, SendPromptInput, SendPromptResult } from "../../shared/types/session";
import type { AcpAgentRuntime, AcpAbortEscalationReason } from "./acpAgentRuntime";
import type { AcpSessionConnection } from "./AcpConnection";

/** 派发前置校验：返回收窄后的存活连接；任一拒因命中则返回 rejection（渲染层回填草稿）。 */
export function resolvePromptDispatch(input: SendPromptInput, runtime: AcpAgentRuntime): { conn: AcpSessionConnection } | { rejection: SendPromptResult } {
	const conn = runtime.conn;
	if (!conn || conn.isClosed()) {
		return { rejection: { accepted: false, error: "ACP agent process is not running", delivery: "rejected", i18nKey: "acp.processNotRunning", i18nParams: { tool: runtime.tool.name } } };
	}
	if (input.agentMessage) {
		return { rejection: { accepted: false, error: "Host instructions are not supported by ACP backend", delivery: "rejected", i18nKey: "acp.hostInstructionsUnsupported", i18nParams: { tool: runtime.tool.name } } };
	}
	// 图片按能力门控：agent 未声明 promptCapabilities.image 时发 image 块只会换来整回合
	// 协议错误（raw JSON-RPC 文本对用户无意义）；拒收并回填草稿，用本地化文案说明。
	if (input.images?.length && !runtime.agentInfo.capabilities.promptImage) {
		return { rejection: { accepted: false, error: `ACP agent ${runtime.tool.name} does not accept image input`, delivery: "rejected", i18nKey: "acp.imagesNotSupported", i18nParams: { tool: runtime.tool.name } } };
	}
	// 停止已发出但旧回合尚未收口：把新消息确定退回队列（abort-in-progress），
	// 否则直接派发会与 session/cancel 抢同一个回合，换来 CLI 的「Interrupted by user」。
	// 仅在旧回合仍活跃（turnActive）时生效：回合结算后不得残留拦住后续正常发送。
	if (runtime.turnActive && runtime.cancelling && runtime.cancelReason === "user_stop") {
		return { rejection: { accepted: false, error: "ACP abort is in progress", delivery: "rejected", deferral: "abort-in-progress", i18nKey: "app.promptQueuedForAbort" } };
	}
	if (runtime.turnActive) {
		return { rejection: { accepted: false, error: "ACP agent is still responding; stop or wait for the current turn", delivery: "rejected", i18nKey: "acp.turnBusy", i18nParams: { tool: runtime.tool.name } } };
	}
	return { conn };
}

/** 回合结算时取走本轮取消标记并立即复位 runtime：调用方用返回的快照收口本轮，
 *  同时保证 idle 推送与后续新派发看到的都是已清零的取消态（不得残留 user_stop 永久拦截发送）。 */
export function takeAcpTurnCancellation(runtime: Pick<AcpAgentRuntime, "cancelling" | "cancelReason" | "escalatedStop">): {
	wasCancelling: boolean;
	cancelReason: AcpAgentRuntime["cancelReason"];
	escalatedStop: AcpAgentRuntime["escalatedStop"];
} {
	const snapshot = { wasCancelling: runtime.cancelling, cancelReason: runtime.cancelReason, escalatedStop: runtime.escalatedStop };
	runtime.cancelling = false;
	runtime.cancelReason = null;
	return snapshot;
}

/** seededIndex 之后是否出现 assistant/tool 条目（用户条目本身不算产出）。 */
export function hasTurnOutput(messages: ChatMessage[], seededIndex: number): boolean {
	return messages.slice(seededIndex + 1).some((entry) => entry.role === "assistant" || entry.role === "tool");
}

/**
 * 本回合是否为「CLI 原生命令」派发（行首 `/`，见 composerBehavior 的「斜线命令原样发送」）。
 *
 * 判定只看写法、不看命令语义：ACP CLI 的斜杠命令（CodeBuddy 的 `/clear`、Claude 的
 * `/compact` …）由 CLI 自己执行，不出 assistant/tool 正文。它们和「事件流丢失」的空白
 * 回合在消息层面完全同形，只能靠派发内容区分（#512）。
 *
 * 放宽仅限于**零输出**回合——有正文的命令仍按普通回合走，不丢任何提示。
 */
export function isNativeCommandPrompt(input: SendPromptInput): boolean {
	const text = input.message?.trim() ?? "";
	return text.startsWith("/") && !input.images?.length;
}

/**
 * 空白回合的诊断串（进 debugDetails）：按「最可能是根因」排序——渲染层 toast 只截前
 * 140 字符，CLI 自己的报错（限流/登录失败，通常只打在 stderr）必须排在最前面。
 */
export function describeEmptyTurn(input: {
	stopReason: string;
	/** 本回合 session/update 类型 → 次数（空 = 一条 update 都没收到）。 */
	updateKinds?: ReadonlyMap<string, number>;
	/** CLI stderr 尾部（最近几行）。 */
	stderrTail?: readonly string[];
	/** 本回合收到的非 session/update 通知样本。 */
	foreignNotification?: string;
	/** session/prompt 响应里除 stopReason 之外的原始片段。 */
	rawResult?: string;
}): string {
	const parts: string[] = [];
	const stderr = (input.stderrTail ?? [])
		.filter((line) => line.trim())
		.slice(-2)
		.join(" | ")
		.slice(0, 240);
	if (stderr) parts.push(`stderr=${stderr}`);
	parts.push(`stopReason=${input.stopReason}`);
	// forEach 而不是展开：跨 realm（Node 测试加载 TS 的 vm 沙箱）时展开 Map 会失败。
	const kinds: string[] = [];
	input.updateKinds?.forEach((count, kind) => kinds.push(count > 1 ? `${kind}x${count}` : kind));
	parts.push(`updates=${kinds.length > 0 ? kinds.join(",") : "none"}`);
	if (input.foreignNotification) parts.push(`notification=${input.foreignNotification}`);
	if (input.rawResult) parts.push(`result=${input.rawResult}`);
	return parts.join("; ");
}

/** session/prompt 响应里除 stopReason/_meta 之外的原始片段（agent 可能把失败原因塞在这里）。 */
export function promptResultSnippet(result: unknown): string | undefined {
	if (!result || typeof result !== "object") return undefined;
	const rest = Object.fromEntries(Object.entries(result as Record<string, unknown>).filter(([key]) => key !== "stopReason" && key !== "_meta"));
	if (Object.keys(rest).length === 0) return undefined;
	return JSON.stringify(rest).slice(0, 240);
}

/** 正常结算但全程零输出的拒收结果（调用方已回滚用户条目并 flush）。 */
export function emptyTurnRejection(toolName: string, debugDetails?: string): SendPromptResult {
	return {
		accepted: false,
		error: `ACP agent ${toolName} completed the turn without any output`,
		delivery: "rejected",
		i18nKey: "acp.emptyTurn",
		i18nParams: { tool: toolName },
		...(debugDetails ? { debugDetails } : {}),
	};
}

/** stall 看门狗代发 cancel 后 CLI 按协议正常回 `cancelled` 的收口（#500）：`session/prompt` 是
 *  resolve 而不是 reject，走不到 catch 里的 escalatedStop 分支，回合会被谎报 `accepted: true`，
 *  用户在 UI 上只看到「说着说着就停了」且没有任何提示。happy path 用本函数按失败收口：
 *  delivery=unknown（用户消息已留在时间线，不回填草稿避免重发重复），文案说明「已自动停止」。 */
export function stalledTurnRejection(toolName: string, debugDetails?: string): SendPromptResult {
	return {
		accepted: false,
		error: `ACP agent ${toolName} produced no output for too long, so the turn was cancelled`,
		delivery: "unknown",
		i18nKey: "acp.stallForceStopped",
		i18nParams: { tool: toolName },
		...(debugDetails ? { debugDetails } : {}),
	};
}

/** 升级强杀（abort 宽限超时/二次停止/stall）的结果：delivery=unknown，不回填草稿避免重发重复。 */
export function escalatedStopRejection(reason: AcpAbortEscalationReason, message: string, toolName: string): SendPromptResult {
	return {
		accepted: false,
		error: message,
		delivery: "unknown",
		i18nKey: reason === "stall" ? "acp.stallForceStopped" : "acp.abortForceStopped",
		i18nParams: { tool: toolName },
		debugDetails: `escalated=${reason}: ${message}`,
	};
}

/**
 * 思考段终点（本地计时）：ACP wire 每帧都不带时间戳（`_meta` 是各厂商开放命名空间，没有
 * 可依赖的字段），所以思考区间只能在 chunk 到达时本地测量——起点 = 首帧 thought 到达时刻，
 * 终点 = 思考之后第一个非思考事件（正文 / 工具卡 / 切段 / 回合结算，含 abort）到达的时刻。
 *
 * 不补这一步，渲染层只能回落到 `message.timestamp`（buildTurnDisplay / groupMessages 的兜底）：
 * 它与 ACP 写入的 `thinkingStartedAt` 同值，两端相减恒为 0，用户看到「思考了 0ms」。
 * pi（timestamp + durationMs）与 DSH（事件时间）两条链路各自都写好了区间，只有 ACP 缺这一段。
 */
export function closeThinking(message: ChatMessage, now: number): ChatMessage {
	if (message.thinkingStartedAt === undefined || message.thinkingEndedAt !== undefined) return message;
	return { ...message, thinkingEndedAt: Math.max(message.thinkingStartedAt, now) };
}

/** session/prompt 结算(stopReason 回填 + 活动流式消息收口 + 思考区间收尾)。
 *
 * 思考区间收尾与切段/工具卡同一判据（closeThinking）：回合结束时思考必然已经停了，
 * abort 打断思考的场景同样按结算时刻封口——不然渲染层只能取 message.timestamp 兜底得 0ms。 */
export function settleAcpTurn(state: AcpProjectionState, stopReason: AcpStopReason | "aborted" | "error", now: number = Date.now()): AcpProjectionState {
	const active = state.activeAssistantIndex !== undefined ? state.messages[state.activeAssistantIndex] : undefined;

	const reason = stopReason === "end_turn" || stopReason === "refusal" ? "stop" : stopReason === "max_tokens" || stopReason === "max_turn_requests" ? "length" : stopReason === "cancelled" || stopReason === "aborted" ? "aborted" : "error";
	let messages = state.messages;
	if (active && state.activeAssistantIndex !== undefined) {
		messages = [...state.messages];
		messages[state.activeAssistantIndex] = { ...closeThinking(active, now), stopReason: reason };
	}
	// A failed/cancelled prompt can end without any assistant text or tool result.
	// Preserve partial payloads and distinguish interruption from a reported tool failure.
	if (reason === "aborted" || reason === "error") {
		for (let i = messages.length - 1; i >= 0; i--) {
			const row = messages[i];
			if (row.role === "user") break;
			if (row.role !== "tool" || row.meta?.status !== "running") continue;
			if (messages === state.messages) messages = [...state.messages];
			const meta = { ...row.meta, status: "error", isError: true, turnStopReason: reason, detailText: undefined };
			messages[i] = { ...row, meta };
		}
	}
	return { ...state, messages, activeAssistantIndex: undefined };
}
