/**
 * 会话历史分页（disk 轮次页 / runtime 窗口前缀）与前缀调和规则。
 *
 * 从 `session-atoms.ts` 原样搬家而来（拆分，行为零变化）：两条翻页 atom、
 * 条数封顶与游标换算、文件同代判定（isSameSessionFileGeneration）、
 * 前缀去重与滑出轮并入（reconcileHistoryPrefix）、投影 id 稳定化
 *（stabilizeRuntimeMessageIds）、disk→runtime 交接（historyPrefixFromDiskPage）、
 * 回底清理（clearSessionHistoryAtom）。
 * 后三个函数被入口的运行时事件机调用，因此在此显式 export。
 * 入口 `session-atoms.ts` 用 `export *` 转出，所有既有 import 不变。
 */
import { matchesRecoveredTail, messageEntryKey, splitLiveOverlap } from "./historySeam";
import { atom } from "jotai";
import type { ChatMessage, SessionMessagePage } from "../../../shared/types";
import { releaseSessionOutlineProjection } from "./outlineProjectionCache";
import { findLastUserMessageIndex } from "./outlineRevision";
import type { SessionMessageCacheEntry } from "./session-atoms-types";
import { allocateSessionMessageOutlineRevision } from "./session-message-cache-atoms";
import { sessionMessagesCacheAtom, sessionRuntimeByIdAtom } from "./session-state-atoms";

import { boundHistoryWindow, historyRange, entryIdOf, HISTORY_WINDOW_MESSAGE_LIMIT, HISTORY_WINDOW_BYTE_BUDGET } from "./session-history-window";
import type { HistoryPageCommitTrace } from "../hooks/session/timeline/historyPageTrace";
export const RUNTIME_HISTORY_MESSAGE_LIMIT = HISTORY_WINDOW_MESSAGE_LIMIT;
export const RUNTIME_HISTORY_BYTE_BUDGET = HISTORY_WINDOW_BYTE_BUDGET;

// 连续滚动仅保留相邻九轮；按钮、跳转和实时窗口继续使用各自的预算。
const SCROLL_WINDOW_TURNS = 9;

/** 实时 slideOut 保留最新前缀；用户翻页另行保留请求方向的一端。 */
export function boundHistoryPrefix(input: NonNullable<SessionMessageCacheEntry["history"]>): SessionMessageCacheEntry["history"] {
	const { messages, start } = historyRange(input.messages, "newer");
	if (!start) return messages === input.messages ? input : { ...input, messages };
	// slideOut 中的工具、摘要和实时临时项未必有文件身份。只需要恢复旧端；
	// 以第一条可定位记录作边界，重叠投影由 messageEntryKey 去重。
	const retained = messages.slice(start);
	const recoveryBeforeEntryId = entryIdOf(retained.find(entryIdOf));
	// 缓存整段不可定位时，回到 runtime 本身的文件游标。不能让派生前缀中断实时 flush。
	if (!recoveryBeforeEntryId) return undefined;
	return { ...input, messages: retained, nextBefore: null, nextBeforeEntryId: undefined, recoveryBeforeEntryId };
}

