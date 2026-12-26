import type { ComposerAgentMode, ImageContent } from "../../../shared/types";

/** Renderer 中仍未被 pi 明确接收的消息快照。 */
export type QueuedPromptStatus = "pending" | "sending" | "failed" | "unknown";

export interface QueuedPromptSnapshot {
	id: string;
	message: string;
	displayText: string;
	images?: ImageContent[];
	/** Original delivery intent; direct submissions use "direct" for neutral card copy. */
	behavior: "steer" | "followUp" | "direct";
	agentMode: ComposerAgentMode;
	templateDescription?: string;
	timestamp: number;
	status?: QueuedPromptStatus;
	error?: string;
	/** 由停止期间退回的消息组成的前置段；仅用于保持连续 atFront 入队的发送顺序。 */
	frontOfQueue?: boolean;
	turnInterrupted?: boolean;
}

export type QueuedPromptMap = Record<string, QueuedPromptSnapshot[]>;

/** 队列面板默认最多展示的行数，超出以 +N 提示。 */
export const QUEUED_PROMPT_VISIBLE = 3;

export function replaceSessionQueue(current: QueuedPromptMap, sessionId: string, updater: (queue: QueuedPromptSnapshot[]) => QueuedPromptSnapshot[]): QueuedPromptMap {
	const nextQueue = updater(current[sessionId] ?? []);
	const next = { ...current };
	if (nextQueue.length > 0) next[sessionId] = nextQueue;
	else delete next[sessionId];
	return next;
}

/**
 * 入队；默认不限制数量，显式传入 limit 时满员返回原 map。
 * 调用方应检查返回值 length 是否增加，以决定是否 toast / 保留输入。
 */
export function enqueuePrompt(current: QueuedPromptMap, sessionId: string, prompt: QueuedPromptSnapshot, limit: number = Infinity, atFront = false): QueuedPromptMap {
	const existing = current[sessionId] ?? [];
	if (existing.length >= limit) return current;
	const item = { ...prompt, status: "pending" as const, error: undefined, ...(atFront ? { frontOfQueue: true } : {}) };
	// atFront 项要整体排在旧队列前，但同一前置段内部仍按发送顺序 FIFO；否则第二条
	// 停止期间退回的消息会插到第一条之前。
	return replaceSessionQueue(current, sessionId, (queue) => {
		if (!atFront) return [...queue, item];
		const firstOldIndex = queue.findIndex((queued) => !queued.frontOfQueue);
		const insertAt = firstOldIndex < 0 ? queue.length : firstOldIndex;
		return [...queue.slice(0, insertAt), item, ...queue.slice(insertAt)];
	});
}

/**
 * 提到队首（「立即发送」）：idle drain 与 steer drain 都按队列顺序 claim，提到队首即
 * 「下一条就是它」。failed 项顺带复位成 pending —— 否则 claimPrompt 会跳过它。
 */
export function promotePrompt(current: QueuedPromptMap, sessionId: string, promptId: string): QueuedPromptMap {
	return replaceSessionQueue(current, sessionId, (queue) => {
		const index = queue.findIndex((prompt) => prompt.id === promptId);
		if (index < 0) return queue;
		const target = queue[index];
		const promoted = target.status === "failed" ? { ...target, status: "pending" as const, error: undefined } : target;
		if (index === 0 && promoted === target) return queue;
		return [promoted, ...queue.filter((_, position) => position !== index)];
	});
}

/** 面板只展示前 visibleLimit 条，其余用 +N 提示。 */
export function getQueuedPromptView(queue: QueuedPromptSnapshot[], visibleLimit: number = QUEUED_PROMPT_VISIBLE): { visible: QueuedPromptSnapshot[]; hiddenCount: number } {
	const limit = Math.max(0, visibleLimit);
	return {
		visible: queue.slice(0, limit),
		hiddenCount: Math.max(0, queue.length - limit),
	};
}

/** 撤回输入框：sending/unknown 禁用（可能已提交，防双发/误导）。 */
export function canRetractQueuedPromptToInput(status?: QueuedPromptStatus): boolean {
	return status !== "sending" && status !== "unknown";
}

/** 丢弃：sending 禁用；unknown 仅清提示，pending/failed 真正移除。 */
export function canDiscardQueuedPrompt(status?: QueuedPromptStatus): boolean {
	return status !== "sending";
}

/** 矩阵项的可用性提示：disabled=false 可操作；disabled=true 时给出禁用原因，供 UI 渲染 tooltip/aria。 */
export type QueueControlHint = { disabled: false; reason?: undefined } | { disabled: true; reason: "sending" | "unknown" };

/**
 * 队列面板只展示「还没派发给后端」的行。claim 之后本条已经作为用户消息上屏，不再是排队内容；
 * 尤其是 ACP —— `session/prompt` 的回包就是整个回合的结算，投递确认要等到回合结束，
 * 继续展示 sending 行会让队首在整轮里看起来像「队列没清空」。
 * 派发被拒或结果未知时状态回落为 failed/unknown，行会重新显形供用户处理。
 */
export function visibleQueuedPrompts(queue: QueuedPromptSnapshot[]): QueuedPromptSnapshot[] {
	return queue.filter((prompt) => prompt.status !== "sending");
}

/** 撤回（撤回修改）的可用性：sending/unknown 禁用，原因用于展示禁用提示。 */
export function retractControlHint(status?: QueuedPromptStatus): QueueControlHint {
	if (status === "sending") return { disabled: true, reason: "sending" };
	if (status === "unknown") return { disabled: true, reason: "unknown" };
	return { disabled: false };
}

