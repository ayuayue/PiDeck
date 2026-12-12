import type { ChatMessage, SessionMessagePage } from "../../../shared/types";
import type { SessionArchiveData, SessionDisplayEntry, SessionDisplayIndex } from "../SessionHistoryReader";
import type { SessionCardProjector } from "./sessionCardProjection";
import type { SessionDisplayReadOptions } from "./sessionEntryParsing";
import { applySessionContextEdits, collectSessionContextEdits, roleMessageEntryIds } from "./sessionMessageProjection";
import { boundTurnWindowStart, clampTurnWindowStart, collectTurnStartIndices, resolveTurnPageBefore } from "./sessionTurnWindow";
import { SkipListIndex } from "../../../shared/indexing/skipList";
import { SessionPageCache } from "./sessionPageCache";
import { sessionPositionIndexes } from "../../indexing/sessionPositionIndex";
/**
 * 从位置跳表取 [start, end) 这一段条目。
 *
 * 这是「分页切片」的替代：跳表按 score 有序，rangeByRank 给出的就是相邻一段，
 * 不需要调用方再判断两段前后与中间有没有洞。取不到位置（旧索引/无跳表）时退回数组，
 * 保持向后兼容，但正常路径一律走跳表。
 */
function sliceActiveEntries(index: SessionDisplayIndex, start: number, end: number): SessionDisplayEntry[] {
	const total = index.activeMessageEntries.length;
	const from = Math.max(0, Math.min(start, total));
	const to = Math.max(from, Math.min(end, total));
	if (to <= from) return [];
	const list = index.activeMessageList;
	if (!list) return index.activeMessageEntries.slice(from, to);
	const out: SessionDisplayEntry[] = [];
	for (const ordered of list.rangeByRank(from, to - 1)) {
		const entry = index.entries.get(ordered.member);
		if (entry) out.push(entry);
	}
	// 跳表与条目表来自同一次索引构建；数量不符说明索引过期，退回数组以免少渲染。
	return out.length === to - from ? out : index.activeMessageEntries.slice(from, to);
}

export function indexActiveMessages(entries: SessionDisplayEntry[]): Pick<SessionDisplayIndex, "activeMessageEntries" | "activeMessagePositionById"> & { activeMessageList: SkipListIndex } {
	const activeMessageEntries = entries.filter((entry) => entry.type === "message" && entry.hasMessage);
	const activeMessageList = new SkipListIndex();
	// 消息别名只保留位置，不为同一位置建立第二张有序跳表。
	const messagePositions = new Map<string, number>();
	for (const [position, entry] of activeMessageEntries.entries()) {
		activeMessageList.add(entry.id, position);
		if (entry.messageId) messagePositions.set(entry.messageId, position);
	}
	const positionOf = (key: string): number | undefined => {
		if (key.startsWith("e:")) return activeMessageList.scoreOf(key.slice(2));
		if (key.startsWith("m:")) return messagePositions.get(key.slice(2));
		return undefined;
	};
	const activeMessagePositionById = {
		get: positionOf,
		has: (key: string) => positionOf(key) !== undefined,
		get size() {
			return activeMessageList.size + messagePositions.size;
		},
		toEntries: () => [...activeMessageList.toArray().map(({ member, score }) => ({ member: "e:" + member, score })), ...Array.from(messagePositions, ([member, score]) => ({ member: "m:" + member, score }))].sort((a, b) => a.score - b.score || (a.member < b.member ? -1 : a.member > b.member ? 1 : 0)),
	};
	return { activeMessageEntries, activeMessagePositionById, activeMessageList };
}
/**
 * 三个「显示读」入口与轮次页预取：整分支读取、加载窗口、轮次分页。
 *
 * 三者是同一件事的三个截面：把显示索引的一段条目读成 `ChatMessage[]`，再把合成
 * 卡片（通知/扩展输出/压缩摘要）按同一下标空间插回去。所以它们住在一起，共用
 * 卡片协作者与同一条插入点口径；索引、定向读行、投影器、压缩归档都属于宿主
 * （窄接口注入），本模块只决定「读哪一段、卡片插哪儿、下一页预不预取」。
 */