export const prependSessionMessagePageAtom = atom(
	null,
	(
		get,
		set,
		input: {
			sessionId: string;
			before: number;
			expectedRevision: number;
			page: SessionMessagePage;
			traceCapture?: { commit?: HistoryPageCommitTrace };
			scrolling?: boolean;
			visibleMessageIds?: readonly string[];
		},
	) => {
		const current = get(sessionMessagesCacheAtom)[input.sessionId];
		if (!current || (current.source !== "disk" && current.source !== "remote") || current.revision !== input.expectedRevision || current.page?.nextBefore !== input.before) {
			return false;
		}
		const remotePage = current.source === "remote";
		// 远端非空页必须带版本；无版本的消息无法证明与已缓存内容同代。
		if (remotePage && input.page.messages.length > 0 && !input.page.indexVersion) return false;
		// 远端页按 inode、mtime 与体积识别代际：原子替换、同体积原位重写或截断都拒绝；普通追加允许继续。
		if (input.page.anchorLost || conflictsWithHistory(current, input.page.indexVersion) || (current.rejectedPageVersion && input.page.indexVersion !== current.page?.indexVersion)) {
			if (current.source === "disk" && input.page.indexVersion && current.rejectedPageVersion !== input.page.indexVersion) set(sessionMessagesCacheAtom, { ...get(sessionMessagesCacheAtom), [input.sessionId]: { ...current, rejectedPageVersion: input.page.indexVersion } });
			return false;
		}
		// 重叠防御：游标回退/并发翻页返回的页与已驻留段重复时按 entryId 滤掉页尾重叠部分
		// （正常路径无重叠，过滤是幂等保险）。
		const freshMessages = unseenHistoryMessages(input.page.messages, current.messages);
		const incoming = remotePage ? { messages: freshMessages, page: input.page } : boundHistoryWindow(freshMessages, input.page, "newer", undefined, current.messages.length > 0);
		const merged = [...incoming.messages, ...current.messages];
		// Do not rebuild the first visible reply from an older prefix on the commit frame.
		// Keep the two fragments in order with their own geometry; the same reply ID still
		// owns disclosure state. A reload from disk does not carry this in-memory boundary.
		const atSeam = current.messages[0];
		if (!remotePage && input.scrolling && input.visibleMessageIds?.length && incoming.messages.length > 0 && atSeam && atSeam.role !== "user") {
			merged[incoming.messages.length] = { ...atSeam, meta: { ...atSeam.meta, historyViewportSeam: true } };
		}
		const bounded = boundHistoryWindow(
			merged,
			{ ...incoming.page, nextAfterEntryId: current.page?.nextAfterEntryId },
			"older",
			undefined,
			false,
			remotePage ? Infinity : input.scrolling ? SCROLL_WINDOW_TURNS : undefined,
			!remotePage && input.visibleMessageIds ? { visibleMessageIds: input.visibleMessageIds, split: incoming.messages.length } : undefined,
		);
		if (remotePage && bounded.messages !== merged) throw new Error("REMOTE_SESSION_WINDOW_SLIDE_UNSUPPORTED");
		const messages = bounded.messages;
		const nextBefore = bounded.page.nextBefore;
		releaseSessionOutlineProjection(input.sessionId);
		// 沿用预算裁剪后的稳定边界游标，避免将渲染层条数误当作文件下标。
		const nextBeforeEntryId = bounded.page.nextBeforeEntryId;
		const indexVersion = input.page.indexVersion ?? current.page?.indexVersion;
		set(sessionMessagesCacheAtom, {
			...get(sessionMessagesCacheAtom),
			[input.sessionId]: {
				...current,
				revision: current.revision + 1,
				bytes: undefined,
				messages,
				page: {
					total: input.page.total,
					nextBefore,
					...(nextBefore !== null && nextBeforeEntryId !== undefined ? { nextBeforeEntryId } : {}),
					...(bounded.page.nextAfterEntryId ? { nextAfterEntryId: bounded.page.nextAfterEntryId } : {}),
					...(indexVersion !== undefined ? { indexVersion } : {}),
				},
				updatedAt: Date.now(),
				outlineRevision: allocateSessionMessageOutlineRevision(),
				outlineLastUserIndex: findLastUserMessageIndex(messages),
			},
		});
		if (input.traceCapture) input.traceCapture.commit = describeHistoryPageCommit(current, current.messages, messages, bounded.page);
		return true;
	},
);
// 末尾写入并不改变读者正在翻的页。只让同一运行实例、同一文件、同一接缝的版本连续，
// 翻页、定位、清理、切换来源等任何其他写入都结束这段区间。不要保存整份旧快照。
export function runtimeHistoryBoundary(
	current: SessionMessageCacheEntry | undefined,
	event: { agentId: string; runtimeGeneration: number },
	segment: ChatMessage[],
	start: number,
	filePos: number | undefined,
	history: SessionMessageCacheEntry["history"],
	fileVersion?: string,
	runtimeVersion?: string,
	sequence?: number,
) {
	const previous = current?.historyBoundary;
	const sameRun = previous && previous.generation === event.runtimeGeneration && previous.agentId === event.agentId;
	const sameHead = current?.messages[0] && segment[0] && messageEntryKey(current.messages[0]) === messageEntryKey(segment[0]);
	const continuous =
		sameRun && current?.source === "runtime" && current.history === history && (current.windowStart ?? 0) === start && current.windowStartFilePos === filePos && sameHead && (!history?.isolated || runtimeVersion === previous.runtimeVersion) && isSameSessionFileGeneration(previous.fileVersion, fileVersion);
	return {
		since: continuous ? previous.since : (current?.revision ?? 0) + 1,
		generation: event.runtimeGeneration,
		agentId: event.agentId,
		snapshotSequence: Math.max(sequence ?? 0, sameRun ? (previous.snapshotSequence ?? 0) : 0) || undefined,
		displacedVersion: sameRun ? previous.displacedVersion : undefined,
		runtimeVersion: runtimeVersion ?? (sameRun ? previous.runtimeVersion : undefined),
		fileVersion: fileVersion ?? (sameRun ? previous.fileVersion : undefined),
	};
}

