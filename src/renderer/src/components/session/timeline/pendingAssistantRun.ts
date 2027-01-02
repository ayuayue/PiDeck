/**
 * 发送后、首个 assistant 骨架到达前的占位 run（纯函数，可单测）。
 *
 * 真实 assistant 骨架要等后端 message_start / 首个增量才入列；此前时间线只有用户气泡，
 * 回复块整段空白。这里按最后一条用户消息锚定一个空 assistant 骨架，让 TurnRow 先渲染
 * 行头（后端 logo + 发送时间）；正文等 Live 通道或真实骨架接管后自然填入。
 * 真实骨架一到（最后一条消息变成 assistant）占位立即撤掉，不留双份。
 */
import type { ChatMessage } from "../../../../../shared/types";
import { isWaitingPrompt } from "../../app/appUtils/groupMessages";
import type { AgentRunItem } from "../../app/AppUtils";

const PENDING_ASSISTANT_PREFIX = "pending-assistant:";

export type PendingAssistantSource = Pick<ChatMessage, "id" | "agentId" | "role" | "timestamp" | "meta">;

export function pendingAssistantRunId(userMessageId: string): string {
	return `${PENDING_ASSISTANT_PREFIX}${userMessageId}`;
}

export function isPendingAssistantRunId(runId: string): boolean {
	return runId.startsWith(PENDING_ASSISTANT_PREFIX);
}

export function resolvePendingAssistantRun(input: { hasActiveConversation: boolean; hasNewerMessages: boolean; isTurnRunning: boolean; sendStatus?: string; lastMessage?: PendingAssistantSource }): AgentRunItem | undefined {
	const last = input.lastMessage;
	if (!input.hasActiveConversation || input.hasNewerMessages || !last) return undefined;
	// 只在「刚发完、助手还没接上」的等待窗口出现：工具运行中（最后一条是 tool）不算。
	if (last.role !== "user" || (input.isTurnRunning && isWaitingPrompt(last))) return undefined;
	if (!input.isTurnRunning && input.sendStatus !== "sending" && input.sendStatus !== "activating") return undefined;
	const id = pendingAssistantRunId(last.id);
	const timestamp = Number.isFinite(last.timestamp) && last.timestamp > 0 ? last.timestamp : Date.now();
	const message: ChatMessage = {
		id,
		agentId: last.agentId ?? "",
		role: "assistant",
		text: "",
		timestamp,
		stopReason: "pending",
	};
	return {
		kind: "agent-run",
		id,
		items: [{ kind: "message", message }],
		startedAt: timestamp,
		endedAt: timestamp,
		askWaitMs: 0,
		askPending: false,
	};
}
