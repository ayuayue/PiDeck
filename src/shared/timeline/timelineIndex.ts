import { SkipListIndex } from "../indexing/skipList";

/**
 * 时间线索引：会话渲染的**唯一数据源**。
 *
 * 为什么重写而不是继续打补丁：
 * 以前「哪一轮在视口里」由四套东西各自判断——turnRenderWindow 的 starts 数组、
 * buildJumpRunIndex 的两张 Map、controller 的 browsePin、TanStack 自己的尺寸补偿。
 * 四套各算一遍，插页时谁补谁、补多少就永远对不齐（用户看到的就是「滚上去又跳回来」）。
 * 这里把它们收敛成一份快照：轮次区间 + 消息名次（跳表），窗口只从快照里按名次取。
 *
 * 结构：
 * - runs：每轮在 items 里的闭开区间（start/end），以及提问消息 id；
 * - runStarts：与旧 starts 数组同义（兼容既有调用点，便于逐项对照）；
 * - messageRank：跳表，member = 消息/条目 id，score = 在 items 里的下标。
 *   取值是 O(1) 的，但「某个 id 的名次」和「名次区间」是 O(log n)，
 *   上层按名次取窗口时不再需要自己数。
 */

export type TimelineItem = { kind: string; id?: string; items?: readonly unknown[] };

export type TimelineRun = {
	/** 第几轮（0 起，与 agent-run 出现顺序一致）。 */
	runIndex: number;
	/** 该轮在 items 里的起始下标（含）。 */
	start: number;
	/** 该轮结束下标（不含）。 */
	end: number;
	/** 该轮的用户提问 id（没有则为 undefined）。 */
	userMessageId?: string;
};

export type TimelineIndexOptions = {
	/**
	 * 是否把嵌套条目（agent-run 内的消息、meta.entryId）也收进名次索引。
	 * 跳转目标常常只给 entryId 或内部消息 id，收了才能 O(log n) 定位到它所在的顶层条目。
	 */
	deepIds?: boolean;
};

export type TimelineIndex = {
	runs: readonly TimelineRun[];
	/** runs 的 start 数组 + 末尾 items.length，与旧 buildAgentRunStarts 完全同义。 */
	runStarts: readonly number[];
	messageRank: SkipListIndex;
	itemCount: number;
	/** 前缀命名空间：m: = 消息/条目 id，e: = 文件 entryId。两者不能混成一个键。 */
	deepIds: boolean;
};

const MESSAGE_PREFIX = "m:";
const ENTRY_PREFIX = "e:";

const readEntryId = (meta: unknown): string | undefined => {
	if (meta === null || typeof meta !== "object" || !("entryId" in meta)) return undefined;
	const entryId = (meta as { entryId?: unknown }).entryId;
	return typeof entryId === "string" && entryId.length > 0 ? entryId : undefined;
};

/** 深度收集：首次出现优先（与旧 Map 语义一致，后出现的同 id 不覆盖先前名次）。 */
const collectDeep = (value: unknown, position: number, rank: SkipListIndex): void => {
	if (value === null || typeof value !== "object") return;
	const record = value as { id?: unknown; meta?: unknown; message?: unknown; items?: unknown; messages?: unknown };
	if (typeof record.id === "string" && record.id && !rank.has(MESSAGE_PREFIX + record.id)) {
		rank.add(MESSAGE_PREFIX + record.id, position);
	}
	const entryId = readEntryId(record.meta);
	if (entryId && !rank.has(ENTRY_PREFIX + entryId)) rank.add(ENTRY_PREFIX + entryId, position);
	if (record.message !== undefined) collectDeep(record.message, position, rank);
	const nested = Array.isArray(record.items) ? record.items : record.messages;
	if (Array.isArray(nested)) for (const child of nested) collectDeep(child, position, rank);
};

const isRun = (item: TimelineItem | undefined): boolean => item?.kind === "agent-run";

/**
 * 构建索引。一次遍历：O(n) 建 runs，同时 O(n log n) 建名次跳表。
 * 判据：tests/timelineIndex.test.mjs 与 turnRenderWindow 的旧函数逐步对照，结果全等。
 */
