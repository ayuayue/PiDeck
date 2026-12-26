class PromptDeliveryUnknownError extends Error {
	constructor(
		message: string,
		readonly turnInterrupted = false,
	) {
		super(message);
		this.name = "PromptDeliveryUnknownError";
	}
}

/**
 * 宿主判定「此刻不可投递」，消息既没送到也不算失败（典型是 pi 正在压缩上下文：
 * 它对本轮任何 prompt 都硬拒，与 streamingBehavior 无关）。
 *
 * 与 PromptDeliveryUnknownError 的区别：那条是「可能已送到」，绝不能再发；
 * 这条是「确定没送到」，必须留着等可投递时再发。
 */
class PromptDeferralError extends Error {
	/** 为什么不可投递（宿主给的 kind）：abort 在飞时与压缩期的后续处理不同（如 retry 节奏）。 */
	readonly kind: string | undefined;

	constructor(message: string, kind?: string) {
		super(message);
		this.name = "PromptDeferralError";
		this.kind = kind;
	}
}

/**
 * 用户主动停止导致本回合收口（ACP CLI 常回 "Interrupted by user"）。
 * 与失败区分：不回填草稿、不弹错、不清队列用户消息。
 */
class PromptCancelledError extends Error {
	constructor() {
		super("Turn stopped by user");
		this.name = "PromptCancelledError";
	}
}

export { PromptDeliveryUnknownError, PromptDeferralError, PromptCancelledError };