/** 丢弃的可用性：仅 sending 禁用，原因用于展示禁用提示。 */
export function discardControlHint(status?: QueuedPromptStatus): QueueControlHint {
	if (status === "sending") return { disabled: true, reason: "sending" };
	return { disabled: false };
}

/** 改投递方式（插入/排队）：sending/unknown 已离开关闭窗口，不能再改。 */
export function canChangeQueuedPromptBehavior(status?: QueuedPromptStatus): boolean {
	return status !== "sending" && status !== "unknown";
}

/** 把尚未投递的条目改成插入当前回合或排队到下一轮；非法状态原样返回。 */
export function updateQueuedPromptBehavior(current: QueuedPromptMap, sessionId: string, promptId: string, behavior: "steer" | "followUp"): QueuedPromptMap {
	return replaceSessionQueue(current, sessionId, (queue) =>
		queue.map((prompt) => {
			if (prompt.id !== promptId) return prompt;
			if (!canChangeQueuedPromptBehavior(prompt.status)) return prompt;
			if (prompt.behavior === behavior) return prompt;
			return { ...prompt, behavior };
		}),
	);
}

export function retryFailedPrompt(current: QueuedPromptMap, sessionId: string, promptId: string): QueuedPromptMap {
	return replaceSessionQueue(current, sessionId, (queue) => queue.map((prompt) => (prompt.id === promptId && prompt.status === "failed" ? { ...prompt, status: "pending", error: undefined } : prompt)));
}

/**
 * 只有尚未提交或已被 pi 明确拒绝的消息可撤回。sending 可能已经被接收，unknown
 * 更明确表示结果不可判定；删除这两类快照会让用户误以为消息肯定没有送达。
 */
export function retractPrompt(current: QueuedPromptMap, sessionId: string, promptId: string): QueuedPromptMap {
	return replaceSessionQueue(current, sessionId, (queue) => queue.filter((prompt) => prompt.id !== promptId || prompt.status === "sending" || prompt.status === "unknown"));
}

/** 用户检查会话后仅移除未知结果提示；该操作永远不重新提交原快照。 */
export function acknowledgeUnknownPrompt(current: QueuedPromptMap, sessionId: string, promptId: string): QueuedPromptMap {
	return replaceSessionQueue(current, sessionId, (queue) => queue.filter((prompt) => prompt.id !== promptId || prompt.status !== "unknown"));
}

/** 原子 claim 指定快照；只有 pending 能进入 sending。 */
export function claimPrompt(current: QueuedPromptMap, sessionId: string, promptId: string): { queues: QueuedPromptMap; prompt?: QueuedPromptSnapshot } {
	const prompt = current[sessionId]?.find((item) => item.id === promptId);
	if (!prompt || (prompt.status != null && prompt.status !== "pending")) {
		return { queues: current };
	}
	return {
		queues: replaceSessionQueue(current, sessionId, (queue) => queue.map((item) => (item.id === promptId ? { ...item, status: "sending", error: undefined } : item))),
		prompt,
	};
}

/** idle drain 严格只查看队首；失败/未知队首会阻止越过它发送后续消息。 */
export function claimIdleHead(current: QueuedPromptMap, sessionId: string): { queues: QueuedPromptMap; prompt?: QueuedPromptSnapshot } {
	const head = current[sessionId]?.[0];
	if (!head) return { queues: current };
	return claimPrompt(current, sessionId, head.id);
}

export type QueuedPromptOutcome = { type: "accepted" } | { type: "deferred" } | { type: "failed" | "unknown"; error: string; turnInterrupted?: boolean };

export function resolveClaimedPrompt(current: QueuedPromptMap, sessionId: string, promptId: string, outcome: QueuedPromptOutcome): QueuedPromptMap {
	return replaceSessionQueue(current, sessionId, (queue) => {
		const live = queue.find((prompt) => prompt.id === promptId);
		if (!live || live.status !== "sending") return queue;
		if (outcome.type === "accepted") {
			return queue.filter((prompt) => prompt.id !== promptId);
		}
		// deferred：宿主判定「此刻不可投递」（压缩上下文期间 pi 硬拒任何 prompt）。
		// 消息既没进会话日志也不算失败——退回 pending 留在队列里，等可投递时由 drain 再发。
		if (outcome.type === "deferred") {
			return queue.map((prompt) => (prompt.id === promptId ? { ...prompt, status: "pending" as const, error: undefined } : prompt));
		}
		return queue.map((prompt) => (prompt.id === promptId ? { ...prompt, status: outcome.type, error: outcome.error, ...(outcome.turnInterrupted ? { turnInterrupted: true } : {}) } : prompt));
	});
}

/** 同一 final tool-end 窗口按队列顺序原子 claim 第一个 pending steer。 */
export function claimNextSteerPrompt(current: QueuedPromptMap, sessionId: string): { queues: QueuedPromptMap; prompt?: QueuedPromptSnapshot } {
	for (const prompt of current[sessionId] ?? []) {
		// Any indeterminate/in-flight predecessor is an ordering barrier, regardless of its delivery
		// mode. Pending follow-up entries may be skipped intentionally so a later steer can still join
		// the current turn, but rejected/unknown predecessors require explicit user resolution first.
		if (prompt.status === "failed" || prompt.status === "unknown" || prompt.status === "sending") {
			return { queues: current };
		}
		if (prompt.behavior !== "steer") continue;
		return claimPrompt(current, sessionId, prompt.id);
	}
	return { queues: current };
}
