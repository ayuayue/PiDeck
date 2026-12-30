import { flushSync } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { readSessionFirstScreenPage } from "../../../components/session/sessionSubagentTranscript";
import { HISTORY_FORWARD_SCROLL_TURN_PAGE_SIZE, resolveEarlierHistoryCursor, resolveHistoryPageSize, resolvePageWindowGrowth } from "../../../components/session/timeline/historyPagePolicy";
import { TIMELINE_WINDOW_EXPAND_STEP } from "../../../components/session/timeline/turnRenderWindow";
import type { ChatMessage, SessionMessagePage } from "../../../../../shared/types";
import type { SessionLoadState, SessionMessageCacheEntry } from "../../../atoms";
import type { TranslationKey } from "../../../i18n";
import { sessionHistoryUnavailableState } from "../../../utils/sessionHistoryAvailability";
import { sessionDiskPageCursor } from "../../../utils/sessionDiskPageCursor";
import { historyPageLead } from "../../timeline/autoExpandThreshold";
import { planLoadMorePinSteps, shouldApplyDelayedHistoryResult } from "../../timeline/scrollHistoryPolicy";
import { beginHistoryPageTrace, type HistoryPageCommitTrace } from "./historyPageTrace";
import type { PageFailure } from "./sessionTimelineControllerContract";
import { readHistoryViewportMessageIds } from "./timelineSurfacePolicy";
/** 顶部插入锚点（数据翻页 / turn 窗口展开共用）：主 hook 的消费 effect 读它补位移。 */
export type TimelinePrependAnchor = {
	height: number;
	top: number;
	/** 发起请求时的历史浏览代数：回底/切会话后到达的响应不得恢复旧锚点。 */
	generation: number;
};
export type TaggedTimelinePrependAnchor = { ownerKey: string; value: TimelinePrependAnchor | { direction: "older" | "newer"; generation: number } };

/**
 * 历史窗口加载与分页所需的域外能力。
 *
 * 侧效与 IPC 一律从主 hook 注入，子 hook 不直接抓 atom / desktopApi：`useSessionTimelineController`
 * 是「滚动所有权 + 分页 + 跳转」的单一装配点，注入让依赖面在签名上可见，也让模块本身保持无状态可测。
 */
export interface TimelineHistoryPagingPorts {
	getRevision: (sessionId: string) => number | undefined;
	readRecordMessagePage: (sessionId: string, before?: number, pageSize?: number, options?: { beforeEntryId?: string; includeBeforeEntry?: boolean; afterEntryId?: string; deferPlainToolBodies?: boolean }) => Promise<SessionMessagePage>;
	startDshHost: () => Promise<boolean>;
	setLoadState: (input: { sessionId: string; state: SessionLoadState }) => void;
	cacheMessages: (input: { sessionId: string; messages: ChatMessage[]; source: "disk"; expectedRevision: number; page: SessionMessageCacheEntry["page"]; force?: boolean }) => void;
	prependMessagePage: (input: { sessionId: string; before: number; scrolling?: boolean; visibleMessageIds?: readonly string[]; expectedRevision: number; page: SessionMessagePage; traceCapture?: { commit?: HistoryPageCommitTrace } }) => boolean;
	appendMessagePage: (input: {
		sessionId: string;
		afterEntryId: string;
		scrolling?: boolean;
		visibleMessageIds?: readonly string[];
		expectedRevision: number;
		page: SessionMessagePage;
		traceCapture?: { commit?: HistoryPageCommitTrace };
		remainder?: { value?: { cursor: string; revision: number; page: SessionMessagePage } };
	}) => boolean;
	prependHistoryPage: (input: { sessionId: string; expectedRevision: number; replace?: boolean; visibleMessageIds?: readonly string[]; before?: number | null; page: SessionMessagePage }) => boolean;
	clearHistory: (sessionId: string) => boolean;
	translate: (key: TranslationKey) => string;
}

