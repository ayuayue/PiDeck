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
/** 载荷预算与续页身份是两个约束：先算半开区间，再由对应的数据源选择可恢复的边界。 */
export function historyRange(messages: ChatMessage[], direction: "older" | "newer", targetEntryId?: string, reserveOverlap = false, turnLimit = 18, nextBefore?: number | null) {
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
	// 同一工具组的连续结果共享一行。按原始条数截断会把短短几行拆成多页，
	// 上翻补页时甚至挤掉正在阅读的正文。字节仍逐条计入，原始条数也有硬上限。
	const startsRow = (i: number) => {
		if (messages[i].role !== "tool" || messages[i - 1].role !== "tool") return true;
		const group = messages[i].meta?.historyGroupId;
		return typeof group !== "string" || !group || group !== messages[i - 1]?.meta?.historyGroupId;
	};
	let rows = 1;
	for (let i = start; i < end; i++) {
		bytes += messagePayloadBytes(messages[i]);
		if (i > start && startsRow(i)) rows++;
	}
	const limit = HISTORY_WINDOW_MESSAGE_LIMIT / divisor;
	while (end - start > 1 && (rows > limit || end - start > 2 * limit || bytes > byteLimit)) {
		const trimEnd = direction === "older" || start === target;
		if (startsRow(trimEnd ? end - 1 : start + 1)) rows--;
		if (trimEnd) bytes -= messagePayloadBytes(messages[--end]);
		else bytes -= messagePayloadBytes(messages[start++]);
	}
	// 定位窗口从完整提问开始，避免前一轮的半段回答在上翻合并时更换行编号。
	if (direction === "newer" && target >= start && (start > 0 || nextBefore != null)) {
		for (let i = start; i <= target; i++) {
			if (messages[i].role !== "user") continue;
			start = i;
			break;
		}
	}
	return { messages, start, end };
}
type HistoryOverlap = { visibleMessageIds: readonly string[]; split: number };
/** Pin one painted source entry, not every member of a collapsed tool group. */
function retainVisibleEntries(messages: ChatMessage[], start: number, end: number, direction: "older" | "newer", overlap: HistoryOverlap): [number, number] {
	const { visibleMessageIds, split } = overlap;
	if (!visibleMessageIds.length || split <= 0 || split >= messages.length) return [start, end];
	const ids = new Set(visibleMessageIds);
	// Thinking rows project their source assistant ID into the DOM with this prefix.
	for (const id of visibleMessageIds) if (id.startsWith("msg-thinking-")) ids.add(id.slice("msg-thinking-".length));
	const incomingStart = direction === "older" ? split : 0;
	const incomingEnd = direction === "older" ? messages.length : split;
	let anchorIndex = -1;
	for (const id of ids) {
		anchorIndex = messages.findIndex((message, index) => index >= incomingStart && index < incomingEnd && message.id === id);
		if (anchorIndex >= 0) break;
	}
	// A collapsed tool row represents a group, but the group is not an instruction to
	// keep every underlying payload resident. One source entry is the stable seam pin.
	if (anchorIndex < 0) {
		const isVisibleGroup = (message: ChatMessage) => typeof message.meta?.historyGroupId === "string" && ids.has(message.meta.historyGroupId);
		anchorIndex = direction === "older" ? messages.findIndex((message, index) => index >= incomingStart && index < incomingEnd && isVisibleGroup(message)) : messages.findLastIndex((message, index) => index >= incomingStart && index < incomingEnd && isVisibleGroup(message));
	}
	if (anchorIndex < 0) return [start, end];
	if (direction === "older") {
		if (anchorIndex < end) return [start, end];
		end = anchorIndex + 1;
	} else {
		if (anchorIndex >= start) return [start, end];
		start = anchorIndex;
	}
	const protectedStart = Math.min(anchorIndex, split - 1);
	const protectedEnd = Math.max(anchorIndex, split) + 1;
	if (start > protectedStart || end < protectedEnd) return [start, end];
	let bytes = 0;
	for (let i = start; i < end; i++) bytes += messagePayloadBytes(messages[i]);
	const overBudget = () => bytes > HISTORY_WINDOW_BYTE_BUDGET * 2 || end - start > HISTORY_WINDOW_MESSAGE_LIMIT * 16;
	while (overBudget()) {
		// Trim only outside the painted anchor and page seam. Both remain mounted even
		// when a single pathological row makes the soft residency budget impossible.
		const trimStart = anchorIndex - start > end - 1 - anchorIndex;
		if (trimStart && start < protectedStart) bytes -= messagePayloadBytes(messages[start++]);
		else if (end > protectedEnd) bytes -= messagePayloadBytes(messages[--end]);
		else if (start < protectedStart) bytes -= messagePayloadBytes(messages[start++]);
		else break;
	}
	return [start, end];
}

/** 文件分页不能伪造条目 ID。连续摘要卡没有文件身份，使用靠窗口内部的第一条正文。 */
export function boundHistoryWindow(input: ChatMessage[], page: Cursor, direction: "older" | "newer", targetEntryId?: string, reserveOverlap = false, turnLimit = 18, overlap?: HistoryOverlap): { messages: ChatMessage[]; page: Cursor } {
	const range = historyRange(input, direction, targetEntryId, reserveOverlap, turnLimit, page.nextBefore);
	const { messages } = range;
	const [start, end] = overlap ? retainVisibleEntries(messages, range.start, range.end, direction, overlap) : [range.start, range.end];
	if (start === 0 && end === messages.length) return { messages, page };
	const retained = messages.slice(start, end);
	// 工具结果可能并入上一条回复而没有独立 entryId；保留展示行，以相邻文件条目
	// 续读。重叠部分由调用方按消息身份去重。普通正文缺身份仍拒绝，不能静默跳页。
	const boundary = (m: ChatMessage) => m.meta?.type !== "compaction" && (m.role !== "tool" || !!entryIdOf(m));
	const first = entryIdOf(retained.find(boundary));
	const last = entryIdOf(retained.findLast(boundary));
	if (!first || !last) throw new Error("SESSION_HISTORY_WINDOW_IDENTITY_MISSING");
	return { messages: retained, page: { ...page, ...(start > 0 ? { nextBefore: Math.max(1, page.nextBefore ?? 1), nextBeforeEntryId: first } : {}), ...(end < messages.length ? { nextAfterEntryId: last } : {}) } };
}
