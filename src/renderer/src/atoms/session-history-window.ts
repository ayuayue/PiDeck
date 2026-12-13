import type { ChatMessage, SessionMessagePage } from "../../../shared/types";

/**
 * 历史载荷预算，独立于 main 维护的 1,200 条实时窗口。
 * 字节数按 UTF-16 JSON 保守估算，并非 JS 堆实测值；单条超大消息仍保留供阅读。
 */
export const HISTORY_WINDOW_MESSAGE_LIMIT = 512;
export const HISTORY_WINDOW_BYTE_BUDGET = 8 * 1024 * 1024;
type Cursor = Pick<SessionMessagePage, "total" | "nextBefore" | "nextBeforeEntryId" | "nextAfterEntryId" | "nextAfterRank" | "indexVersion">;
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
/** 合并前只取紧邻已读边界的一段；另一端保留游标。将批次限制在窗口的四分之一，避免一次冲掉整个视口。 */
export function adjacentHistory(messages: ChatMessage[], page: Cursor, direction: "older" | "newer") {
	return boundHistoryWindow(messages, page, direction === "older" ? "newer" : "older", HISTORY_WINDOW_MESSAGE_LIMIT / 4, HISTORY_WINDOW_BYTE_BUDGET);
}
/** 从阅读方向往回累积预算，首次超限即停止（超大的单条仍可见）。 */
export function boundHistoryWindow(messages: ChatMessage[], page: Cursor, direction: "older" | "newer", count = HISTORY_WINDOW_MESSAGE_LIMIT, budget = HISTORY_WINDOW_BYTE_BUDGET): { messages: ChatMessage[]; page: Cursor } {
	const fromHead = direction === "older";
	let kept = 0,
		bytes = 0;
	while (kept < messages.length && kept < count) {
		const message = messages[fromHead ? kept : messages.length - 1 - kept];
		bytes += messagePayloadBytes(message);
		if (kept && bytes > budget) break;
		kept++;
	}
	if (kept === messages.length) return { messages, page };
	// 从尾部取页时优先保留完整轮次。单轮超出预算时按原上限切分，保证游标前进。
	if (!fromHead) {
		for (let start = messages.length - kept; start < messages.length; start++) {
			if (messages[start].role !== "user") continue;
			kept = messages.length - start;
			break;
		}
	}
	const retained = fromHead ? messages.slice(0, kept) : messages.slice(-kept);
	const first = entryIdOf(retained[0]),
		last = entryIdOf(retained.at(-1));
	if (!first || !last) throw new Error("SESSION_HISTORY_WINDOW_IDENTITY_MISSING");
	const offset = retained[0]?.meta?._piDeckMsgSeq;
	const previous = typeof offset === "number" ? offset : Math.max(1, page.nextBefore ?? 1);
	return { messages: retained, page: fromHead ? { ...page, nextAfterEntryId: last, nextAfterRank: undefined } : { ...page, nextBefore: previous || null, nextBeforeEntryId: first } };
}
