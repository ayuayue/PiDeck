import { agentEventTags } from "../../../shared/ipc";
import type { AgentTab, ChatMessage } from "../../../shared/types";

type MessageWindow = { messages: ChatMessage[]; totalLength: number; windowStart?: number; fileVersion?: string; windowStartFilePos?: number };

/** Publish the restored display snapshot before terminal status releases the opening surface. */
export function emitReplacementSnapshot(agentId: string, includeMessages: boolean, deps: { findTab: (id: string) => AgentTab | undefined; getMessageWindow: (id: string) => MessageWindow; emit: (id: string, channel: string, payload: unknown) => void }): void {
	const tab = deps.findTab(agentId);
	if (!tab) return;
	if (includeMessages) deps.emit(agentId, agentEventTags.agentsMessage, { agentId, ...deps.getMessageWindow(agentId) });
	deps.emit(agentId, agentEventTags.agentsState, tab);
}
