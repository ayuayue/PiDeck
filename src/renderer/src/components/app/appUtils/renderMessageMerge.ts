import type { ChatMessage } from "../../../../../shared/types";
import type { AgentRunItem, RenderMessage } from "./renderTypes.js";

type RunItem = AgentRunItem["items"][number];

function entryId(message: ChatMessage): string | undefined {
	const value = message.meta?.entryId;
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function messageSequence(message: ChatMessage): number | undefined {
	const metadataSequence = message.meta?._piDeckMsgSeq ?? message.meta?.seq;
	const dshSequence = /^dsh:(\d+)$/.exec(message.id)?.[1];
	const value = metadataSequence ?? dshSequence;
	const sequence = typeof value === "number" || typeof value === "string" ? Number(value) : Number.NaN;
	return Number.isSafeInteger(sequence) && sequence >= 0 ? sequence : undefined;
}

function stableSequenceSort<T>(items: readonly T[], sequenceOf: (item: T) => number | undefined): T[] {
	const decorated = items.map((item, index) => ({ item, index, sequence: sequenceOf(item) }));
	if (decorated.some(({ sequence }) => sequence === undefined)) return [...items];
	return decorated.sort((a, b) => a.sequence! - b.sequence! || a.index - b.index).map(({ item }) => item);
}

function messageIdentity(message: ChatMessage): string {
	const id = entryId(message);
	return id ? "entry:" + id : "id:" + message.id;
}

function itemMessages(item: RunItem): readonly ChatMessage[] {
	switch (item.kind) {
		case "message":
		case "retry-group":
		case "error-group":
			return [item.message];
		default:
			return item.messages;
	}
}

function itemIdentity(item: RunItem): string[] {
	const keys = itemMessages(item).map(messageIdentity);
	if (keys.length > 0) return keys;
	const fallback = item.kind === "message" ? item.message.id : item.id;
	return ["item:" + item.kind + ":" + fallback];
}

function mergeGroupedItem(previous: RunItem, live: RunItem): RunItem {
	if (previous.kind === "message" && live.kind === "message") return live;
	if (previous.kind === live.kind && "messages" in previous && "messages" in live) {
		const messages = [...previous.messages];
		const indexes = new Map(messages.map((message, index) => [messageIdentity(message), index]));
		for (const message of live.messages) {
			const key = messageIdentity(message);
			const index = indexes.get(key);
			if (index === undefined) {
				indexes.set(key, messages.length);
				messages.push(message);
			} else messages[index] = message;
		}
		return { ...live, messages: stableSequenceSort(messages, messageSequence) } as RunItem;
	}
	return live;
}

function mergeHiddenFileMessages(history: AgentRunItem, live: AgentRunItem): ChatMessage[] | undefined {
	const messages = [...(history.hiddenFileMessages ?? [])];
	const indexes = new Map(messages.map((message, index) => [messageIdentity(message), index]));
	for (const message of live.hiddenFileMessages ?? []) {
		const key = messageIdentity(message);
		const index = indexes.get(key);
		if (index === undefined) {
			indexes.set(key, messages.length);
			messages.push(message);
		} else messages[index] = message;
	}
	return messages.length > 0 ? messages : undefined;
}

function mergeRunItems(history: AgentRunItem, live: AgentRunItem): AgentRunItem {
	const items: Array<RunItem | undefined> = [...history.items];
	const indexes = new Map<string, number>();
	const remap = (item: RunItem, index: number) => itemIdentity(item).forEach((key) => indexes.set(key, index));
	items.forEach((item, index) => {
		if (item) remap(item, index);
	});
	for (const liveItem of live.items) {
		const matches = [
			...new Set(
				itemIdentity(liveItem)
					.map((key) => indexes.get(key))
					.filter((index): index is number => index !== undefined && items[index] !== undefined),
			),
		];
		if (matches.length === 0) {
			const index = items.length;
			items.push(liveItem);
			remap(liveItem, index);
			continue;
		}
		const index = Math.min(...matches);
		let current = items[index]!;
		for (const match of matches) {
			if (match === index) continue;
			const absorbed = items[match];
			if (!absorbed) continue;
			current = mergeGroupedItem(current, absorbed);
			remap(absorbed, index);
			items[match] = undefined;
		}
		items[index] = mergeGroupedItem(current, liveItem);
		remap(items[index]!, index);
	}
	const hiddenFileMessages = mergeHiddenFileMessages(history, live);
	const mergedItems = items.filter((item): item is RunItem => item !== undefined);
	const sortedItems = stableSequenceSort(mergedItems, (item) => {
		const sequences = itemMessages(item).map(messageSequence);
		if (sequences.length === 0 || sequences.some((sequence) => sequence === undefined)) return undefined;
		return Math.min(...(sequences as number[]));
	});
	return hiddenFileMessages ? { ...live, id: history.id, items: sortedItems, hiddenFileMessages } : { ...live, id: history.id, items: sortedItems };
}

function renderMessageIdentity(item: RenderMessage): string[] {
	if (item.kind === "gap") return ["gap:" + item.id];
	if (item.kind === "agent-run") {
		const ids = [...new Set(item.items.flatMap((runItem) => itemMessages(runItem).map(messageIdentity)))];
		return ids.length > 0 ? ids : ["run:" + item.id];
	}
	if (item.kind === "message") return [messageIdentity(item.message)];
	return ["item:" + item.kind + ":" + item.id];
}

function messageTime(message: ChatMessage | undefined): number | undefined {
	const value = message?.timestamp;
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * 时间线条目的起始时间：agent-run 用本轮开始时刻，其余取首条消息的时间戳。
 * 取不到就返回 undefined——调用方据此决定「不排序」，而不是拿 0 参与比较。
 */
function renderMessageTime(item: RenderMessage): number | undefined {
	// 占位行没有时间，也不能参与「哪段更早」的判断。
	if (item.kind === "gap") return undefined;
	if (item.kind === "agent-run") {
		if (Number.isFinite(item.startedAt) && item.startedAt > 0) return item.startedAt;
		const first = item.items[0];
		return first ? messageTime(itemMessages(first)[0]) : undefined;
	}
	if (item.kind === "message") return messageTime(item.message);
	// retry / error 组只有一条消息，其余组是 messages 数组。
	if (item.kind === "retry-group" || item.kind === "error-group") return messageTime(item.message);
	return messageTime(item.messages[0]);
}

function mergeOrdered(history: readonly RenderMessage[], window: readonly RenderMessage[], insertGap: boolean): RenderMessage[] {
	const merged: Array<RenderMessage | undefined> = [];
	const indexes = new Map<string, number>();
	const remap = (item: RenderMessage, index: number) => renderMessageIdentity(item).forEach((key) => indexes.set(key, index));
	for (const item of history) {
		const index = merged.length;
		merged.push(item);
		remap(item, index);
	}
	if (insertGap) {
		const index = merged.length;
		merged.push({ kind: "gap", id: "gap:history-window" });
		remap(merged[index]!, index);
	}
	for (const item of window) {
		const matches = [
			...new Set(
				renderMessageIdentity(item)
					.map((key) => indexes.get(key))
					.filter((index): index is number => index !== undefined && merged[index] !== undefined),
			),
		];
		if (matches.length === 0) {
			const index = merged.length;
			merged.push(item);
			remap(item, index);
			continue;
		}
		const index = Math.min(...matches);
		let combined = merged[index]!;
		for (const match of matches) {
			if (match === index) continue;
			const absorbed = merged[match];
			if (absorbed?.kind === "agent-run" && combined.kind === "agent-run") {
				combined = mergeRunItems(combined, absorbed);
			}
			merged[match] = undefined;
		}
		combined = combined.kind === "agent-run" && item.kind === "agent-run" ? mergeRunItems(combined, item) : item;
		merged[index] = combined;
		remap(combined, index);
	}
	return merged.filter((item): item is RenderMessage => item !== undefined);
}

/** 一段条目的中位时间：用来判断两段谁整体更早，而不看单条。 */
function medianTimeOf(items: readonly RenderMessage[]): number | undefined {
	const times = items.map(renderMessageTime).filter((time): time is number => time !== undefined);
	if (times.length === 0) return undefined;
	const sorted = [...times].sort((left, right) => left - right);
	return sorted[Math.floor(sorted.length / 2)];
}

/**
 * 合并历史分页与当前窗口。
 *
 * 只决定「整段在前还是在后」，段内顺序原样保留。
 *
 * 为什么不逐条按时间重排：真实会话里 message.timestamp 不随发送顺序递增。实测同一个会话里
 * 第 117 条 /goal 是 23:56，第 118 条 /goal resume 是 23:55，第 119 条又是 23:56——命令注入
 * 的时刻与用户输入的时刻不同源。逐条按时间排会把 23:55 那条提到 23:56 前面，反而制造乱序。
 *
 * 段内不动、只比整段中位时间，这个判断不受个别倒挂影响：两段若真是一段更早、一段更新，
 * 中位时间能分开；分不开（都取不到时间）就保持调用方给的顺序，不猜。
 */
export function mergeRenderMessages(history: readonly RenderMessage[], window: readonly RenderMessage[]): RenderMessage[] {
	const historyMedian = medianTimeOf(history);
	const windowMedian = medianTimeOf(window);
	// history 整体比 window 更晚 = 调用方把新旧顺序给反了（加载更早的历史时会发生），换回来。
	// 千分之一秒级的中位差没有顺序意义：同一批消息的写盘时间与渲染时间不同源，
	// 实测「补进 512 条历史」后 history 中位只比 window 晚 279ms，若据此翻转，
	// 512 条历史会被整段排到 18 条窗口之后（e2e 里表现为「顶部是最新一轮」）。
	// 取 1 秒容差：真实倒挂（/goal 23:56 与 23:55）差在分钟级，不受影响。
	const REVERSED_TOLERANCE_MS = 1000;
	const reversed = historyMedian !== undefined && windowMedian !== undefined && historyMedian > windowMedian + REVERSED_TOLERANCE_MS;
	const [earlier, later] = reversed ? [window, history] : [history, window];
	const out = mergeOrdered(earlier, later, hasSegmentGap(earlier, later));
	return out;
}

/**
 * 两段之间是否有没加载的消息。
 *
 * 判据：两段的身份集合没有交集。有交集说明两段接得上（同一批消息的两份快照）；
 * 没交集说明它们是会话里分开的两截——中间那段没加载，界面要插占位，
 * 否则看起来就是「上下文不连续」（用户 2026-12-06 反馈：跳转到很早的轮之后，前后文接不上）。
 */
export function hasSegmentGap(earlier: readonly RenderMessage[], later: readonly RenderMessage[]): boolean {
	if (earlier.length === 0 || later.length === 0) return false;
	// 先用**区间**判：两段各自覆盖的消息序号范围若不相接（later.min > earlier.max + 1），
	// 中间一定有没加载的轮次。这比「身份集合有没有交集」精确——
	// 实测 487 轮真实会话（bug组0）：向上滚到 12/11 09:54 后直接跳到 13:43，
	// 中间近 4 小时缺失，但两段仍有交集（窗口里含着补页页尾），旧判据因此返回 false，
	// 界面上既不插占位也不提示，用户看到的就是「轮次不连续」。
	const earlierRange = sequenceRangeOf(earlier);
	const laterRange = sequenceRangeOf(later);
	if (earlierRange && laterRange) return laterRange.min > earlierRange.max + 1;
	// 序号不可用时退回身份交集判据。
	const earlierKeys = new Set(earlier.flatMap(renderMessageIdentity));
	return !later.some((item) => renderMessageIdentity(item).some((key) => earlierKeys.has(key)));
}

/** 一段条目覆盖的消息序号范围（取每轮最后一条消息的序号；取不到就返回 undefined）。 */
function sequenceRangeOf(items: readonly RenderMessage[]): { min: number; max: number } | undefined {
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	for (const item of items) {
		if (item.kind === "gap") continue;
		// agent-run 里是 run 内的子条目，其余 kind 本身就是一条子条目。
		const parts = item.kind === "agent-run" ? item.items : [item];
		for (const message of parts.flatMap((part) => itemMessages(part))) {
			const seq = messageSequence(message);
			if (seq === undefined) continue;
			if (seq < min) min = seq;
			if (seq > max) max = seq;
		}
	}
	return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : undefined;
}