/** 宿主提供给显示分页的窄接口（只列这里真正读到的成员）。 */
export type SessionDisplayPagingHost = {
	/** 显示索引（含 fork 链合并）。 */
	getDisplayIndex: (sessionPath: string) => Promise<SessionDisplayIndex>;
	/** 原始消息 → 显示消息（运行时/离线共用同一投影器）。 */
	convertMessages: (agentId: string, rawMessages: unknown[], activeEntryIds?: string[], sequenceOffset?: number) => ChatMessage[];
	/** 按条目 offset/byteLength 定向读行并取 `message` 体（并发与字节预算由宿主统一）。 */
	readSessionMessages: (hostPath: string, entries: SessionDisplayEntry[]) => Promise<unknown[]>;
	/** 压缩归档扫描（离线 viewer 已持有全文时直接走全文分支）。 */
	scanCompactions: (sessionPath: string, sessionContent?: string) => Promise<SessionArchiveData>;
	/** 合成卡片（通知卡/扩展输出卡/压缩摘要卡）。 */
	cards: SessionCardProjector;
	translate: (key: "session.summaryPlaceholder") => string;
	/** 轮次分页默认值（宿主静态常量，调用方也用同一口径）。 */
	defaultTurnPageSize: number;
	/** 单页轮数上限。 */
	maxTurnPageSize: number;
	/** 启动加载窗口的条目预算。 */
	maxLoadWindowEntries: number;
	/** 翻页单页的条目预算。 */
	maxPageWindowEntries: number;
};

export class SessionDisplayPaging {
	/** 前向分页的单页字节上限：大轮不能一次全塞进一页（与条目预算叠加）。 */
	private static readonly MAX_FORWARD_PAGE_BYTES = 4 * 1024 * 1024;
	/** 取显示索引，同时把顺序表写穿到跳表镜像（Redis）；缓存命中时发布是空操作。 */
	private async loadDisplayIndex(sessionPath: string): Promise<SessionDisplayIndex> {
		const index = await this.host.getDisplayIndex(sessionPath);
		sessionPositionIndexes.publish(sessionPath, index.activeMessagePositionById);
		return index;
	}
	/** 轮次分页预取缓存上限（页数）。 */
	private static readonly PREFETCH_CACHE_LIMIT = 2;
	/**
	 * 轮次分页预取缓存（2026-09 上滚丝滑）：disk 路径翻页时在后台读取下一页
	 * 并暂存（键含文件版本/游标/页大小，pi 追加消息后自动失效），用户继续上滚时
	 * 命中缓存免磁盘 IO。只在「上一页已返回且还有下一页」时预取一页，不连锁递归。
	 */
	// 预取页缓存：进程内 Redis（ioredis-mock），LRU 由 ZSET 使用序维护。
	// 原来是 Map + 手工 trim，淘汰与刷新要自己维护两处，容易和读路径走岔。
	private readonly prefetchCache = new SessionPageCache({ capacity: 6 });