export function buildTimelineIndex(items: readonly TimelineItem[], options: TimelineIndexOptions = {}): TimelineIndex {
	const runs: TimelineRun[] = [];
	const messageRank = new SkipListIndex();
	let current: TimelineRun | null = null;
	for (let index = 0; index < items.length; index += 1) {
		const item = items[index];
		if (item?.kind === "agent-run") {
			if (current) {
				current.end = index;
				runs.push(current);
			}
			current = { runIndex: runs.length, start: index, end: items.length };
		}
		// 首次出现优先：同一 id 在列表里出现两次时，名次必须停在第一次，
		// 否则「按 id 定位」会指到后一条（旧实现用 Map + has 保证这一点）。
		if (item?.id && !messageRank.has(MESSAGE_PREFIX + item.id)) messageRank.add(MESSAGE_PREFIX + item.id, index);
		if (options.deepIds) collectDeep(item, index, messageRank);
		// 轮首提问常常是同轮 agent-run 之前的那条顶层 message：记下来供刻度/跳转按轮定位。
		if (current && item?.kind === "message" && item.id && current.userMessageId === undefined) {
			current.userMessageId = item.id;
		}
	}
	if (current) {
		current.end = items.length;
		runs.push(current);
	}
	const runStarts: number[] = runs.map((run) => run.start);
	runStarts.push(items.length);
	return { runs, runStarts, messageRank, itemCount: items.length, deepIds: options.deepIds === true };
}

/** 按 id 取它所在顶层条目的下标（先收 entryId，再退消息 id —— 与跳转契约一致）。 */
export function positionOfId(index: TimelineIndex, id: string | null | undefined): number {
	if (!id) return -1;
	// 注意：这里要的是**下标**（score），不是名次（rank）。
	// 跳表的名次是按 score+member 排出来的位置，和 score 只在恰好有序时才相等。
	const entry = index.messageRank.scoreOf(ENTRY_PREFIX + id);
	if (entry !== undefined) return entry;
	return index.messageRank.scoreOf(MESSAGE_PREFIX + id) ?? -1;
}

/** 某个 id 所在的轮次下标；不在索引里返回 -1。 */
export function runOfItem(index: TimelineIndex, itemId: string | null | undefined): number {
	if (!itemId) return -1;
	const position = index.messageRank.scoreOf(MESSAGE_PREFIX + itemId);
	if (position === undefined) return -1;
	for (const run of index.runs) {
		if (position >= run.start && position < run.end) return run.runIndex;
	}
	return -1;
}

/** 从第 startRun 轮起取 turns 轮（与旧 sliceByRunStarts 同义）。 */
export function sliceRunWindow<T>(index: TimelineIndex, items: readonly T[], startRun: number, turns: number): T[] {
	const totalRuns = index.runStarts.length - 1;
	const from = Math.max(0, Math.min(Math.trunc(startRun), totalRuns));
	if (turns <= 0 || from >= totalRuns) return [];
	const start = index.runStarts[from];
	const end = index.runStarts[Math.min(from + Math.trunc(turns), totalRuns)];
	return items.slice(start, end) as T[];
}

/** 取最后 turns 轮（与旧 sliceLastAgentRuns 同义）。 */
export function sliceTailWindow<T>(index: TimelineIndex, items: readonly T[], turns: number): T[] {
	if (turns <= 0 || items.length === 0) return items as T[];
	const totalRuns = index.runs.length;
	if (totalRuns === 0) return items as T[];
	// 与旧实现严格同义：数不够 turns 轮时返回全量（不是从第一轮切），
	// 数得够才从「倒数第 turns 轮」的起点切。两个分支都要有直接对照的断言。
	if (totalRuns < Math.trunc(turns)) return items as T[];
	return items.slice(index.runs[totalRuns - Math.trunc(turns)].start) as T[];
}

/**
 * 以某轮为中心取窗口（与旧 sliceAgentRunsAround 同义）：前后各取 runs。
 * 关键点：轮首提问（紧邻 agent-run 的 message）不能被切掉，否则刻度会指到没有提问的轮。
 */
export function sliceAroundRun<T>(index: TimelineIndex, items: readonly T[], anchorRun: number, beforeRuns: number, afterRuns: number): T[] | null {
	if (anchorRun < 0 || anchorRun >= index.runs.length) return null;
	const fromRun = Math.max(0, anchorRun - Math.max(0, beforeRuns));
	const toRun = Math.min(index.runs.length - 1, anchorRun + Math.max(0, afterRuns));
	let start = index.runs[fromRun].start;
	while (start > 0 && items[start - 1] && !isRun(items[start - 1] as TimelineItem) && (items[start - 1] as TimelineItem).kind === "message") {
		start -= 1;
	}
	return items.slice(start, index.runs[toRun].end) as T[];
}