function acceptsHistoryPage(current: SessionMessageCacheEntry, expected: number) {
	const oldest = current.source === "runtime" ? current.historyBoundary?.since : undefined;
	return expected <= current.revision && expected >= (oldest ?? current.revision);
}

// A page must agree with both the prefix and the latest observation, including
// a runtime flush that grew the file without replacing the retained prefix.
function observedPageVersion(current: SessionMessageCacheEntry, input: { expectedRevision: number; readVersions?: ReadonlySet<string>; page: SessionMessagePage }) {
	const version = input.page.indexVersion;
	// acceptsHistoryPage already verified the continuous runtime and seam.
	// Only versions actually observed while this read was pending can explain
	// an intermediate page. Direct atom callers have no observer.
	// The continuous boundary permits that read, but must not move backwards.
	if (current.revision !== input.expectedRevision && version && (input.readVersions ? input.readVersions.has(version) : version === current.history?.version) && isSameSessionFileGeneration(version, current.historyBoundary?.fileVersion)) return current.historyBoundary?.fileVersion ?? version;
	return version;
}
function conflictsWithHistory(current: SessionMessageCacheEntry, version?: string) {
	return incompatibleVersions(version, current.history?.version, current.historyBoundary?.fileVersion, current.page?.indexVersion);
}
function incompatibleVersions(version: string | undefined, ...observations: (string | undefined)[]) {
	return observations.some((prior) => prior !== undefined && !isSameSessionFileGeneration(prior, version));
}
function advancePage(current: SessionMessageCacheEntry, fileVersion?: string, displacedVersion = current.historyBoundary?.displacedVersion) {
	const revision = current.revision + 1;
	return current.historyBoundary ? { revision, historyBoundary: { ...current.historyBoundary, displacedVersion, since: revision, fileVersion: fileVersion ?? current.historyBoundary.fileVersion } } : { revision };
}

export const appendSessionMessagePageAtom = atom(
	null,
	(
		get,
		set,
		input: {
			sessionId: string;
			afterEntryId: string;
			scrolling?: boolean;
			visibleMessageIds?: readonly string[];
			expectedRevision: number;
			readVersions?: ReadonlySet<string>;
			page: SessionMessagePage;
			traceCapture?: { commit?: HistoryPageCommitTrace };
			remainder?: { value?: { cursor: string; revision: number; page: SessionMessagePage } };
		},
	) => {
		const current = get(sessionMessagesCacheAtom)[input.sessionId];
		const history = current?.source === "runtime" ? current.history : undefined;
		const cursor = history ? history.nextAfterEntryId : current?.page?.nextAfterEntryId;
		if (!current || !acceptsHistoryPage(current, input.expectedRevision) || cursor !== input.afterEntryId) return false;
		const observed = observedPageVersion(current, input);
		if (input.page.anchorLost || conflictsWithHistory(current, observed) || (current.rejectedPageVersion && observed !== current.page?.indexVersion)) {
			if (current.source === "disk" && observed && current.rejectedPageVersion !== observed) set(sessionMessagesCacheAtom, { ...get(sessionMessagesCacheAtom), [input.sessionId]: { ...current, rejectedPageVersion: observed } });
			return false;
		}
		if (input.page.nextAfterEntryId === input.afterEntryId) return false;
		const base = history?.messages ?? current.messages;
		const freshMessages = unseenHistoryMessages(input.page.messages, base);
		const nextPage = boundHistoryWindow(freshMessages, input.page, "older", undefined, base.length > 0, Infinity);
		const bounded = boundHistoryWindow(
			[...base, ...nextPage.messages],
			{
				total: input.page.total,
				nextBefore: history?.nextBefore ?? current.page?.nextBefore ?? null,
				nextBeforeEntryId: history?.nextBeforeEntryId ?? current.page?.nextBeforeEntryId ?? undefined,
				nextAfterEntryId: nextPage.page.nextAfterEntryId,
				indexVersion: input.page.indexVersion ?? history?.version ?? current.page?.indexVersion,
			},
			"newer",
			undefined,
			false,
			current.source === "disk" && input.scrolling ? SCROLL_WINDOW_TURNS : history ? Infinity : undefined,
			(current.source === "disk" || history) && input.visibleMessageIds ? { visibleMessageIds: input.visibleMessageIds, split: base.length } : undefined,
		);
		const split = history ? splitLiveOverlap(bounded.messages, history.isolated ? [] : current.messages) : undefined;
		// If the disk has already continued beyond the live tail and still has a
		// cursor, keep the complete detached page (including the overlap).
		const detached = split?.trailingCount && bounded.page.nextAfterEntryId;
		const updatedHistory = split
			? {
					messages: detached ? bounded.messages : split.messages,
					...(history?.isolated ? { isolated: true, latestPending: history.latestPending } : {}),
					trailingCount: detached ? 0 : split.trailingCount,
					nextBefore: bounded.page.nextBefore,
					nextBeforeEntryId: bounded.page.nextBeforeEntryId,
					nextAfterEntryId: split.joined && !split.trailingCount ? undefined : bounded.page.nextAfterEntryId,
					version: bounded.page.indexVersion,
				}
			: undefined;
		releaseSessionOutlineProjection(input.sessionId);
		const messages = history ? current.messages : bounded.messages;
		set(sessionMessagesCacheAtom, {
			...get(sessionMessagesCacheAtom),
			[input.sessionId]: {
				...current,
				...advancePage(current, observed),
				bytes: undefined,
				messages,
				...(history ? { history: updatedHistory } : { page: bounded.page }),
				updatedAt: Date.now(),
				outlineRevision: allocateSessionMessageOutlineRevision(),
				outlineLastUserIndex: findLastUserMessageIndex(messages),
			},
		});
		// A forward read is bounded twice: by the host's I/O budget, then by the
		// renderer's resident-history budget. Reuse the unmounted suffix only when
		// the committed continuation still points into that same host response.
		const nextCursor = (updatedHistory ?? bounded.page).nextAfterEntryId;
		if (input.remainder && nextCursor && nextCursor !== input.page.nextAfterEntryId) {
			const offset = freshMessages.findIndex((message) => entryIdOf(message) === nextCursor);
			if (offset >= 0 && offset < freshMessages.length - 1) input.remainder.value = { cursor: nextCursor, revision: current.revision + 1, page: { ...input.page, messages: freshMessages.slice(offset + 1) } };
		}
		if (input.traceCapture) input.traceCapture.commit = describeHistoryPageCommit(current, base, updatedHistory?.messages ?? messages, updatedHistory ?? bounded.page);
		return true;
	},
);

