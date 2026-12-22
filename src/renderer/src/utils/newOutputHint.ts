/**
 * 「有新内容，移动到最新」提示的纯判定逻辑。
 *
 * 基线在用户离开底部时采样（尾部消息指纹 + live 正文/思考文本）。
 * 之后只有**相对基线真的出现了新输出**才算新内容：
 * - 尾部消息变化（追加/结算/文本增长）；
 * - streaming 正文或思考文本非空且不同于基线；
 *
 * 不看 `streaming` 布尔位：用户上滚时本来就在流式中，只凭「正在流式」会立刻误报。
 */

export type NewOutputTailMessage = {
	id: string;
	role: string;
	text?: string;
	thinking?: string;
	stopReason?: string;
	images?: readonly unknown[];
	videos?: readonly unknown[];
};

export type NewOutputSnapshot = {
	tailKey: string;
	liveText: string;
	liveThinking: string;
};

export type NewOutputProbe = {
	tailKey?: string;
	liveText?: string;
	liveThinking?: string;
};

export function newOutputTailKey(message: NewOutputTailMessage | undefined): string {
	if (!message) return "";
	const textLength = message.text?.length ?? 0;
	const thinkingLength = message.thinking?.length ?? 0;
	return `${message.id}\u0000${message.role}\u0000${textLength}\u0000${thinkingLength}\u0000${message.stopReason ?? ""}\u0000${message.images?.length ?? 0}\u0000${message.videos?.length ?? 0}`;
}

export function createNewOutputSnapshot(input: { tail?: NewOutputTailMessage; liveText?: string; liveThinking?: string }): NewOutputSnapshot {
	return {
		tailKey: newOutputTailKey(input.tail),
		liveText: input.liveText ?? "",
		liveThinking: input.liveThinking ?? "",
	};
}

export function hasNewOutputSince(baseline: NewOutputSnapshot, probe: NewOutputProbe): boolean {
	if (probe.tailKey && probe.tailKey !== baseline.tailKey) return true;
	if (probe.liveText && probe.liveText !== baseline.liveText) return true;
	if (probe.liveThinking && probe.liveThinking !== baseline.liveThinking) return true;
	return false;
}