	/** 稳定的卡片 id 表示原始消息之间的边界，不占消息索引位置。 */
	private resolveMessageBoundary(index: SessionDisplayIndex, id: string, after: boolean): number | undefined {
		// 先按 entry.id 查，再按 message.id 查：渲染层两种 id 都会传来。
		const position = index.activeMessagePositionById.get("e:" + id) ?? index.activeMessagePositionById.get("m:" + id);
		if (position !== undefined) return position + Number(after);
		const card = index.activeBranch.find((entry) => entry.id === id);
		if (!card) return undefined;
		if (card.type === "compaction") return this.host.cards.resolveCompactionInsertOffset(index);
		if (card.type !== "custom_message" && card.type !== "custom") return undefined;
		const branchPosition = index.activeBranch.indexOf(card);
		return index.activeBranch.slice(0, branchPosition).filter((entry) => entry.type === "message" && entry.hasMessage).length;
	}
	// 每个不可变分支索引只生成一份轮边界，文件换版后随旧索引释放。
	private readonly turns = new WeakMap<SessionDisplayIndex, number[]>();
	private turnStarts(index: SessionDisplayIndex): number[] {
		let starts = this.turns.get(index);
		if (!starts) {
			starts = collectTurnStartIndices(index.activeMessageEntries, index.activeMessageEntries.length);
			this.turns.set(index, starts);
		}
		return starts;
	}
	private turnsThrough(starts: number[], position: number): number {
		let lo = 0,
			hi = starts.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (starts[mid] <= position) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	}
	private async readWindow(index: SessionDisplayIndex, agentId: string, start: number, end: number, entryRendererTypes: readonly string[]): Promise<SessionMessagePage> {
		const total = index.activeMessageEntries.length;
		const entries = sliceActiveEntries(index, start, end);
		const rawMessages = await this.host.readSessionMessages(index.hostPath, entries);
		const messages = index.hasCompaction ? await this.host.cards.convertCompactionPageMessages(index, agentId, rawMessages, roleMessageEntryIds(entries), start, entries) : this.host.convertMessages(agentId, rawMessages, roleMessageEntryIds(entries), start);
		const cards = await this.host.cards.buildCustomMessageCards(index, agentId, { start, end, isTailWindow: end >= total, entryRendererTypes });
		const projected = this.host.cards.applyCustomMessageCards(messages, cards, entries, start, index.hasCompaction ? this.host.cards.resolveCompactionInsertOffset(index) : undefined);
		const nextAfterEntryId = end < total ? index.activeMessageEntries[end - 1]?.id : undefined;
		// 名次游标：下一段从 end 开始（跳表 rangeByRank 的下标），与 entryId 解析无关。
		const nextAfterRank = end < total ? end : undefined;
		const starts = this.turnStarts(index);
		const withSequence = applySessionContextEdits(projected, index.contextEdits).map((message) => {
			const id = message.meta?.entryId;
			const position = (typeof id === "string" ? index.activeMessagePositionById.get("e:" + id) : undefined) ?? index.activeMessagePositionById.get("m:" + message.id);
			if (position === undefined) return message;
			const ordinal = message.role === "user" ? this.turnsThrough(starts, position) : 0;
			return { ...message, meta: { ...message.meta, _piDeckMsgSeq: position, ...(ordinal ? { _piDeckTurnIndex: ordinal } : {}) } };
		});
		return { messages: withSequence, total, nextBefore: start > 0 ? start : null, nextBeforeEntryId: start > 0 ? entries[0]?.id : undefined, ...(nextAfterEntryId ? { nextAfterEntryId, nextAfterRank } : {}), indexVersion: `${index.mtimeMs}:${index.size}`, ...index.metadata };
	}

	constructor(private readonly host: SessionDisplayPagingHost) {}

