import type { PositionLookup } from "../../../shared/indexing/skipList";
/**
 * 轮次分页的窗口算术：轮起点识别、空页不变量、游标解析与条目预算叠加。
 *
 * 全是纯函数（只依赖条目切片本身），宿主 `SessionHistoryReader` 用它把「最近 N 轮」
 * 落成文件下标区间。页边界对齐完整轮次是这里的核心不变量：切半个回答、返回空页
 * 都会让上滚翻页静默停住，所以规则集中在这一个模块里，别处不要另算一遍。
 */

/** 目录与历史一致：每条用户消息都是一轮。旧索引仅在缺失 role 时用预览字段识别用户。 */
type RoleEntry = { role?: string; preview?: string };
const isUser = (entry: RoleEntry) => entry.role === "user" || (entry.role === undefined && entry.preview !== undefined);

/**
 * user 前缀计数：只回答一个问题「start 之前还有 user 吗」（见下面的头部碎片合并）。
 * 按数组引用和长度复用；同一数组追加或裁剪后重建，避免把后续轮次误判为首轮。
 */
const userCountPrefixCache = new WeakMap<ReadonlyArray<RoleEntry>, Int32Array>();

function userCountPrefix(entries: ReadonlyArray<RoleEntry>): Int32Array {
	const cached = userCountPrefixCache.get(entries);
	if (cached?.length === entries.length + 1) return cached;
	const prefix = new Int32Array(entries.length + 1);
	for (let i = 0; i < entries.length; i += 1) prefix[i + 1] = prefix[i] + (isUser(entries[i]) ? 1 : 0);
	userCountPrefixCache.set(entries, prefix);
	return prefix;
}

/**
 * 轮次分页起点计算（纯函数，2026-08 激活分页），语义见上方注释。
 *
 * 代价：后向扫描，只读到「最近 turnCount 轮」为止 —— 一次翻页/跳转的读数与被翻过的
 * 轮内条目同阶，不再随 before 线性上涨。旧实现预建 `new Array(before)` 布尔表并从 0
 * 扫到 before，在 700 轮会话里跳一次就是数万次读；语义由
 * tests/turnPageStartBackwardScan.test.mjs 差分对齐（随机 role 序列 × 全部 before/turnCount）。
 */
export function findTurnPageStart(entries: ReadonlyArray<RoleEntry>, before: number, turnCount: number): number {
	if (before <= 0 || turnCount < 1) return 0;
	const limit = Math.min(before, entries.length);
	// 后向扫描：每条 user 都是一轮的起点。连发的指令消息（/goal resume 等）
	// 以前会被并进上一轮，刻度与轮次因此对不上；现在各算各的。
	let turnsSeen = 0;
	let start = 0;
	for (let i = limit - 1; i >= 0; i -= 1) {
		if (!isUser(entries[i])) continue;
		turnsSeen += 1;
		start = i;
		if (turnsSeen === turnCount) break;
	}
	// 不足 turnCount 轮：从会话头起（开头的 system/碎片消息归入首轮）
	if (turnsSeen < turnCount) return 0;
	// 起点之前已无 user 消息（落在首个轮次起点）：开头碎片并入本页，避免碎片单独成页
	if (start > 0 && userCountPrefix(entries)[start] === 0) return 0;
	return start;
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
export function resolveTurnPageBefore(before: number | undefined, beforeEntryId: string | undefined, entries: ReadonlyArray<{ id: string }>, total: number, entryPositions?: ReadonlyMap<string, number> | PositionLookup): number | null {
	let resolved = before;
	if (beforeEntryId) {
		const position = entryPositions ? (entryPositions.get(beforeEntryId) ?? -1) : entries.findIndex((entry) => entry.id === beforeEntryId);
		if (position >= 0) resolved = position;
		else if (!Number.isSafeInteger(resolved)) return null;
	}
	if (!Number.isSafeInteger(resolved)) return total;
	return Math.min(Math.max(0, resolved as number), total);
}

/** 收集 [0, before) 内的 turn 起点下标（升序），规则与 findTurnPageStart 一致。 */
export function collectTurnStartIndices(entries: ReadonlyArray<RoleEntry>, before: number): number[] {
	const starts: number[] = [];
	for (let i = 0; i < Math.min(before, entries.length); i++) if (isUser(entries[i])) starts.push(i);
	return starts;
}

/**
 * 在「最近 N 轮」窗口上再叠一层条目预算（纯函数，2026-08 #213）。
 *
 * 为什么需要：轮数窗口限制不了单轮体量。上下文超限后的极端会话里一轮可以塞进上千条
 * 工具/思考条目，于是「12 轮」= 2000+ 条消息，一次读盘 + 投影 + 全量 IPC 下发就把
 * 渲染进程推到 OOM（#213：压缩失败后重载同一窗口，2162 条 payload）。
 *
 * 语义：从尾部向前并入**完整轮次**，累计条目数将超过 maxEntries 就停在已并入的最早轮起点。
 * 因此页边界仍然对齐轮次（不会切半个回答），预算只决定「一次展示多少轮」——
 * 更早历史依然能通过翻页读回，不静默丢内容。
 *
 * 边界：
 * - 至少保留最后一轮：单轮自身超预算也必须返回该轮起点，否则会返回空页/翻页死锁。
 * - 无 user 轮次边界（纯 assistant/system 片段）：不裁剪，退回轮数窗口结果。
 * - maxEntries 非有限值或 <= 0 = 未启用预算，行为与 findTurnPageStart 完全一致。
 */
export function boundTurnWindowStart(entries: ReadonlyArray<RoleEntry>, before: number, turnCount: number, maxEntries: number): number {
	const turnStart = findTurnPageStart(entries, before, turnCount);
	if (!Number.isFinite(maxEntries) || maxEntries <= 0) return turnStart;
	if (before - turnStart <= maxEntries) return turnStart;
	const starts = collectTurnStartIndices(entries, before);
	if (starts.length === 0) return turnStart;
	// 兜底 = 最后一轮起点（单轮超预算时也只能整轮保留，不能返回空页）。
	let bounded = starts[starts.length - 1];
	for (let i = starts.length - 1; i >= 0; i -= 1) {
		// 越过轮数窗口上界：不再向更早扩，保留轮数语义。
		if (starts[i] < turnStart) break;
		// 并入这一轮会突破预算：停在上一次已并入的起点。
		if (before - starts[i] > maxEntries) break;
		bounded = starts[i];
	}
	return bounded;
}