function describeHistoryPageCommit(current: SessionMessageCacheEntry, before: ChatMessage[], after: ChatMessage[], page: { nextBefore?: number | null; nextBeforeEntryId?: string; nextAfterEntryId?: string }): HistoryPageCommitTrace {
	const previousEntryKeys = before.map(messageEntryKey);
	const retainedEntryKeys = after.map(messageEntryKey);
	const seen = new Set(previousEntryKeys);
	return { source: current.source, nextRevision: current.revision + 1, nextBefore: page.nextBefore, nextBeforeEntryId: page.nextBeforeEntryId, nextAfterEntryId: page.nextAfterEntryId, addedEntryKeys: [...new Set(retainedEntryKeys.filter((key) => !seen.has(key)))], previousEntryKeys, retainedEntryKeys };
}

/** Keep source order and reject duplicates both across and within page deliveries. */
function unseenHistoryMessages(incoming: readonly ChatMessage[], ...resident: (readonly ChatMessage[])[]): ChatMessage[] {
	const seen = new Set<string>();
	for (const rows of resident) for (const message of rows) seen.add(messageEntryKey(message));
	return incoming.filter((message) => {
		const key = messageEntryKey(message);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/**
 * 历史前缀是否仍与当前会话文件同代。
 *
 * 版本串：本机为 `mtime:代际:size`（兼容旧 `mtime:size`），远端为 `remote:<inode>:<mtime>:<size>`。普通追加会增大体积并允许续页；远端 inode 变化、体积缩小，或同体积 mtime 变化时必须丢弃旧前缀。
 */
export function isSameSessionFileGeneration(prefixVersion: string | undefined, flushVersion: string | undefined): boolean {
	if (!flushVersion) return true;
	if (!prefixVersion) return false;
	if (prefixVersion === flushVersion) return true;
	const prefixRemote = prefixVersion.startsWith("remote:");
	const flushRemote = flushVersion.startsWith("remote:");
	const readSize = (version: string): number | undefined => {
		const size = Number(version.slice(version.lastIndexOf(":") + 1));
		return Number.isFinite(size) ? size : undefined;
	};
	const prefixSize = readSize(prefixVersion);
	const flushSize = readSize(flushVersion);
	if (prefixSize === undefined || flushSize === undefined) return false;
	if (prefixRemote && flushRemote) {
		const parseRemoteVersion = (version: string): { identity?: string; modifiedAt?: string; size: number } | undefined => {
			const parts = version.split(":").slice(1);
			if (parts.length < 1 || parts.length > 3 || !parts.slice(0, -1).every((part) => /^\d+$/.test(part))) return undefined;
			const size = Number(parts.at(-1));
			if (!Number.isSafeInteger(size)) return undefined;
			if (parts.length === 1) return { size };
			if (parts.length === 2) return { identity: parts[0], size };
			return { identity: parts[0], modifiedAt: parts[1], size };
		};
		const prefix = parseRemoteVersion(prefixVersion);
		const flush = parseRemoteVersion(flushVersion);
		if (!prefix || !flush) return false;
		if (prefix.identity !== undefined && flush.identity !== undefined && prefix.identity !== flush.identity) return false;
		if (prefix.size === flush.size && prefix.modifiedAt !== undefined && flush.modifiedAt !== undefined && prefix.modifiedAt !== flush.modifiedAt) return false;
	}
	if (!prefixRemote && !flushRemote && prefixSize === flushSize) {
		// A stamped page can upgrade a legacy observation, never downgrade it.
		return flushVersion.replace(/:g[a-f0-9]{64}:/, ":") === prefixVersion;
	}
	// 普通追加允许继续；同体积重写拒绝。
	return flushSize >= prefixSize;
}

/**
 * 运行时窗口段更新时调和 disk 历史前缀（2026-08 激活分页）：
 * - 文件被重写（体积变小，见 isSameSessionFileGeneration）→ 前缀绝对下标空间失效，整段丢弃；
 * - 窗口右移与前缀尾部重叠 → 按 entryId 去重（重叠部分以运行时窗口段为权威）；
 * - slideOut（trim 窗口右移滑出的旧窗口头部轮次）→ 并入前缀尾部，避免锚点轮空洞。
 */
export function reconcileHistoryPrefix(history: SessionMessageCacheEntry["history"], segment: ChatMessage[], fileVersion?: string, slideOut?: ChatMessage[], lastObserved?: string): SessionMessageCacheEntry["history"] {
	if (!history && (!slideOut || slideOut.length === 0)) return undefined;
	// 文件被重写（编辑/删除/压缩/外部变更导致体积缩小）时前缀内容可能已失效：
	// 编辑落在窗口外时，全量 flush 只带尾部窗口段，若旧前缀（尤其无 version 的异常前缀）
	// 继续拼回去，用户会看到「编辑了不刷新，再编一条才看到」。普通追加不算重写。
	if (fileVersion && (!history?.version || incompatibleVersions(fileVersion, history.version, lastObserved))) {
		history = undefined;
	}
	// 独立历史窗口不能跨越未加载区间合入实时 slideOut。
	if (history?.nextAfterEntryId) return history;
	// The runtime segment wins over a slide, and a slide over an older prefix.
	const slideMessages = unseenHistoryMessages(slideOut ?? [], segment);
	const dropKeys = new Set([...segment.map(messageEntryKey), ...slideMessages.map(messageEntryKey)]);
	const rows = history?.messages ?? [];
	const at = rows.length - (history?.trailingCount ?? 0);
	const prefixMessages = rows.slice(0, at).filter((message) => !dropKeys.has(messageEntryKey(message)));
	const trailing = rows.slice(at).filter((message) => !dropKeys.has(messageEntryKey(message)));
	if (history?.trailingCount && trailing.length !== history.trailingCount) history = { ...history, trailingCount: trailing.length };
	const messages = [...prefixMessages, ...slideMessages, ...trailing];
	// 空页已经证明窗口前只有不投影的文件条目时，保留「已到头」游标；否则下次 flush
	// 丢掉空前缀，又会从窗口首条 entryId 反复请求同一空页。
	if (messages.length === 0) {
		if (history?.nextBefore === null && !history.nextBeforeEntryId) {
			return history.messages.length === 0 ? history : { ...history, messages: [] };
		}
		return undefined;
	}
	// 快照与前缀重叠只会减少驻留量，不应再按自动滑出轮的预算裁掉用户翻到的开头。
	if (history && !slideMessages.length) return messages.length === history.messages.length ? history : { ...history, messages };
	// 仅 slideOut 重建前缀时，用滑出轮最旧条目作为可恢复边界。
	const nextBeforeEntryId = history ? history.nextBeforeEntryId : entryIdOf(slideMessages.find(entryIdOf));
	return boundHistoryPrefix({
		nextBefore: history?.nextBefore ?? null,
		messages,
		nextBeforeEntryId,
		version: history?.version ?? fileVersion,
		recoveryBeforeEntryId: history?.recoveryBeforeEntryId,
		trailingCount: trailing.length,
	});
}

/**
 * 磁盘投影 → 运行时投影的消息 id 稳定化（2026-11 预热卡顿治理）。
 *
 * 同一条会话记录有两套投影 id：磁盘分页读（SessionHistoryReader，agentId 固定 "_viewer"）
 * 生成 `_viewer-history-<entryId>`；运行时全量 flush（AgentMessageProjector，agentId 为
 * 真实 agent）生成 `<agentId>-history-<entryId>`。会话静止时时间线读的是磁盘页，预热
 * （用户开始输入）启动 runtime 后首个全量 flush 会整体替换窗口段——若放任 id 前缀改写，
 * TurnRow 的 React key 逐条失配，可见轮次整体 remount（Markdown 重新解析 + 入场动画），
 * 布局跳动还会打断输入法合成（见 useTipTapComposerEditor 的 composition watchdog 注释），
 * 输入框焦点随之丢失。
 *
 * meta.entryId 跨投影稳定，是同一记录的权威身份：flush 到达时按 entryId 把窗口段 id
 * 重写回缓存里已有的显示 id，key 不变则轮次按内容复用，remount 消失。找不到映射
 * （新消息 / 缓存为空 / 无 entryId）时保留原 id；内容始终以运行时段为权威，只改身份
 * 不改内容。同 entryId 同时出现在前缀与窗口时以窗口 id 为准（与显示顺序一致）。
 */
export function stabilizeRuntimeMessageIds(current: SessionMessageCacheEntry | undefined, incoming: readonly ChatMessage[]): ChatMessage[] {
	if (!current || incoming.length === 0) return incoming as ChatMessage[];
	const idByEntryId = new Map<string, string>();
	for (const message of current.history?.messages ?? []) {
		const entryId = message.meta?.entryId;
		if (typeof entryId === "string" && entryId) idByEntryId.set(entryId, message.id);
	}
	for (const message of current.messages) {
		const entryId = message.meta?.entryId;
		if (typeof entryId === "string" && entryId) idByEntryId.set(entryId, message.id);
	}
	if (idByEntryId.size === 0) return incoming as ChatMessage[];
	let changed = false;
	const stabilized = incoming.map((message) => {
		const entryId = message.meta?.entryId;
		const stableId = typeof entryId === "string" ? idByEntryId.get(entryId) : undefined;
		if (stableId === undefined || stableId === message.id) return message;
		changed = true;
		return { ...message, id: stableId };
	});
	return changed ? stabilized : (incoming as ChatMessage[]);
}

/**
 * disk → runtime 交接：把「激活前时间线正在显示的磁盘页」转成 history 前缀。
 *
 * 为什么必须显式转（2026-10-21 用户诊断包）：会话停着时时间线读的是磁盘页
 * （source="disk"，历史就在 messages 里，没有 history 字段）。发送新消息触发 runtime
 * 恢复后，主进程按「激活分页」只下发尾部窗口段，全量 flush 分支只拿 current.history
 * 调和前缀——disk 条目没有这个字段，窗口段就整段替换掉磁盘历史，分页游标（page.nextBefore）
 * 同时丢失，表现为「历史全部消失、上滑没有加载入口」，只能等本轮结束后的下一次读盘才回来。
 * 首个 flush 若是 0 条空窗口（后台历史还没读出来 / 读取失败，日志里的
 * "Agent recent history file load failed"），画面更会直接变成空会话。
 *
 * 版本守卫：version 取磁盘页的 indexVersion（本机 `mtime:size`，远端 `remote:<inode>:<mtime>:<size>`）。普通追加
 * 不算重写；版本可识别时压缩/替换的旧前缀会整段丢弃——宁缺勿串。磁盘页没有版本时不冒险保留。
 */
export function historyPrefixFromDiskPage(current: SessionMessageCacheEntry | undefined, isPending?: (message: ChatMessage) => boolean): SessionMessageCacheEntry["history"] | undefined {
	if (!current || current.source !== "disk" || current.messages.length === 0) return undefined;
	const version = current.page?.indexVersion;
	if (!version) return undefined;
	return {
		messages: isPending ? current.messages.filter((message) => !isPending(message)) : current.messages,
		// 磁盘页到顶（null）就是到顶；否则沿用它的续页游标，上滑还能继续往更早翻。
		nextBefore: current.page?.nextBefore ?? null,
		...(current.page?.nextBeforeEntryId ? { nextBeforeEntryId: current.page.nextBeforeEntryId } : {}),
		...(current.page?.nextAfterEntryId ? { nextAfterEntryId: current.page.nextAfterEntryId } : {}),
		version,
	};
}

/**
 * disk 轮次页 prepend（runtime 窗口会话的「加载更多对话」）。
 * 守卫：来源/revision/游标连续；版本漂移（压缩）时旧前缀整段作废、以新页为最新前缀起点。
 */
export const prependSessionHistoryPageAtom = atom(
	null,
	(
		get,
		set,
		input: {
			sessionId: string;
			expectedRevision: number;
			readVersions?: ReadonlySet<string>;
			replace?: boolean;
			isolate?: boolean;
			latest?: boolean;
			targetEntryId?: string;
			visibleMessageIds?: readonly string[];
			/** Continuation cursor; undefined denotes the first history page. */
			before?: number | null;
			page: SessionMessagePage;
		},
	) => {
		const current = get(sessionMessagesCacheAtom)[input.sessionId];
		if (input.page.anchorLost) return false;
		if (input.replace && current && current.source === "disk" && current.revision === input.expectedRevision) {
			const bounded = boundHistoryWindow(input.page.messages, input.page, "newer", input.targetEntryId);
			set(sessionMessagesCacheAtom, {
				...get(sessionMessagesCacheAtom),
				[input.sessionId]: { ...current, ...bounded, rejectedPageVersion: undefined, bytes: undefined, revision: current.revision + 1, updatedAt: Date.now(), outlineRevision: allocateSessionMessageOutlineRevision(), outlineLastUserIndex: findLastUserMessageIndex(bounded.messages) },
			});
			return true;
		}
		if (!current || current.source !== "runtime" || !acceptsHistoryPage(current, input.expectedRevision)) {
			return false;
		}
		if (input.isolate && (!input.replace || !input.page.messages.length || !input.page.indexVersion)) return false;
		const revalidate = input.latest && input.isolate && current.history?.isolated;
		if (revalidate) {
			const runtime = get(sessionRuntimeByIdAtom)[input.sessionId];
			const boundary = current.historyBoundary;
			if (!runtime?.agentId || runtime.agentId !== boundary?.agentId || runtime.runtimeGeneration !== boundary.generation) return false;
		}
		// acceptsHistoryPage proves continuity of the same window and binding.
		// Only an explicit return to latest may cross a flush, and only if the
		// current overlap still agrees with the disk response.
		if (input.isolate && current.revision !== input.expectedRevision && !(revalidate && matchesRecoveredTail({ messages: input.page.messages, version: input.page.indexVersion, nextBefore: input.page.nextBefore, nextAfterEntryId: input.page.nextAfterEntryId }, current.messages, current.historyBoundary?.runtimeVersion)))
			return false;
		const isolated = input.isolate || current.history?.isolated;
		if (!input.replace && current.history && current.history.nextBefore !== input.before) return false;
		// 数值游标与读取方同源：文件位置优先；没有会话文件的 ACP 使用数组窗口下标。
		if (!current.history && input.before !== undefined && input.before !== (current.windowStartFilePos ?? current.windowStart)) return false;

		const observed = observedPageVersion(current, input);
		const stalePrefix = conflictsWithHistory(current, observed);
		if (stalePrefix && current.revision !== input.expectedRevision && !revalidate) return false;
		// A detached history hides the runtime tail. Deduplication against that hidden
		// tail would remove the jump target and could publish an empty page.
		if (!isolated && input.replace && input.targetEntryId && current.messages.some((message) => entryIdOf(message) === input.targetEntryId)) {
			const history = stalePrefix || current.history?.nextAfterEntryId ? undefined : current.history;
			if (history !== current.history) releaseSessionOutlineProjection(input.sessionId);
			// Navigation supersedes queued reads even if the visible prefix survives.
			set(sessionMessagesCacheAtom, {
				...get(sessionMessagesCacheAtom),
				[input.sessionId]: { ...current, ...advancePage(current, observed), history, bytes: undefined, updatedAt: Date.now(), outlineRevision: allocateSessionMessageOutlineRevision(), outlineLastUserIndex: findLastUserMessageIndex(current.messages) },
			});
			return true;
		}

		const baseMessages = stalePrefix || input.replace ? [] : (current.history?.messages ?? []);
		const split = splitLiveOverlap(input.page.messages, isolated ? [] : current.messages);
		const detached = input.replace && input.page.nextAfterEntryId;
		const freshMessages = unseenHistoryMessages(detached ? input.page.messages : split.messages, baseMessages);
		// 续读更早历史必须保留请求页的起点；仅定位替换从目标行向后取窗。
		// 滚动时从接缝一侧取连续页，避免超大来页切断仍在屏幕上的历史。
		const overlap = baseMessages.length && input.visibleMessageIds?.length ? input.visibleMessageIds : undefined;
		const incoming = boundHistoryWindow(freshMessages, input.page, input.replace || overlap ? "newer" : "older", input.targetEntryId, baseMessages.length > 0, input.replace ? 18 : Infinity);
		// 来页自身已被截短时，旧缓存和它之间存在缺口。不要拼成一段连续历史；
		// 否则更新端游标会指向旧缓存末尾，跳过尚未显示的那批消息。
		const cut = incoming.messages.length < freshMessages.length;
		const merged = cut && !overlap ? incoming.messages : [...incoming.messages, ...baseMessages];
		const window = boundHistoryWindow(
			merged,
			{
				total: input.page.total,
				nextBefore: incoming.page.nextBefore,
				nextBeforeEntryId: incoming.page.nextBeforeEntryId,
				nextAfterEntryId: input.replace || stalePrefix || (cut && !overlap) ? incoming.page.nextAfterEntryId : current.history?.nextAfterEntryId,
				indexVersion: input.page.indexVersion ?? current.history?.version,
			},
			input.replace ? "newer" : "older",
			input.replace ? input.targetEntryId : undefined,
			false,
			input.replace ? 18 : Infinity,
			overlap ? { visibleMessageIds: overlap, split: incoming.messages.length } : undefined,
		);
		const trailingCount = input.replace ? split.trailingCount : baseMessages.length ? current.history?.trailingCount : split.trailingCount;
		const bounded = {
			messages: window.messages,
			...(isolated ? { isolated: true, latestPending: input.replace ? false : current.history?.latestPending } : {}),
			...(trailingCount && !window.page.nextAfterEntryId ? { trailingCount: Math.min(trailingCount, window.messages.length) } : {}),
			nextBefore: window.page.nextBefore,
			nextBeforeEntryId: window.page.nextBeforeEntryId,
			nextAfterEntryId: window.page.nextAfterEntryId,
			version: window.page.indexVersion,
		};
		// Recovery can complete in either order: the full runtime window may
		// already be waiting when the independent latest read arrives.
		const runtimeVersion = current.historyBoundary?.runtimeVersion;
		const rejoin = isolated && input.replace && matchesRecoveredTail(bounded, current.messages, runtimeVersion);
		const recovered = rejoin ? reconcileHistoryPrefix({ ...bounded, isolated: false, latestPending: false }, current.messages, runtimeVersion) : bounded;
		const displaced = input.isolate && !current.history?.isolated && runtimeVersion !== bounded.version ? runtimeVersion : undefined;
		releaseSessionOutlineProjection(input.sessionId);

		set(sessionMessagesCacheAtom, {
			...get(sessionMessagesCacheAtom),
			[input.sessionId]: {
				...current,
				...advancePage(current, observed, displaced),
				bytes: undefined,
				// 即使第一页只有隐藏的 system 条目（投影后为空），也要保存 nextBefore:null，
				// 否则窗口首条 entryId 在下一次渲染时仍会误报「还有更早历史」。
				history: recovered,
				updatedAt: Date.now(),
				outlineRevision: allocateSessionMessageOutlineRevision(),
				outlineLastUserIndex: current.outlineLastUserIndex ?? findLastUserMessageIndex(current.messages),
			},
		});
		return true;
	},
);
/**
 * 回底清理临时历史（2026-11 轮次模型）：贴底稳定后把 runtime 会话翻过的历史前缀清掉，
 * 只保留运行时窗口段 —— atom 数据回到「最近 9 轮窗口」（DOM 3 / atom 9 / main 12 模型）；
 * 再次上翻走「atom → 主进程缓存 → 文件」三级递进重新拉取。
 * 仅窗口已有消息的 runtime 缓存生效；预热空窗口的历史是唯一内容，不能回收。disk 来源不清。
 */
export const clearSessionHistoryAtom = atom(null, (get, set, sessionId: string) => {
	const current = get(sessionMessagesCacheAtom)[sessionId];
	if (!current || current.source !== "runtime" || !current.history || current.history.isolated || current.messages.length === 0) return false;
	// 无可见历史消息的空前缀只作「文件头已确认」标记，回底不能清掉它。
	if (current.history.messages.length === 0 && current.history.nextBefore === null && !current.history.nextBeforeEntryId && !current.history.nextAfterEntryId) return false;
	releaseSessionOutlineProjection(sessionId);
	set(sessionMessagesCacheAtom, {
		...get(sessionMessagesCacheAtom),
		[sessionId]: {
			...current,
			...advancePage(current),
			bytes: undefined,
			history: undefined,
			updatedAt: Date.now(),
			outlineRevision: allocateSessionMessageOutlineRevision(),
			outlineLastUserIndex: current.outlineLastUserIndex ?? findLastUserMessageIndex(current.messages),
		},
	});
	return true;
});
