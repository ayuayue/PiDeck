import { isNotifiableCustomType } from "../notifySummary";
import { isRetryStatusMessage } from "../timelineFailureNotice";
import type { ChatMessage } from "../../../../../shared/types";

export interface RenderableTimelineItem {
	kind: string;
	message?: { role?: string; meta?: unknown } | undefined;
}

export function isRenderableTimelineItem(item: RenderableTimelineItem): boolean {
	if (item.kind === "agent-run") return true;
	if (item.kind !== "message") return false;
	const message = item.message;
	if (!message) return false;
	if (message.role === "user" || message.role === "error") return true;
	if (message.role !== "system") return false;
	const meta = message.meta && typeof message.meta === "object" ? (message.meta as { type?: unknown; customType?: unknown }) : undefined;
	if (meta?.type === "askQuestion") return false;
	if (meta?.type === "customEntry") return true;
	if (meta?.type === "customMessage") return isNotifiableCustomType(meta.customType);
	if (meta?.type === "compaction") return false;
	if (isRetryStatusMessage(message as ChatMessage)) return false;
	return true;
}
