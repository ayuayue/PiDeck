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
export function boundHistoryWindow(messages: ChatMessage[], page: Cursor, direction: "older" | "newer", targetEntryId?: string, reserveOverlap = false, turnLimit = 18): { messages: ChatMessage[]; page: Cursor } {
	// 大图不参与折叠历史的驻留；只给本地、能按文件条目重读的工具结果留下定位信息。
	if (turnLimit !== Infinity && messages.some((m) => m.role === "tool" && m.images?.length) && messages.reduce((n, m) => n + messagePayloadBytes(m), 0) > HISTORY_WINDOW_BYTE_BUDGET / 2) {
		messages = messages.map((message) => {
			if (message.role !== "tool" || !message.images?.length || !entryIdOf(message)) return message;
			const { images, ...rest } = message;
			return { ...rest, meta: { ...rest.meta, deferredImageCount: images.length } };
		});
	}
	const divisor = reserveOverlap ? 2 : 1;
	// 短消息同样有渲染成本：以完整提问轮为界，滚动页最多占半窗，给原文留重叠。
	let start = 0,
		end = messages.length;
	let bytes = 0;
	const target = targetEntryId ? messages.findIndex((message) => entryIdOf(message) === targetEntryId) : -1;
	// 单条消息已经占去半个窗口时，允许同行的短消息用完剩余空间。
	const edge = messages[direction === "older" ? start : end - 1];
	const byteLimit = reserveOverlap && edge && messagePayloadBytes(edge) <= HISTORY_WINDOW_BYTE_BUDGET / 2 ? HISTORY_WINDOW_BYTE_BUDGET / 2 : HISTORY_WINDOW_BYTE_BUDGET;
	const turns: number[] = [];
	// 和 sessionTurnWindow 的 speaker-hold 语义一致：系统等杂项不拆分连续 user，assistant 才结束当前轮。
	let userTurnOpen = false;
	for (let i = 0; i < messages.length; i++) {
		const role = messages[i].role;
		if (role === "assistant") userTurnOpen = false;
		if (role !== "user" || userTurnOpen) continue;
		userTurnOpen = true;
		turns.push(i);
	}
	const budget = Math.ceil(turnLimit / divisor);
	if (turns.length > budget) {
		const targetTurn = target < 0 ? -1 : turns.findLastIndex((i) => i <= target);
		const first = direction === "older" ? 0 : Math.min(turns.length - budget, target < 0 ? turns.length : Math.max(0, targetTurn));
		start = first === 0 ? 0 : turns[first];
		end = turns[first + budget] ?? messages.length;
	}
	for (let i = start; i < end; i++) bytes += messagePayloadBytes(messages[i]);
	while (end - start > 1 && (end - start > HISTORY_WINDOW_MESSAGE_LIMIT / divisor || bytes > byteLimit)) {
		if (direction === "older" || start === target) bytes -= messagePayloadBytes(messages[--end]);
		else bytes -= messagePayloadBytes(messages[start++]);
	}
	// 定位窗口从完整提问开始，避免前一轮的半段回答在上翻合并时更换行编号。
	if (direction === "newer" && target >= start && (start > 0 || page.nextBefore != null)) {
		for (let i = start; i <= target; i++) {
			if (messages[i].role !== "user") continue;
			start = i;
			break;
		}
	}
	if (start === 0 && end === messages.length) return { messages, page };
	const retained = messages.slice(start, end);
	const first = entryIdOf(retained[0]?.meta?.type === "compaction" ? retained[1] : retained[0]);
	const last = entryIdOf(retained.at(-1)?.meta?.type === "compaction" ? retained.at(-2) : retained.at(-1));
	if (!first || !last) throw new Error("SESSION_HISTORY_WINDOW_IDENTITY_MISSING");
	return { messages: retained, page: { ...page, ...(start > 0 ? { nextBefore: Math.max(1, page.nextBefore ?? 1), nextBeforeEntryId: first } : {}), ...(end < messages.length ? { nextAfterEntryId: last } : {}) } };
}
