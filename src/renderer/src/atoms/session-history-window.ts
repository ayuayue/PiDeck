import { entryIdOf, forEachTurnStart } from "../../../shared/historyIdentity";
export { entryIdOf } from "../../../shared/historyIdentity";
import type { ChatMessage, SessionMessagePage } from "../../../shared/types";

/**
 * 历史载荷预算，独立于 main 维护的 1,200 条实时窗口。
 * 字节数按 UTF-16 JSON 保守估算，并非 JS 堆实测值；单条超大消息仍保留供阅读。
 */
export const HISTORY_WINDOW_MESSAGE_LIMIT = 512;
export const HISTORY_WINDOW_BYTE_BUDGET = 8 * 1024 * 1024;
type Cursor = Pick<SessionMessagePage, "total" | "nextBefore" | "nextBeforeEntryId" | "nextAfterEntryId" | "indexVersion">;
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
	forEachTurnStart(messages, (i) => turns.push(i));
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
type HistoryOverlap = { visibleMessageIds: readonly string[]; split: number; runtime?: boolean };
/** Keep a contiguous source interval and at least one new entry. A painted
 * collapsed row does not require its entire source group to remain resident. */
function retainVisibleEntries(messages: ChatMessage[], start: number, end: number, direction: "older" | "newer", overlap: HistoryOverlap): [number, number] {
	const { visibleMessageIds, split } = overlap;
	if (!visibleMessageIds.length || split <= 0 || split >= messages.length) return [start, end];
	const ids = new Set(visibleMessageIds.map((id) => (id.startsWith("msg-thinking-") ? id.slice("msg-thinking-".length) : id)));
	const oldStart = direction === "older" ? split : 0;
	const oldEnd = direction === "older" ? messages.length : split;
	const bytes = [0];
	for (const message of messages) bytes.push(bytes[bytes.length - 1] + messagePayloadBytes(message));
	const fits = (lo: number, hi: number) => bytes[hi] - bytes[lo] <= HISTORY_WINDOW_BYTE_BUDGET * 2 && hi - lo <= HISTORY_WINDOW_MESSAGE_LIMIT * 16;
	const groups = new Map<string, number>();
	const visibleById = new Map<string, number>();
	let firstPainted = oldEnd;
	let lastPainted = -1;
	for (let i = oldStart; i < oldEnd; i++) {
		const { id, meta } = messages[i];
		const { historyGroupId, historyReplyId } = meta ?? {};
		const group = typeof historyReplyId === "string" && ids.has("history-reply:" + historyReplyId) ? "history-reply:" + historyReplyId : typeof historyGroupId === "string" && ids.has(historyGroupId) ? historyGroupId : undefined;
		if (ids.has(id)) visibleById.set(id, i);
		else if (!group) continue;
		firstPainted = Math.min(firstPainted, i);
		lastPainted = i;
		if (group && (direction === "newer" || !groups.has(group))) groups.set(group, i);
	}
	if (lastPainted < 0) return [start, end];
	let lo = Math.min(firstPainted, split - 1);
	let hi = Math.max(lastPainted + 1, split + 1);
	if (!fits(lo, hi)) {
		const concrete = [...visibleById.values(), ...groups.values()];
		lo = Math.min(split - 1, ...concrete);
		hi = Math.max(split + 1, ...concrete.map((index) => index + 1));
		if (!fits(lo, hi)) {
			// Preserve the first available painted anchor and the immediate continuation.
			// A single source message can itself exceed the soft residency limit.
			const pin = [...ids].map((id) => visibleById.get(id) ?? groups.get(id)).find((index) => index !== undefined);
			lo = Math.min(split - 1, pin ?? split);
			hi = Math.max(split + 1, (pin ?? split) + 1);
		}
	}
	start = Math.min(start, lo);
	end = Math.max(end, hi);
	while (!fits(start, end)) {
		if (direction === "older" && start < lo) start++;
		else if (end > hi) end--;
		else if (start < lo) start++;
		else break;
	}
	return [start, end];
}

/** 文件分页不能伪造条目 ID。连续摘要卡没有文件身份，使用靠窗口内部的第一条正文。 */
export function boundHistoryWindow(input: ChatMessage[], page: Cursor, direction: "older" | "newer", targetEntryId?: string, reserveOverlap = false, turnLimit = 18, overlap?: HistoryOverlap): { messages: ChatMessage[]; page: Cursor } {
	const range = historyRange(input, direction, targetEntryId, reserveOverlap, turnLimit, page.nextBefore);
	const { messages } = range;
	let [start, end] = overlap ? retainVisibleEntries(messages, range.start, range.end, direction, overlap) : [range.start, range.end];
	if (start === 0 && end === messages.length) return { messages, page };
	// 滑出实时窗口的行可能尚无文件身份。只向外扩到真实锚点，不能丢掉这些行或伪造游标。
	// 沿用滚动重叠区的硬预算；没有裁剪的一侧保留来源游标。
	const transient = (row: ChatMessage) => row.role !== "tool" && row.meta?.type !== "compaction" && !entryIdOf(row);
	if (overlap?.runtime) {
		const lo = start,
			hi = end;
		if (start > 0) {
			const firstLive = messages.findIndex((row, i) => i <= start && transient(row));
			if (firstLive >= 0) {
				start = firstLive;
				while (start > 0 && !entryIdOf(messages[start])) start--;
			}
		}
		if (end < messages.length) {
			const lastLive = messages.findLastIndex((row, i) => i >= end - 1 && transient(row));
			if (lastLive >= 0) {
				end = lastLive + 1;
				while (end < messages.length && !entryIdOf(messages[end - 1])) end++;
			}
		}
		if (start !== lo || end !== hi) {
			const bytes = messages.slice(start, end).reduce((sum, row) => sum + messagePayloadBytes(row), 0);
			if (end - start > HISTORY_WINDOW_MESSAGE_LIMIT * 16 || bytes > HISTORY_WINDOW_BYTE_BUDGET * 2) throw new Error("SESSION_HISTORY_WINDOW_IDENTITY_MISSING");
		}
	}
	const retained = messages.slice(start, end);
	// 工具结果可能并入上一条回复而没有独立 entryId；保留展示行，以相邻文件条目
	// 续读。重叠部分由调用方按消息身份去重。普通正文缺身份仍拒绝，不能静默跳页。
	const boundary = (m: ChatMessage) => m.meta?.type !== "compaction" && (m.role !== "tool" || !!entryIdOf(m));
	const head = retained.find(boundary);
	const first = entryIdOf(head);
	const last = entryIdOf(retained.findLast(boundary));
	if ((!first && (start > 0 || !overlap?.runtime)) || (!last && (end < messages.length || !overlap?.runtime))) throw new Error("SESSION_HISTORY_WINDOW_IDENTITY_MISSING");
	const next = { ...page, ...(end < messages.length ? { nextAfterEntryId: last } : {}) };
	if (start > 0) {
		if (page.indexVersion?.startsWith("remote:")) {
			const offset = head?.meta?.remoteHistoryOffset;
			const parent = head?.meta?.remoteHistoryParent;
			if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 1 || (parent !== null && typeof parent !== "string")) throw new Error("REMOTE_TIMELINE_BOUNDARY_NOT_FOUND");
			next.nextBefore = parent && offset > 1 ? offset : null;
			next.nextBeforeEntryId = parent ?? undefined;
		} else {
			next.nextBefore = Math.max(1, page.nextBefore ?? 1);
			next.nextBeforeEntryId = first;
		}
	}
	return { messages: retained, page: next };
}
