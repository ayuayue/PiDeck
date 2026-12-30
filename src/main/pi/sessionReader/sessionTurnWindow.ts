type RoleEntry = { role?: string };

/** 静态可索引跳表。第 k 层每 2^k 轮连接一次，跨度由层级确定。第 0 个节点是哨兵。 */
class TurnSkipList {
	private readonly starts = [-1];
	private readonly next: number[][] = [[]];
	readonly length: number;

	constructor(entries: ReadonlyArray<RoleEntry>) {
		this.length = entries.length;
		let user = false;
		for (let i = 0; i < entries.length; i++) {
			const role = entries[i].role;
			if (role === "assistant") user = false;
			if (role !== "user" || user) continue;
			user = true;
			const rank = this.starts.length;
			this.starts.push(i);
			this.next.push([]);
			for (let level = 0, span = 1; rank % span === 0; level++, span *= 2) this.next[rank - span][level] = rank;
		}
	}

	rankBefore(position: number): number {
		let rank = 0;
		for (let level = this.next[0].length - 1; level >= 0; level--) {
			const candidate = this.next[rank][level];
			if (candidate !== undefined && this.starts[candidate] < position) rank = candidate;
		}
		return rank;
	}

	at(rank: number): number {
		return this.starts[rank] ?? this.length;
	}
}

// 每个活动分支快照独立持有索引，追加或裁短后重新建立。
const indices = new WeakMap<ReadonlyArray<RoleEntry>, TurnSkipList>();
export function turnIndex(entries: ReadonlyArray<RoleEntry>): TurnSkipList {
	let index = indices.get(entries);
	if (index?.length !== entries.length) {
		index = new TurnSkipList(entries);
		indices.set(entries, index);
	}
	return index;
}

export function findTurnPageStart(entries: ReadonlyArray<RoleEntry>, before: number, turnCount: number): number {
	if (before <= 0 || turnCount < 1) return 0;
	const turns = turnIndex(entries);
	const rank = turns.rankBefore(before) - turnCount + 1;
	return rank <= 1 ? 0 : turns.at(rank);
}

/** Exclusive end of a forward slice beginning in an existing turn. */
export function findTurnPageEnd(entries: ReadonlyArray<RoleEntry>, start: number, count: number): number {
	if (start >= entries.length || count < 1) return start;
	const turns = turnIndex(entries);
	return turns.at(turns.rankBefore(start + 1) + count);
}

/**
 * 空页不变量：只要有更早历史（before > 0），窗口起点就必须严格小于 before。
 *
 * 违反它的后果不是「少显示一条」而是死循环：slice(start, before) 得空数组，而 nextBefore
 * 仍等于 before —— 渲染层收到空页照样 prepend、把游标设成同一个值，界面逐字不变、无限重试、
 * 完全静默（#474 记录的第二条「点了没反应」路径，修法在 main 侧）。
 */
export function clampTurnWindowStart(start: number, before: number): number {
	if (before <= 0) return 0;
	return Math.min(start, before - 1);
}

/**
 * 解析翻页游标，返回 null 表示「明确没有更早历史」，调用方必须回空页 + nextBefore: null。
 *
 * beforeEntryId 是渲染层唯一的对齐锚点（运行时窗口与 JSONL 是两个下标空间）。它解析失败
 * 且没有数值游标时，旧写法让游标落回 total（文件尾部），表现是「点加载更多反而跳回最新」，
 * 比原地踏步更糟（#474 记录）。这里改成显式失败，让界面停下来而不是反向跳。
 */
export function resolveTurnPageBefore(before: number | undefined, beforeEntryId: string | undefined, entries: ReadonlyArray<{ id: string }>, total: number, entryPositions?: Pick<ReadonlyMap<string, number>, "get">): number | null {
	let resolved = before;
	if (beforeEntryId) {
		const position = entryPositions ? (entryPositions.get(beforeEntryId) ?? -1) : entries.findIndex((entry) => entry.id === beforeEntryId);
		if (position >= 0) resolved = position;
		else if (!Number.isSafeInteger(resolved)) return null;
	}
	if (!Number.isSafeInteger(resolved)) return total;
	return Math.min(Math.max(0, resolved as number), total);
}
/** 先按轮数定位，再按条目预算跳到能完整放下的最早一轮。 */
export function boundTurnWindowStart(entries: ReadonlyArray<RoleEntry>, before: number, turnCount: number, maxEntries: number): number {
	const start = findTurnPageStart(entries, before, turnCount);
	if (!Number.isFinite(maxEntries) || maxEntries <= 0 || before - start <= maxEntries) return start;
	const turns = turnIndex(entries);
	const last = turns.rankBefore(before);
	if (!last) return start;
	return turns.at(Math.min(last, turns.rankBefore(before - maxEntries) + 1));
}
