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
/** 保留读者刚请求的一端；仅在保留区间两端都有稳定身份、可重新取页时允许淘汰。 */
export function boundHistoryWindow(messages: ChatMessage[], page: Cursor, direction: "older" | "newer"): { messages: ChatMessage[]; page: Cursor } {
	let start = 0,
		end = messages.length;
	let bytes = messages.reduce((sum, message) => sum + messagePayloadBytes(message), 0);
	// 裁剪判据按方向分开：
	// - newer（往下翻）：保留尾部，条数上限是内存闸门，超了就从头裁；
	// - older（往上翻）：条数**不是**闸门，只受字节预算约束。原因是 older 从尾部裁，
	//   裁掉的正是读者下方那一段，滑条会当场缩短（用户报的「滑条忽长忽短」就是它）；
	//   实测 3000 轮真实会话上滚 5 步就从 5506px 掉到 2748px。
	// older（往上翻）不按字节裁：裁的是读者下方那一段，滑条会当场缩短（「忽长忽短」的根）。
	const overLimit = () => direction === "newer" && (end - start > HISTORY_WINDOW_MESSAGE_LIMIT || bytes > HISTORY_WINDOW_BYTE_BUDGET);
	while (end - start > 1 && overLimit()) {
		if (direction === "older") bytes -= messagePayloadBytes(messages[--end]);
		else bytes -= messagePayloadBytes(messages[start++]);
	}
	if (start === 0 && end === messages.length) return { messages, page };
	const retained = messages.slice(start, end);
	const first = entryIdOf(retained[0]),
		last = entryIdOf(retained.at(-1));
	if (!first || !last) throw new Error("SESSION_HISTORY_WINDOW_IDENTITY_MISSING");
	return { messages: retained, page: { ...page, ...(start > 0 ? { nextBefore: Math.max(1, page.nextBefore ?? 1), nextBeforeEntryId: first } : {}), ...(end < messages.length ? { nextAfterEntryId: last } : {}) } };
}