	/**
	 * 整条活动分支的显示消息（**无字节上界**）。
	 *
	 * 危险：`sessionContent === undefined` 分支会把活动分支的每一行都读进内存并
	 * 逐条投影成显示对象——近 1 GiB 的会话足以顶爆主进程 384MB 老生代堆。
	 * 只有「确实需要完整时间线」的入口才可以用它；任何「先全量再切片」的用法
	 * 都必须改成有界读（窗口/分页）。2026-09 的「打开会话即闪退」就是这条路径被
	 * 「最近一轮修改的文件」借用导致的（该入口已于 2027-02 随 files tab 一并下线）。
	 */
	async readSessionDisplayMessages(sessionPath: string, agentId: string, sessionContent: string | undefined, options?: SessionDisplayReadOptions): Promise<ChatMessage[]> {
		// 调用方未把全文放进内存时必须走会 yield 的索引 + offset 读，
		// 否则离线 Viewer 打开大会话会整文件 split+JSON.parse，主进程照样卡死。
		if (sessionContent === undefined) {
			const index = await this.loadDisplayIndex(sessionPath);
			const entries = index.activeMessageEntries;
			const rawMessages = await this.host.readSessionMessages(index.hostPath, entries);
			// 投影器的 entryId 槽位只对应角色消息：0.86 的 role:"system" 条目不能进 id 列表，
			// 否则其后所有消息的 meta.entryId 整体前移（按 entryId 定位的编辑/重发会落错条目）。
			const entryIds = roleMessageEntryIds(entries);
			const finalRaw = this.host.cards.insertCompactionSummaryRaw(index, rawMessages, 0);
			const messages = this.host.convertMessages(agentId, finalRaw, entryIds, 0);
			// 整条分支读取：通知卡片同样要补（Web/Viewer 与桌面时间线保持同一口径，
			// 否则同一会话在两处会呈现不同的回合切分）。
			const cards = await this.host.cards.buildCustomMessageCards(index, agentId, {
				start: 0,
				end: entries.length,
				isTailWindow: true,
				entryRendererTypes: options?.entryRendererTypes ?? [],
			});
			return applySessionContextEdits(this.host.cards.applyCustomMessageCards(messages, cards, entries, 0, this.host.cards.resolveCompactionInsertOffset(index)), index.contextEdits);
		}
		const content = sessionContent;
		const entries: Array<{
			id: string;
			parentId: string | null;
			type: string;
			message?: unknown;
			summary?: string;
			firstKeptEntryId?: string;
			tokensBefore?: number;
			timestamp?: string;
		}> = [];

		for (const line of content.split("\n")) {
			if (!line.trim()) continue;
			try {
				const entry = JSON.parse(line);
				if (!entry || typeof entry !== "object" || typeof entry.id !== "string") continue;
				entries.push({
					id: entry.id,
					parentId: typeof entry.parentId === "string" ? entry.parentId : null,
					type: typeof entry.type === "string" ? entry.type : "",
					message: entry.message,
					summary: typeof entry.summary === "string" ? entry.summary : undefined,
					firstKeptEntryId: typeof entry.firstKeptEntryId === "string" ? entry.firstKeptEntryId : undefined,
					tokensBefore: typeof entry.tokensBefore === "number" ? entry.tokensBefore : undefined,
					timestamp: typeof entry.timestamp === "string" ? entry.timestamp : undefined,
				});
			} catch {
				// 单行损坏不应阻断整个 Viewer。
			}
		}
		if (entries.length === 0) return [];

		// JSONL 最后一个 entry 是 pi 当前叶节点；沿 parentId 回溯得到与 get_messages 一致的活动分支。
		const byId = new Map(entries.map((entry) => [entry.id, entry]));
		const activeBranch: typeof entries = [];
		const seen = new Set<string>();
		let current: (typeof entries)[number] | undefined = entries[entries.length - 1];
		while (current && !seen.has(current.id)) {
			seen.add(current.id);
			activeBranch.push(current);
			current = current.parentId ? byId.get(current.parentId) : undefined;
		}
		activeBranch.reverse();

		const lastCompactionIndex = activeBranch.findLastIndex((entry) => entry.type === "compaction");
		const lastCompaction = lastCompactionIndex >= 0 ? activeBranch[lastCompactionIndex] : undefined;
		// 活动分支包含压缩点之前的全部消息（JSONL 保留完整历史）：
		// 压缩前历史直接作为正常对话流的一部分，由渲染层分页（往上翻）逐条可见；
		// 压缩卡片单独 prepend 在最前，翻页补前缀时自然落在归档消息之后（压缩点位置）。
		const currentEntries = activeBranch.filter((entry) => entry.type === "message" && entry.message);
		const rawMessages = currentEntries.map((entry) => entry.message);
		// Offline Session viewers must expose the complete active branch. The runtime
		// prompt-history cap belongs to Agent startup, while renderer pagination owns
		// how much of a historical Session is rendered at one time.
		// entryIds 只含角色条目：投影器不会为 0.86 的 role:"system" 条目分配槽位。
		const activeEntryIds = roleMessageEntryIds(currentEntries);

		let finalRaw: unknown[] = rawMessages;
		if (lastCompaction) {
			const compactionEntry = lastCompaction;
			// 压缩卡片只带元信息（摘要/次数/tokens）；归档消息全文由分页翻出，不注入内存
			const archiveData = await this.host.scanCompactions(sessionPath, content);
			const card = {
				role: "compactionSummary",
				summary: compactionEntry.summary || this.host.translate("session.summaryPlaceholder"),
				timestamp: compactionEntry.timestamp ? Date.parse(compactionEntry.timestamp) : Date.now(),
				meta: {
					compactionId: compactionEntry.id,
					compactionCount: archiveData.compactions.length,
					firstKeptEntryId: compactionEntry.firstKeptEntryId,
					tokensBefore: compactionEntry.tokensBefore,
				},
			};
			// 卡片插在压缩点：firstKeptEntryId（保留起点）之前，即归档消息之后、保留消息之前；
			// 找不到锚点则插到压缩条目之后（activeBranch 中紧随其后的消息）。
			const firstKeptPos = compactionEntry.firstKeptEntryId ? currentEntries.findIndex((entry) => entry.id === compactionEntry.firstKeptEntryId) : -1;
			const insertAt = firstKeptPos >= 0 ? firstKeptPos : lastCompactionIndex >= 0 && lastCompactionIndex < activeBranch.length ? activeBranch.slice(0, lastCompactionIndex + 1).filter((entry) => entry.type === "message" && entry.message).length : rawMessages.length;
			finalRaw = [...rawMessages.slice(0, insertAt), card, ...rawMessages.slice(insertAt)];
		}

		return applySessionContextEdits(this.host.convertMessages(agentId, finalRaw, activeEntryIds, 0), collectSessionContextEdits(activeBranch));
	}

