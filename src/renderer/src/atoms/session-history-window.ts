import type { ChatMessage, SessionMessagePage } from "../../../shared/types";

/**
 * 历史载荷预算，独立于 main 维护的 1,200 条实时窗口。
 * 字节数按 UTF-16 JSON 保守估算，并非 JS 堆实测值；单条超大消息仍保留供阅读。
 */
export const HISTORY_WINDOW_MESSAGE_LIMIT = 512;
export const HISTORY_WINDOW_BYTE_BUDGET = 8 * 1024 * 1024;
type Cursor = Pick<SessionMessagePage, "total" | "nextBefore" | "nextBeforeEntryId" | "nextAfterEntryId" | "indexVersion">;
export function entryIdOf(message: ChatMessage | undefined): string | undefined {
	const id = message?.meta?.entryId;
	return typeof id === "string" && id.length > 0 ? id : undefined;
}
const weights = new WeakMap<ChatMessage, number>();
export function messagePayloadBytes(message: ChatMessage): number {
	let value = weights.get(message);
	if (value === undefined) {
		value = JSON.stringify(message).length * 2;
		weights.set(message, value);
	}
	return value;
}
/** 取页锚点必须能在会话文件中定位。压缩摘要是插入正文之间的展示卡片。 */
export function boundHistoryWindow(messages: ChatMessage[], page: Cursor, direction: "older" | "newer"): { messages: ChatMessage[]; page: Cursor } {
	let start = 0,
		end = messages.length;
	let bytes = messages.reduce((sum, message) => sum + messagePayloadBytes(message), 0);
	while (end - start > 1 && (end - start > HISTORY_WINDOW_MESSAGE_LIMIT || bytes > HISTORY_WINDOW_BYTE_BUDGET)) {
		if (direction === "older") bytes -= messagePayloadBytes(messages[--end]);
		else bytes -= messagePayloadBytes(messages[start++]);
	}
	if (start === 0 && end === messages.length) return { messages, page };
	const retained = messages.slice(start, end);
	const first = entryIdOf(retained[0]?.meta?.type === "compaction" ? retained[1] : retained[0]);
	const last = entryIdOf(retained.at(-1)?.meta?.type === "compaction" ? retained.at(-2) : retained.at(-1));
	if (!first || !last) throw new Error("SESSION_HISTORY_WINDOW_IDENTITY_MISSING");
	return { messages: retained, page: { ...page, ...(start > 0 ? { nextBefore: Math.max(1, page.nextBefore ?? 1), nextBeforeEntryId: first } : {}), ...(end < messages.length ? { nextAfterEntryId: last } : {}) } };
}
