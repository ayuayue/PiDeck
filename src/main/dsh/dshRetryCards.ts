import type { DshProjection } from "./dshEventProjector";

/** 重试后的首帧流式增量（正文/思考/工具调用 delta）即证明重试成功，不等整条 assistant 终态。 */
export function isRetryOutputDelta(type: string): boolean {
	return type === "assistant/chunk" || type === "assistant/live-chunk" || type === "text-chunks" || type === "reasoning-chunks";
}

/**
 * 批量结算未收口的重试状态卡（openRetryCardIds）：改写 status/i18nKey/text，
 * 文案键与 pi 侧 auto_retry 卡共用（diagnostic.retrySucceeded / retryFailed），
 * i18nParams/attempt 等元数据保留（渲染层 RetryStep 读取计数与倒计时）。
 */
export function settleOpenRetryCards(next: DshProjection, status: "success" | "error"): void {
	const ids = new Set(next.openRetryCardIds ?? []);
	if (ids.size === 0) return;
	next.messages = next.messages.map((message) => {
		if (!ids.has(message.id) || message.role !== "system") return message;
		const attempt = typeof message.meta?.attempt === "number" ? message.meta.attempt : 0;
		const maxAttempts = typeof message.meta?.maxAttempts === "number" ? message.meta.maxAttempts : 0;
		const countText = maxAttempts > 0 ? `${attempt}/${maxAttempts}` : String(attempt || 1);
		return {
			...message,
			text: status === "success" ? `自动重试成功，共重试 ${attempt} 次` : `自动重试失败，已重试 ${countText} 次`,
			meta: {
				...message.meta,
				status,
				i18nKey: status === "success" ? "diagnostic.retrySucceeded" : "diagnostic.retryFailed",
			},
		};
	});
	next.openRetryCardIds = [];
	next.messagesChanged = true;
}