	/**
	 * 一次性读取「加载窗口」内的历史消息（**有界**，供 Web 接口 / 兼容的整量读入口使用）。
	 *
	 * 为什么不做全量：JSONL 保留完整历史，全量下发在大会话上同时顶爆主进程（投影 + IPC
	 * 序列化）与渲染层（#213），而「读完整历史」这个需求本身应该走轮次分页
	 * （readSessionDisplayTurnPage / Web 的 /messages/page）。这里返回与桌面启动窗口
	 * 同口径的尾部窗口 + total/windowStart，让调用方知道是否被截断、从哪继续翻。
	 */
	async readLoadWindow(sessionPath: string, agentId: string, turnCount: number, maxEntries: number, options?: SessionDisplayReadOptions): Promise<{ messages: ChatMessage[]; total: number; windowStart: number }> {
		const index = await this.loadDisplayIndex(sessionPath);
		const total = index.activeMessageEntries.length;
		const windowStart = boundTurnWindowStart(index.activeMessageEntries, total, turnCount, maxEntries);
		const entries = sliceActiveEntries(index, windowStart, index.activeMessageEntries.length);
		const rawMessages = await this.host.readSessionMessages(index.hostPath, entries);
		// 窗口 = 条目切片：压缩插入点（绝对下标）必须换算成本窗口内下标，
		// 否则压缩卡片会插进窗口内部靠前处/被挤到窗口末尾（readLoadWindow 是 Web 整量读入口）。
		const finalRaw = this.host.cards.insertCompactionSummaryRaw(index, rawMessages, windowStart);
		// 加载窗口覆盖到文件尾部：末条通知（offset === total）也属于它
		const cards = await this.host.cards.buildCustomMessageCards(index, agentId, {
			start: windowStart,
			end: total,
			isTailWindow: true,
			entryRendererTypes: options?.entryRendererTypes ?? [],
		});
		const messages = this.host.convertMessages(agentId, finalRaw, roleMessageEntryIds(entries), windowStart);
		return {
			messages: this.host.cards.applyCustomMessageCards(messages, cards, entries, windowStart, this.host.cards.resolveCompactionInsertOffset(index)),
			total,
			windowStart,
		};
	}

