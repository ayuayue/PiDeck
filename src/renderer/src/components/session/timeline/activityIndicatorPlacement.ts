import type { AgentActivity } from "../../../../../shared/types/agent";

export function resolveActivityIndicatorPlacement(input: { hasActiveConversation: boolean; cancelling: boolean; isRuntimeBusy: boolean; isStarting?: boolean; activity?: AgentActivity; messageCount: number }): "empty" | "messages" | undefined {
	if (!input.hasActiveConversation || input.cancelling || (!input.isRuntimeBusy && !input.isStarting && !input.activity)) return undefined;
	return input.messageCount === 0 ? "empty" : "messages";
}
