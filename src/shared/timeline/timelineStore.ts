import { buildTimelineIndex, runOfItem, sliceAroundRun, sliceRunWindow, sliceTailWindow, type TimelineIndex, type TimelineItem, type TimelineRun } from "./timelineIndex";

/**
 * 时间线窗口仓库：滑动窗口的唯一 owner。
 *
 * 以前「要看哪几轮」分散在三处：controller 的 scrolledWindowTurns（状态）、
 * VirtualRunList 的 splitVirtualRunsByTail（再切一次）、jump 的 around 切片（第三种口径）。
 * 三处各有一份 start/turns 语义，插入历史时谁先谁后就对不齐 —— 这正是「补页后视角跳」的根。
 *
 * 这里把窗口定义成一个**纯值**（startRun + turns），所有取窗都只经过 slice(window)。
 * 单位是「轮」，不是像素也不是 item 下标：轮次身份跨补页稳定，像素不跨。
 */

export type TimelineWindow = {
	/** 窗口从第几轮开始（0 起）。 */
	startRun: number;
	/** 窗口覆盖多少轮。 */
	turns: number;
};

export type TimelineStoreSnapshot<T extends TimelineItem> = {
	items: readonly T[];
	index: TimelineIndex;
};

const clampInt = (value: number, min: number, max: number): number => {
	if (!Number.isFinite(value)) return min;
	return Math.max(min, Math.min(max, Math.trunc(value)));
};

export class TimelineStore<T extends TimelineItem> {
	private snapshot: TimelineStoreSnapshot<T>;
	private cachedWindowKey = "";
	private cachedWindow: TimelineWindow | null = null;
	private readonly options: { deepIds?: boolean };

	constructor(items: readonly T[], options: { deepIds?: boolean } = {}) {
		this.options = options;
		this.snapshot = { items, index: buildTimelineIndex(items, options) };
	}

	get items(): readonly T[] {
		return this.snapshot.items;
	}

	get index(): TimelineIndex {
		return this.snapshot.index;
	}

	get runCount(): number {
		return this.snapshot.index.runs.length;
	}

	get runs(): readonly TimelineRun[] {
		return this.snapshot.index.runs;
	}

	/** 数据变了就换快照；窗口是值，不随快照变（由调用方决定怎么夹）。 */
	replaceItems(items: readonly T[]): void {
		if (items === this.snapshot.items) return;
		this.snapshot = { items, index: buildTimelineIndex(items, this.options) };
		this.cachedWindowKey = "";
		this.cachedWindow = null;
	}

	/** 把任意窗口夹进合法范围：轮数不超过总轮数，起点不为负。 */
	clampWindow(window: TimelineWindow): TimelineWindow {
		const totalRuns = this.runCount;
		if (totalRuns === 0) return { startRun: 0, turns: 0 };
		const turns = clampInt(window.turns, 0, totalRuns);
		const startRun = clampInt(window.startRun, 0, Math.max(0, totalRuns - turns));
		return { startRun, turns };
	}

	/** 尾窗：最后 turns 轮（与旧 sliceLastAgentRuns 同义）。 */
	tailWindow(turns: number): TimelineWindow {
		const totalRuns = this.runCount;
		if (totalRuns === 0) return { startRun: 0, turns: 0 };
		const size = clampInt(turns, 0, totalRuns);
		return { startRun: totalRuns - size, turns: size };
	}

	/** 尾窗但允许把最前面几轮「追问」留在窗口里（滑动窗口的 lead 语义）。 */
	tailWindowWithLead(turns: number, lead: number): TimelineWindow {
		const totalRuns = this.runCount;
		if (totalRuns === 0) return { startRun: 0, turns: 0 };
		const size = clampInt(turns, 0, totalRuns);
		const startRun = Math.max(0, totalRuns - size - clampInt(lead, 0, totalRuns));
		return this.clampWindow({ startRun, turns: totalRuns - startRun });
	}

	/** 以某轮为锚点的窗口：锚点前的 lead 轮 + 锚点 + 之后补齐到 turns 轮。 */
	windowAroundRun(anchorRun: number, turns: number, lead = 1): TimelineWindow {
		const totalRuns = this.runCount;
		if (totalRuns === 0) return { startRun: 0, turns: 0 };
		const size = clampInt(turns, 1, totalRuns);
		const anchor = clampInt(anchorRun, 0, totalRuns - 1);
		const startRun = clampInt(anchor - clampInt(lead, 0, size - 1), 0, Math.max(0, totalRuns - size));
		return { startRun, turns: size };
	}

	/** 按 id 定位轮次（跳表名次查询 + 轮区间）。 */
	runOf(itemId: string | null | undefined): number {
		return runOfItem(this.snapshot.index, itemId);
	}

	/** 窗口平移：正数向更晚（下）滑，负数向更早（上）滑。 */
	moveWindow(window: TimelineWindow, deltaRuns: number): TimelineWindow {
		return this.clampWindow({ startRun: window.startRun + Math.trunc(deltaRuns), turns: window.turns });
	}

	/** 窗口是否已到两端（用于「还有更早/更晚」的判断，不必再自己比下标）。 */
	windowEdges(window: TimelineWindow): { atStart: boolean; atEnd: boolean } {
		const clamped = this.clampWindow(window);
		const totalRuns = this.runCount;
		return {
			atStart: clamped.startRun === 0,
			atEnd: totalRuns === 0 || clamped.startRun + clamped.turns >= totalRuns,
		};
	}

	/** 取窗口内容（唯一取窗入口）。 */
	slice(window: TimelineWindow): T[] {
		const clamped = this.clampWindow(window);
		return sliceRunWindow(this.snapshot.index, this.snapshot.items, clamped.startRun, clamped.turns);
	}

	/** 以某轮为中心取内容（跳转用；等价于 windowAroundRun + slice）。 */
	sliceAround(anchorRun: number, turns: number, lead = 1): T[] {
		const window = this.windowAroundRun(anchorRun, turns, lead);
		return this.slice(window);
	}

	/** 取尾窗内容。 */
	sliceTail(turns: number): T[] {
		return sliceTailWindow(this.snapshot.index, this.snapshot.items, turns);
	}

	/** 兼容旧调用点：按锚点轮取「前后各若干轮」的连续片段。 */
	sliceAroundRaw(anchorRun: number, beforeRuns: number, afterRuns: number): readonly T[] | null {
		return sliceAroundRun(this.snapshot.index, this.snapshot.items, anchorRun, beforeRuns, afterRuns);
	}
}