	/**
	 * 轮次维度的显示分页：游标仍使用活动分支消息下标，页边界对齐完整轮次。
	 * 这样无论历史会话是否已经启动 Agent，时间线都不会切开一个 user/assistant 回合。
	 *
	 * 2026-09 上滚丝滑：读页后后台预取下一页存入 prefetchCache（LRU 2 页），
	 * 连续上滚时命中缓存零磁盘 IO；pi 持续追加消息时键版本失效自动重建。
	 */
	async readSessionDisplayTurnPage(sessionPath: string, agentId: string, before: number | undefined, turnCount: number, beforeEntryId: string | undefined, options?: SessionDisplayReadOptions): Promise<SessionMessagePage> {
		const index = await this.loadDisplayIndex(sessionPath);
		const total = index.activeMessageEntries.length;
		// beforeEntryId：渲染层以「运行时窗口首条消息的 entryId」作为首次补历史的游标，
		// 解析为该 entry 在活跃分支的绝对下标（运行时窗口与 JSONL 是两个下标空间，
		// entryId 是唯一的对齐锚点）。解析失败回退为 undefined（= 从尾部起页）。
		const targetPosition = beforeEntryId ? this.resolveMessageBoundary(index, beforeEntryId, false) : undefined;
		const boundedTurnCount = Number.isFinite(turnCount) ? Math.min(Math.max(1, Math.floor(turnCount)), this.host.maxTurnPageSize) : this.host.defaultTurnPageSize;
		const after = options?.afterRank;
		if ((typeof after === "number" && Number.isInteger(after) && after >= 0) || options?.afterEntryId) {
			const start = typeof after === "number" && Number.isInteger(after) && after >= 0 ? Math.min(after, total) : this.resolveMessageBoundary(index, options!.afterEntryId!, true);
			if (start === undefined || start >= total) return { messages: [], total, nextBefore: start || null, indexVersion: `${index.mtimeMs}:${index.size}`, ...index.metadata };
			const starts = this.turnStarts(index);
			const turnEnd = starts[this.turnsThrough(starts, start) + boundedTurnCount - 1] ?? total;
			const entryEnd = Math.min(turnEnd, start + this.host.maxPageWindowEntries);
			let end = start + 1;
			let bytes = index.activeMessageEntries[start].byteLength;
			while (end < entryEnd) {
				bytes += index.activeMessageEntries[end].byteLength;
				if (bytes > SessionDisplayPaging.MAX_FORWARD_PAGE_BYTES) break;
				end += 1;
			}
			return this.readWindow(index, agentId, start, end, options?.entryRendererTypes ?? []);
		}
		// 包含锚点的跳转保留完整目标轮次，使提问和回答一起返回。
		// 目录过滤或实时插入会让名次漂移。可解析的条目身份比显示名次更具体。
		const jumpTurnEnd = options?.includeBeforeEntry && targetPosition !== undefined ? (this.turnStarts(index)[this.turnsThrough(this.turnStarts(index), targetPosition)] ?? total) : undefined;
		// 数值游标 before 是**跳表名次**，它就是权威：给定后不再用 entryId 二次解析。
		// 过去 entryId 优先，跳转后 entryId 与当前窗口不同源、解析失败会退回文件头，
		// 表现为「向上滚一层从第 493 轮跳到第 18 轮」（实测 bug组0 真实会话）。
		const turnRank = typeof options?.beforeTurnRank === "number" ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(options.beforeTurnRank))) : undefined;
		const turnMessageBefore = turnRank === undefined ? undefined : (this.turnStarts(index)[turnRank + 1] ?? total);
		const rankMessageBefore = typeof options?.beforeRank === "number" ? Math.max(0, Math.min(total, Math.floor(options.beforeRank))) : undefined;
		const numericBefore = turnMessageBefore ?? rankMessageBefore ?? (typeof before === "number" && Number.isFinite(before) ? Math.max(0, Math.min(total, Math.floor(before))) : undefined);
		const boundedBefore = jumpTurnEnd ?? (numericBefore !== undefined ? numericBefore : beforeEntryId && targetPosition !== undefined ? Math.min(total, targetPosition) : resolveTurnPageBefore(before, beforeEntryId, index.activeMessageEntries, total, index.activeMessagePositionById));
		// 锚点解析失败且没有数值游标：明确回「没有更早历史」，不能静默回退到尾部（#474）。
		if (boundedBefore === null) {
			return { messages: [], total, nextBefore: null, nextBeforeEntryId: undefined, indexVersion: `${index.mtimeMs}:${index.size}`, ...index.metadata };
		}

		// 预取命中：直接返回缓存页（键 = 文件版本 + 游标 + 页大小，版本变化即失效）。
		const entryRendererTypes = options?.entryRendererTypes ?? [];
		const prefetchKey = this.buildPrefetchKey(sessionPath, index, boundedBefore, boundedTurnCount, entryRendererTypes);
		if (prefetchKey) {
			const cached = await this.prefetchCache.get(prefetchKey);
			// 命中即刷新使用序，由缓存内部维护。
			if (cached) return cached;
		}

		const page = await this.readTurnPageCore(index, agentId, boundedBefore, boundedTurnCount, entryRendererTypes);
		// 预取下一页（仅当还有更早历史）——不阻塞当前请求、失败静默。
		this.enqueuePrefetch(page, sessionPath, index, boundedTurnCount, entryRendererTypes);
		return page;
	}

	/**
	 * 读单页核心实现（无缓存、不触发预取）：预取调用本方法而非公共分页方法，
	 * 保证「预取不再触发预取」，避免连锁递归读盘。
	 */
	private async readTurnPageCore(index: SessionDisplayIndex, agentId: string, boundedBefore: number, boundedTurnCount: number, entryRendererTypes: readonly string[]): Promise<SessionMessagePage> {
		// 起点必须严格小于 boundedBefore，否则 slice 得空页而 nextBefore 仍等于它（#474 死循环）。
		const start = clampTurnWindowStart(boundTurnWindowStart(index.activeMessageEntries, boundedBefore, boundedTurnCount, this.host.maxPageWindowEntries), boundedBefore);
		return this.readWindow(index, agentId, start, boundedBefore, entryRendererTypes);
	}

	/**
	 * 预取页缓存键：文件版本 + 页码游标 + 页大小。版本变化（pi 追加/外部重写）自动失效；
	 * 无文件（匿名会话）返回 undefined（不缓存也不预取）。
	 */
	private buildPrefetchKey(sessionPath: string, index: SessionDisplayIndex, before: number, turnCount: number, entryRendererTypes: readonly string[]): string | undefined {
		if (!index.hostPath) return undefined;
		// 注册集合参与键：用户改扩展配置后（类型集合变化），旧缓存页的扩展输出卡口径随之失效。
		return `${sessionPath}|${index.mtimeMs}:${index.size}|${before}|${turnCount}|${entryRendererTypes.join(",")}`;
	}

	/**
	 * 后台预取下一页：当前页还有更早历史（nextBefore 非 null）时读取下一页
	 * 并存入 LRU（上限 PREFETCH_CACHE_LIMIT 页）。失败静默——预取是优化不是功能。
	 * 只预取一页不连锁（下一页到达时不再次触发预取），避免无限递归读盘。
	 */
	private async enqueuePrefetch(page: SessionMessagePage, sessionPath: string, index: SessionDisplayIndex, turnCount: number, entryRendererTypes: readonly string[]): Promise<void> {
		if (page.nextBefore === null || page.nextBefore <= 0) return;
		const nextKey = this.buildPrefetchKey(sessionPath, index, page.nextBefore, turnCount, entryRendererTypes);
		if (!nextKey || (await this.prefetchCache.has(nextKey))) return;
		// 后台读，不阻塞当前请求；单错不传播（预取失败下次点击仍可正常读盘）。
		// 走 readTurnPageCore 而不是公共分页方法：预取不再触发预取（无连锁递归）。
		void this.readTurnPageCore(index, "_prefetch", page.nextBefore, turnCount, entryRendererTypes)
			.then(async (nextPage) => {
				await this.prefetchCache.set(nextKey, nextPage);
			})
			.catch(() => undefined);
	}

	/** 预取缓存 LRU 裁剪：超出上限丢最旧（Map 迭代序 = 插入序）。 */
}