export interface TimelineHistoryPagingOptions {
	sessionId: string | undefined;
	controllerEnabled: boolean;
	messages: ChatMessage[];
	combinedMessages: ChatMessage[];
	runtimeHistory: SessionMessageCacheEntry["history"];
	cachedEntry: SessionMessageCacheEntry | undefined;
	parentSessionPath: string | undefined;
	timelineRef: RefObject<HTMLElement | null>;
	ownerKey: string;
	ownerKeyRef: RefObject<string>;
	autoScroll: boolean;
	autoScrollRef: RefObject<boolean>;
	historyBrowseGenerationRef: RefObject<number>;
	forwardIntentRef: RefObject<{ ownerKey: string; generation: number; until: number } | null>;
	loadMoreAnchorRef: RefObject<TaggedTimelinePrependAnchor | undefined>;
	windowExpandableRef: RefObject<boolean>;
	escapeAutoScroll: () => void;
	captureBrowsePin: (freeze: boolean, older?: { request: object; phase: "begin" | "apply" | "finish" }, direction?: "newer") => void;
	expandWindowBatched: (turns?: number) => void;
	allocateLoadSequence: () => number;
	trackLatestLoad: (sessionId: string, sequence: number) => void;
	getLatestLoad: (sessionId: string) => number | undefined;
	/** 视口是否贴底；由主 hook 传入，避免子 hook 复制滚动判定。 */
	isTimelineAtBottom: (scrollTop: number, scrollHeight: number, clientHeight: number) => boolean;
	ports: TimelineHistoryPagingPorts;
}

