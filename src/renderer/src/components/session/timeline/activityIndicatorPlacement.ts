import type { AgentActivity } from "../../../../../shared/types/agent";

/** 响应状态条只属于 composer：无论是否已有消息，都在输入区顶端呈现。 */
export function resolveActivityIndicatorPlacement(input: { hasActiveConversation: boolean; cancelling: boolean; isRuntimeBusy: boolean; isStarting?: boolean; activity?: AgentActivity }): "composer" | undefined {
	if (!input.hasActiveConversation || input.cancelling || (!input.isRuntimeBusy && !input.isStarting && !input.activity)) return undefined;
	return "composer";
}