export interface TimelineHistoryPagingState {
	diskPage: SessionMessageCacheEntry["page"] | undefined;
	earlierHistoryCursor: ReturnType<typeof resolveEarlierHistoryCursor>;
	historyHasMore: boolean;
	hasEarlierPages: boolean;
	hasNewerPages: boolean;
	visibleMessages: ChatMessage[];
	isLoadingMessagePage: boolean;
	setIsLoadingMessagePage: (loading: boolean) => void;
	loadMoreError: PageFailure | null;
	setLoadMoreError: (error: PageFailure | null) => void;
	loadMoreMessages: (source?: "scroll" | "button" | "backfill", pilot?: boolean, readVisibleMessageIds?: () => readonly string[], onApplied?: () => void) => void;
	loadNewerMessages: (source?: "button" | "scroll" | "pilot", readVisibleMessageIds?: () => readonly string[], onApplied?: () => void) => void;
	noteLegacyScrollDirection: (direction: "older" | "newer") => void;
	notePilotScrollDirection: (direction?: "older" | "newer") => void;
	isPagePending: () => boolean;
	warmOlderPage: () => void;
	checkForwardBoundary: (early: boolean) => void;
	returnToLatest: (pilot?: boolean) => void;
	reloadFromDisk: () => Promise<void>;
	startDshHostAndReload: () => Promise<boolean>;
}
/** 会话历史翻页、回到最新一页及贴底后的历史释放。 */
export function useTimelineHistoryPaging(options: TimelineHistoryPagingOptions): TimelineHistoryPagingState {
	const {
		sessionId,
		controllerEnabled,
		messages,
		combinedMessages,
		runtimeHistory,
		cachedEntry,
		parentSessionPath,
		timelineRef,
		ownerKey,
		ownerKeyRef,
		autoScroll,
		autoScrollRef,
		historyBrowseGenerationRef,
		forwardIntentRef,
		loadMoreAnchorRef,
		windowExpandableRef,
		escapeAutoScroll,
		captureBrowsePin,
		expandWindowBatched,
		allocateLoadSequence,
		trackLatestLoad,
		getLatestLoad,
		isTimelineAtBottom,
		ports,
	} = options;
	const { readRecordMessagePage, startDshHost, setLoadState, cacheMessages, prependMessagePage, appendMessagePage, prependHistoryPage, clearHistory, translate: t } = ports;
	const reloadFromDisk = useCallback(async () => {
		if (!sessionId) return;
		const sequence = allocateLoadSequence();
		trackLatestLoad(sessionId, sequence);
		setLoadState({ sessionId, state: { status: "loading" } });
		try {
			const page = await readSessionFirstScreenPage((id, before, pageSize) => readRecordMessagePage(id, before, pageSize), sessionId, parentSessionPath);
			if (getLatestLoad(sessionId) !== sequence) return;
			// 与首屏同源：手动停止态下重试仍不会成功，保持专态
			//（否则「重试」会把错误态洗成空会话，又回到用户看到的错误方向）。
			const unavailable = sessionHistoryUnavailableState(page);
			if (unavailable) {
				setLoadState({ sessionId, state: unavailable });
				return;
			}
			cacheMessages({
				sessionId,
				messages: page.messages,
				source: "disk",
				expectedRevision: 0,
				page: sessionDiskPageCursor(page),
				force: true,
			});
			setLoadState({ sessionId, state: { status: "ready" } });
		} catch (error: unknown) {
			if (getLatestLoad(sessionId) !== sequence) return;
			setLoadState({
				sessionId,
				state: {
					status: "error",
					error: error instanceof Error ? error.message : String(error),
				},
			});
			throw error;
		}
	}, [allocateLoadSequence, cacheMessages, getLatestLoad, parentSessionPath, readRecordMessagePage, sessionId, setLoadState, trackLatestLoad]);

	/**
	 * DSH host 被手动停止时的恢复入口（时间线专态的「启动 host 并重试」）。
	 *
	 * 为什么不能只重试读盘：手动停止态不会自愈——预热 / 按需兜底 / 崩溃重启 /
	 * runtime 安装恢复全被 isManualStopped 门控拒掉（见 dshManualStop），只有用户
	 * 显式 startDshHost（主进程清标记后 boot）才能恢复。所以先启动、再重载。
	 */
	const startDshHostAndReload = useCallback(async () => {
		// 启动失败不抛：保持专态等用户再点（真正原因会由后续读盘的错误态/日志暴露）。
		const started = await startDshHost().catch(() => false);
		if (!started) return false;
		// reloadFromDisk 失败会自行写 error 态并 rethrow，这里不重复上报。
		await reloadFromDisk().catch(() => undefined);
		return true;
	}, [reloadFromDisk, startDshHost]);

	const diskPage = controllerEnabled && cachedEntry?.source === "disk" ? cachedEntry.page : undefined;
	// 窗口前还有历史可加载：判断与「这次点击真能推进一页」必须同源，否则按钮变成死按钮
	// （2026-12 真机：已经是第一条消息了按钮还在，点了无任何变化）。旧写法两份实现：
	// 可见性看 `nextBefore !== null` / `windowStart > 0`，请求侧拿不到锚点就静默 return。
	// 现在统一走 resolveEarlierHistoryCursor：拿不到游标 = 没更早历史 = 不显示按钮。
	// 两个曾经的坑写在那个函数里（缓存页把文件头回成 nextBefore: 0、无文件会话只剩 windowStart>0）。
	const earlierHistoryCursor = useMemo(
		() =>
			controllerEnabled
				? resolveEarlierHistoryCursor({
						runtimeHistory,
						windowMessages: messages,
						windowStartFilePos: cachedEntry?.windowStartFilePos,
						// ACP 没有会话文件、消息也不带 entryId：窗口起点就是分页游标
						windowStart: cachedEntry?.windowStart,
					})
				: null,
		[controllerEnabled, runtimeHistory, messages, cachedEntry?.windowStartFilePos, cachedEntry?.windowStart],
	);
	const historyHasMore = controllerEnabled && cachedEntry?.source === "runtime" ? earlierHistoryCursor !== null : false;
	// disk 页与窗口页的统一口径：游标必须是 >0 的实下标（0 = 文件头，不是「还有」。）
	const hasEarlierPages = diskPage ? typeof diskPage.nextBefore === "number" && diskPage.nextBefore > 0 : historyHasMore;
	const newerEntryId = diskPage?.nextAfterEntryId ?? runtimeHistory?.nextAfterEntryId;
	// 消息和游标来自同一份缓存快照。
	const visibleMessages = combinedMessages;
	const [isLoadingMessagePage, setIsLoadingMessagePage] = useState(false);
	const [loadMoreError, setLoadMoreError] = useState<PageFailure | null>(null);

	const pendingPage = useRef<{ current: () => boolean; direction: PageFailure["direction"]; pilot: boolean; cancelOnLegacyReverse: boolean; cancel: () => void }>(undefined);
	const isPagePending = useCallback(() => pendingPage.current?.current() === true, []);
	// 翻页只对发起它的会话和浏览操作有效。迟到的结果也不能覆盖新操作的错误或加载状态。
	const beginPage = useCallback(
		(id: string, direction: PageFailure["direction"], scrolling = false, pilot = false, cancelOnLegacyReverse = scrolling && !pilot) => {
			const generation = historyBrowseGenerationRef.current;
			const sequence = allocateLoadSequence();
			trackLatestLoad(id, sequence);
			setLoadMoreError(null);
			let canceled = false;
			const current = () => !canceled && getLatestLoad(id) === sequence && ownerKeyRef.current === ownerKey && historyBrowseGenerationRef.current === generation;
			const show = () => {
				if (pendingPage.current?.current === current && current()) setIsLoadingMessagePage(true);
			};
			const timer = scrolling ? window.setTimeout(show, 160) : undefined;
			const finish = () => {
				if (timer !== undefined) window.clearTimeout(timer);
				if (pendingPage.current?.current === current) pendingPage.current = undefined;
				if (getLatestLoad(id) === sequence && ownerKeyRef.current === ownerKey) setIsLoadingMessagePage(false);
			};
			const cancel = () => {
				canceled = true;
				finish();
			};
			// 缓存命中不闪加载条；同步锁为未提交的请求去重。
			pendingPage.current = { current, direction, pilot, cancelOnLegacyReverse, cancel };
			if (!scrolling) show();
			const fail = (error: unknown) => {
				if (!current()) return;
				if (direction === "older") loadMoreAnchorRef.current = undefined;
				setLoadMoreError({ direction, reason: error instanceof Error ? error.message : String(error) });
			};
			return { generation, current, finish, fail };
		},
		[allocateLoadSequence, getLatestLoad, loadMoreAnchorRef, historyBrowseGenerationRef, ownerKey, ownerKeyRef, trackLatestLoad],
	);

	const noteLegacyScrollDirection = useCallback((direction: "older" | "newer") => {
		const active = pendingPage.current;
		if (active?.cancelOnLegacyReverse && active.direction !== direction && active.current()) active.cancel();
	}, []);

	const notePilotScrollDirection = useCallback((direction?: "older" | "newer") => {
		const active = pendingPage.current;
		if (active?.pilot && active.direction !== direction && active.current()) active.cancel();
	}, []);

	// Prefetch is data-only; the edge still owns the page request and the commit.
	const warmedOlder = useRef<{ owner: string; generation: number; revision: number; before: number; entryId?: string; page: Promise<SessionMessagePage> }>(undefined);
	const readOlderDiskScrollPage = useCallback(
		(id: string, before: number, entryId: string | undefined, revision: number) => {
			const generation = historyBrowseGenerationRef.current;
			const current = warmedOlder.current;
			if (current?.owner === ownerKey && current.generation === generation && current.revision === revision && current.before === before && current.entryId === entryId) return current.page;
			const page = readRecordMessagePage(id, before, resolveHistoryPageSize("scroll"), entryId === undefined ? undefined : { beforeEntryId: entryId });
			warmedOlder.current = { owner: ownerKey, generation, revision, before, entryId, page };
			void page.catch(() => {
				if (warmedOlder.current?.page === page) warmedOlder.current = undefined;
			});
			return page;
		},
		[historyBrowseGenerationRef, ownerKey, readRecordMessagePage],
	);
	const warmOlderPage = useCallback(() => {
		const revision = cachedEntry?.revision;
		const before = diskPage?.nextBefore;
		if (!sessionId || ownerKeyRef.current !== ownerKey || !hasEarlierPages || isPagePending() || revision === undefined || typeof before !== "number" || ports.getRevision(sessionId) !== revision) return;
		void readOlderDiskScrollPage(sessionId, before, diskPage?.nextBeforeEntryId, revision);
	}, [cachedEntry?.revision, diskPage, hasEarlierPages, isPagePending, ownerKey, ownerKeyRef, ports.getRevision, readOlderDiskScrollPage, sessionId]);

	const loadMoreMessages = useCallback(
		(source: "scroll" | "button" | "backfill" = "scroll", pilot = false, readVisibleMessageIds?: () => readonly string[], onApplied?: () => void) => {
			if (!sessionId || isPagePending() || !hasEarlierPages) return;
			const before = diskPage ? diskPage.nextBefore : earlierHistoryCursor?.before;
			const beforeEntryId = diskPage ? diskPage.nextBeforeEntryId : earlierHistoryCursor?.beforeEntryId;
			if (ownerKeyRef.current !== ownerKey) return;
			const expectedRevision = cachedEntry?.revision ?? 0;
			// 连续手势可能早于 React 提交拿到上一页闭包。等新快照接管，不重复读旧游标。
			if (source === "scroll" && ports.getRevision(sessionId) !== expectedRevision) return;
			const pageSize = resolveHistoryPageSize(source);
			const requestOwnerKey = ownerKey;
			const timeline = timelineRef.current;
			// 前置动作的顺序是承重结构，写在 planLoadMorePinSteps 里并由单测钉住：
			// captureBrowsePin 在 autoScrollRef 为真时直接 return（贴底态一直是真），所以必须
			// 先脱离跟随再抓钉行，否则贴底点按钮一个钉行都抓不到。
			for (const step of planLoadMorePinSteps(source)) {
				if (step === "escapeFollow") escapeAutoScroll();
				else if (!pilot) captureBrowsePin(true);
			}
			// 手动加载沿用按钮点击位置；滚动加载只在提交时设置补偿。
			if (source !== "scroll" && timeline && ownerKeyRef.current === requestOwnerKey) {
				loadMoreAnchorRef.current = {
					ownerKey: requestOwnerKey,
					value: {
						height: timeline.scrollHeight,
						top: timeline.scrollTop,
						generation: historyBrowseGenerationRef.current,
					},
				};
			}
			const request = beginPage(sessionId, "older", source === "scroll", pilot);
			if (!pilot && source === "scroll") captureBrowsePin(false, { request, phase: "begin" });
			const pageOptions = pilot ? { beforeEntryId, deferPlainToolBodies: true } : beforeEntryId === undefined && diskPage ? undefined : { beforeEntryId };
			const trace = diskPage && typeof before === "number" ? beginHistoryPageTrace({ direction: "older", cursor: beforeEntryId ?? before, beforeOffset: before, revision: expectedRevision, ownerKey: requestOwnerKey }) : undefined;
			const traceCapture: { commit?: HistoryPageCommitTrace } | undefined = trace ? {} : undefined;
			const page = source === "scroll" && !pilot && diskPage && typeof before === "number" ? readOlderDiskScrollPage(sessionId, before, beforeEntryId, expectedRevision) : readRecordMessagePage(sessionId, before ?? undefined, pageSize, pageOptions);
			if (warmedOlder.current?.page === page) warmedOlder.current = undefined;
			void page
				.then((page) => {
					trace?.("returned");
					if (!request.current()) return;
					if (sessionHistoryUnavailableState(page)) {
						request.fail(t("timeline.dshHostStopped"));
						return;
					}
					// 只给确实提交的页面补偿，拒绝的写入不能留下一枚偏移后的钉行。
					trace?.("committing");
					const applied = flushSync(() => {
						const accepted = diskPage
							? typeof before === "number" && prependMessagePage({ sessionId, before, scrolling: source === "scroll", visibleMessageIds: source === "scroll" ? (readVisibleMessageIds?.() ?? readHistoryViewportMessageIds(timelineRef.current)) : undefined, expectedRevision, page, traceCapture })
							: prependHistoryPage({ sessionId, before, expectedRevision, visibleMessageIds: source === "scroll" ? readVisibleMessageIds?.() : undefined, page });
						if (!pilot && accepted && source === "scroll") {
							captureBrowsePin(true, { request, phase: "apply" });
							loadMoreAnchorRef.current = { ownerKey: requestOwnerKey, value: { direction: "older", generation: request.generation } };
						}
						return accepted;
					});
					if (!applied) {
						loadMoreAnchorRef.current = undefined;
						const revisionMoved = ports.getRevision(sessionId) !== expectedRevision;
						if (source === "scroll" && revisionMoved) return;
						request.fail(revisionMoved ? t("timeline.loadMoreRetryable") : t("timeline.loadMoreFailed"));
						return;
					}
					trace?.("applied", traceCapture?.commit);
					if (pilot) onApplied?.();
					// 已提交的磁盘页直接渲染完整窗口；再排扩窗帧会重复钉住旧位置并重绘。
					if (pilot || (source === "scroll" && !windowExpandableRef.current)) return;
					if (!shouldApplyDelayedHistoryResult({ following: autoScrollRef.current, generationAtRequest: request.generation, currentGeneration: historyBrowseGenerationRef.current, explicit: source !== "scroll" })) return;
					const growth = resolvePageWindowGrowth(page.messages, pageSize);
					if (growth > 0) expandWindowBatched(growth);
					else if (page.messages.length === 0 && windowExpandableRef.current) expandWindowBatched(TIMELINE_WINDOW_EXPAND_STEP);
				})
				.catch(request.fail)
				.finally(() => {
					if (!pilot && source === "scroll") captureBrowsePin(false, { request, phase: "finish" });
					request.finish();
				});
		},
		[
			beginPage,
			autoScrollRef,
			ports.getRevision,
			cachedEntry?.revision,
			captureBrowsePin,
			diskPage,
			earlierHistoryCursor,
			escapeAutoScroll,
			expandWindowBatched,
			hasEarlierPages,
			historyBrowseGenerationRef,
			isPagePending,
			loadMoreAnchorRef,
			ownerKey,
			ownerKeyRef,
			prependHistoryPage,
			prependMessagePage,
			readOlderDiskScrollPage,
			readRecordMessagePage,
			sessionId,
			t,
			timelineRef,
			windowExpandableRef,
		],
	);

	const warmedNewer = useRef(new Map<string, { ownerKey: string; revision: number; page: Promise<SessionMessagePage> }>());
	const getNewerPage = useCallback(
		(id: string, cursor: string, revision: number) => {
			const cache = warmedNewer.current;
			for (const [key, value] of cache) {
				if (value.ownerKey !== ownerKey || value.revision !== revision) cache.delete(key);
			}
			const warm = cache.get(cursor);
			if (warm) return warm.page;

			const startPage = (nextCursor: string): Promise<SessionMessagePage> => {
				const page = readRecordMessagePage(id, undefined, HISTORY_FORWARD_SCROLL_TURN_PAGE_SIZE, { afterEntryId: nextCursor });
				cache.set(nextCursor, { ownerKey, revision, page });
				void page.then(
					(result) => {
						if (cache.get(nextCursor)?.page !== page) return;
						if (ownerKeyRef.current !== ownerKey || ports.getRevision(id) !== revision) {
							cache.delete(nextCursor);
							return;
						}
						if (sessionHistoryUnavailableState(result) || result.nextAfterEntryId === nextCursor) {
							cache.delete(nextCursor);
							return;
						}
						// Keep a bounded look-ahead so a dense tool session does not
						// reach the edge while the next page is still being read/painted.
						if (cache.size < 2 && result.nextAfterEntryId && !cache.has(result.nextAfterEntryId)) {
							startPage(result.nextAfterEntryId);
						}
					},
					() => {
						if (cache.get(nextCursor)?.page === page) cache.delete(nextCursor);
					},
				);
				return page;
			};
			return startPage(cursor);
		},
		[ownerKey, ownerKeyRef, ports.getRevision, readRecordMessagePage],
	);
	useEffect(() => {
		return () => {
			warmedNewer.current.clear();
		};
	}, [ownerKey]);
	const warmNewerPage = useCallback(() => {
		if (!sessionId || !newerEntryId || cachedEntry?.revision === undefined || ports.getRevision(sessionId) !== cachedEntry.revision) return undefined;
		return getNewerPage(sessionId, newerEntryId, cachedEntry.revision);
	}, [cachedEntry?.revision, getNewerPage, newerEntryId, ports.getRevision, sessionId]);
	const loadNewerMessages = useCallback(
		(source: "button" | "scroll" | "pilot" = "button", readVisibleMessageIds?: () => readonly string[], onApplied?: () => void) => {
			if (!sessionId || !newerEntryId || isPagePending()) return;
			if (ports.getRevision(sessionId) !== cachedEntry?.revision) return;
			const pilot = source === "pilot";
			// Keep the delayed indicator, but a wheel event cannot revoke an explicit button request.
			const request = beginPage(sessionId, "newer", true, pilot, source === "scroll");
			const { generation } = request;
			const expectedRevision = cachedEntry?.revision ?? 0;

			const trace = beginHistoryPageTrace({ direction: "newer", cursor: newerEntryId, revision: expectedRevision, ownerKey });
			const traceCapture: { commit?: HistoryPageCommitTrace } | undefined = trace ? {} : undefined;
			const read = pilot === true ? readRecordMessagePage(sessionId, undefined, HISTORY_FORWARD_SCROLL_TURN_PAGE_SIZE, { afterEntryId: newerEntryId, deferPlainToolBodies: true }) : getNewerPage(sessionId, newerEntryId, expectedRevision);
			void read
				.then((page) => {
					trace?.("returned");
					if (!request.current()) return;
					if (sessionHistoryUnavailableState(page) || page.nextAfterEntryId === newerEntryId) {
						request.fail(t("timeline.loadMoreFailed"));
						return;
					}
					const previousAnchor = loadMoreAnchorRef.current;
					if (page.messages.length > 0) {
						escapeAutoScroll();
						if (pilot !== true) {
							captureBrowsePin(true, undefined, "newer");
							loadMoreAnchorRef.current = { ownerKey, value: { direction: "newer", generation } };
						}
					}
					const remainder: { value?: { cursor: string; revision: number; page: SessionMessagePage } } = {};
					trace?.("committing");
					if (!flushSync(() => appendMessagePage({ sessionId, scrolling: true, visibleMessageIds: readVisibleMessageIds?.() ?? (diskPage ? readHistoryViewportMessageIds(timelineRef.current) : undefined), afterEntryId: newerEntryId, expectedRevision, page, traceCapture, remainder }))) {
						loadMoreAnchorRef.current = previousAnchor;
						if (ports.getRevision(sessionId) !== expectedRevision) return;
						request.fail(t("timeline.loadMoreRetryable"));
					} else {
						const suffix = remainder.value;
						if (suffix && ownerKeyRef.current === ownerKey) {
							warmedNewer.current.set(suffix.cursor, { ownerKey, revision: suffix.revision, page: Promise.resolve(suffix.page) });
						}
						trace?.("applied", traceCapture?.commit);
						if (pilot) onApplied?.();
					}
				})
				.catch(request.fail)
				.finally(request.finish);
		},
		[ports.getRevision, appendMessagePage, beginPage, cachedEntry?.revision, captureBrowsePin, escapeAutoScroll, isPagePending, loadMoreAnchorRef, newerEntryId, ownerKey, getNewerPage, readRecordMessagePage, sessionId, t, diskPage, timelineRef],
	);
	const checkForwardBoundary = useCallback(
		(early: boolean) => {
			const timeline = timelineRef.current;
			if (!timeline || ownerKeyRef.current !== ownerKey || !controllerEnabled || !newerEntryId || loadMoreError) return;
			const { clientHeight, scrollHeight, scrollTop } = timeline;
			const distance = scrollHeight - scrollTop - clientHeight;
			if (distance <= (early && !diskPage ? Math.max(240, clientHeight / 2) : 3)) {
				loadNewerMessages("scroll");
			} else if (distance <= historyPageLead(clientHeight, scrollHeight, "newer")) {
				// Cache only. Settling speculative I/O cannot move the reading window.
				void warmNewerPage();
			}
		},
		[controllerEnabled, diskPage, loadMoreError, loadNewerMessages, newerEntryId, ownerKey, ownerKeyRef, timelineRef, warmNewerPage],
	);

	// Tool-only pages can advance the cursor without increasing rendered height.
	useEffect(() => {
		const intent = forwardIntentRef.current;
		if (!isLoadingMessagePage && intent?.ownerKey === ownerKey && intent.generation === historyBrowseGenerationRef.current && intent.until >= performance.now()) checkForwardBoundary(false);
	}, [cachedEntry?.revision, checkForwardBoundary, forwardIntentRef, historyBrowseGenerationRef, isLoadingMessagePage, ownerKey]);

	// 旧页的末尾不是会话末尾。运行中的会话已有尾窗，磁盘会话只读一次最新页。
	const returnToLatest = useCallback(
		(pilot = false) => {
			if (!sessionId || !newerEntryId) return;
			setLoadMoreError(null);
			if (runtimeHistory && messages.length > 0) {
				clearHistory(sessionId);
				return;
			}
			const request = beginPage(sessionId, "latest");
			void readSessionFirstScreenPage((id, before, size) => readRecordMessagePage(id, before, size, pilot === true ? { deferPlainToolBodies: true } : undefined), sessionId, parentSessionPath)
				.then((page) => {
					if (!request.current() || !autoScrollRef.current) return;
					if (sessionHistoryUnavailableState(page) || !prependHistoryPage({ sessionId, expectedRevision: cachedEntry?.revision ?? 0, page, replace: true })) request.fail(t("timeline.loadMoreRetryable"));
				})
				.catch(request.fail)
				.finally(request.finish);
		},
		[autoScrollRef, beginPage, cachedEntry?.revision, clearHistory, messages.length, newerEntryId, parentSessionPath, prependHistoryPage, readRecordMessagePage, runtimeHistory, sessionId, t],
	);

	// 跟随动画尚未到达物理底部时，保留正在阅读的历史并在下一次重新测量。
	useEffect(() => {
		if (!controllerEnabled || !sessionId || !autoScroll || !runtimeHistory || newerEntryId || isLoadingMessagePage) return;
		const generation = historyBrowseGenerationRef.current;
		const check = () => {
			if (!autoScrollRef.current || historyBrowseGenerationRef.current !== generation) return;
			const timeline = timelineRef.current;
			if (!timeline) return;
			if (!isTimelineAtBottom(timeline.scrollTop, timeline.scrollHeight, timeline.clientHeight)) {
				timer = window.setTimeout(check, 500);
				return;
			}
			if (clearHistory(sessionId)) trackLatestLoad(sessionId, allocateLoadSequence());
		};
		let timer = window.setTimeout(check, 1500);
		return () => window.clearTimeout(timer);
	}, [allocateLoadSequence, autoScroll, autoScrollRef, clearHistory, controllerEnabled, historyBrowseGenerationRef, isLoadingMessagePage, isTimelineAtBottom, newerEntryId, runtimeHistory, sessionId, timelineRef, trackLatestLoad]);

	return {
		diskPage,
		earlierHistoryCursor,
		historyHasMore,
		hasEarlierPages,
		hasNewerPages: Boolean(newerEntryId),
		visibleMessages,
		isLoadingMessagePage,
		setIsLoadingMessagePage,
		// 后续实时快照可能已经抵达对应边界，不保留无法重试的旧请求错误。
		loadMoreError: loadMoreError && (loadMoreError.direction === "older" ? hasEarlierPages : newerEntryId) ? loadMoreError : null,
		setLoadMoreError,
		loadMoreMessages,
		noteLegacyScrollDirection,
		notePilotScrollDirection,
		isPagePending,
		warmOlderPage,
		loadNewerMessages,
		checkForwardBoundary,
		returnToLatest,
		reloadFromDisk,
		startDshHostAndReload,
	};
}
