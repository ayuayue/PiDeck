import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { atom, useAtomValue, useSetAtom, useStore } from "jotai";
import type { SendMessageBaseline } from "./timeline/sendScroll";
import { useTimelineHistoryPaging } from "./session/timeline/useTimelineHistoryPaging";
import { selectAtom } from "jotai/utils";
import { desktopApi } from "../desktopApi";
import type { ChatMessage, SessionMessagePage } from "../../../shared/types";
import { t } from "../i18n";
import { sessionHistoryUnavailableState } from "../utils/sessionHistoryAvailability";
import { sessionDiskPageCursor } from "../utils/sessionDiskPageCursor";
import {
	cacheSessionMessagesAtom,
	clearSessionHistoryAtom,
	prependSessionHistoryPageAtom,
	prependSessionMessagePageAtom,
	appendSessionMessagePageAtom,
	sessionMessageLoadStateAtom,
	sessionMessagesCacheAtom,
	sessionMessageCacheBySessionIdAtomFamily,
	sessionRecordByIdAtomFamily,
	scrollToLatestOnSendAtom,
	sessionSendStateByIdAtom,
	setSessionMessageLoadStateAtom,
	touchSessionMessagesAtom,
} from "../atoms";

import { readSessionFirstScreenPage } from "../components/session/sessionSubagentTranscript";
import { firstPageHistoryOptions, readTimelineJumpPage } from "../components/session/timeline/useJumpPageFetch";
import { planSessionTimelineReveal, REVEAL_TIMELINE_ENTRY_EVENT } from "./timeline/timelineRevealChannel";
import { deriveSessionSurfaceRuntime, isKnownEmptySessionRecord, isTimelineAtBottom, shouldSkipInitialDiskRead } from "./session/timeline/timelineSurfacePolicy";
import type { SessionTimelineController } from "./session/timeline/sessionTimelineControllerContract";
import { useTimelineScrollOwnership } from "./session/timeline/useTimelineScrollOwnership";

/**
 * 时间线控制器的**装配点**：状态归属与 hook 调用顺序都在这里，按域拆出的子 hook 负责
 * 具体编排（历史分页 / 滚动锚点 / 跳转 / 滚动所有权），纯策略与公开契约见同目录
 * `session/timeline/timelineSurfacePolicy.ts` 与 `sessionTimelineControllerContract.ts`。
 */

// 纯策略模块的对外导出面在拆分前就是本模块的导出面（组件与测试按此路径 import），
// 原样再导出，避免拆文件改变调用方的 import 来源。
export {
	HISTORY_AUTO_LOAD_THRESHOLD,
	canLoadSessionTimelineMore,
	deriveSessionSurfaceRuntime,
	isKnownEmptySessionRecord,
	isLatestTimelineRunBusy,
	isSessionRuntimeBusy,
	isTimelineAtBottom,
	isUserFacingSessionStart,
	matchesTimelineOwner,
	shouldSkipInitialDiskLoad,
	shouldSkipInitialDiskRead,
} from "./session/timeline/timelineSurfacePolicy";
export type { SessionTimelineController } from "./session/timeline/sessionTimelineControllerContract";
/** 合并同帧的重复输入，连续滚动不必在页边等待 300ms。 */
/** 自动扩窗口冷却（ms）：防惯性滚动接近顶部时连扩多轮（与翻页冷却同量级）。 */

let nextLoadSequence = 0;
/** 新建空会话的跨挂载粘性：切 Tab 时 ChatSessionPane/hook 会销毁重建，useRef 粘性会丢失导致切回闪骨架。
 *  模块级 Set 跨实例保持：某会话一旦被判定为空，则在出现第一条消息前始终视为空，即使预热写入 filePath/dshSessionId 也不翻回。 */
const stickyEmptySessionIds = new Set<string>();
/** sticky 空会话集上限（LRU 裁剪）：会话从 catalog 删除后条目无人清理，
 *  桌面进程长运行下无界增长；与 latestLoadBySession 同构，超限删最早插入键。 */
const STICKY_EMPTY_SESSION_LRU_LIMIT = 100;
function addStickyEmptySession(sessionId: string) {
	stickyEmptySessionIds.add(sessionId);
	if (stickyEmptySessionIds.size <= STICKY_EMPTY_SESSION_LRU_LIMIT) return;
	// 超限：删最早插入的键（Set 迭代序 = 插入序）；重新 add 保证波及的当前会话不在淘汰位
	const oldest = stickyEmptySessionIds.keys().next().value;
	if (oldest !== undefined && oldest !== sessionId) stickyEmptySessionIds.delete(oldest);
}
// stickyEmptyRef 已迁移为 stickyEmptySessionIds（全局跨挂载，兼容旧测试断言）
/** 会话加载请求序号（防迟到响应串台）。键按 sessionId 累积，LRU 裁剪防无界增长（2026-10）。 */
const latestLoadBySession = new Map<string, number>();
const LATEST_LOAD_LRU_LIMIT = 20;
function trackLatestLoad(sessionId: string, sequence: number) {
	latestLoadBySession.set(sessionId, sequence);
	if (latestLoadBySession.size <= LATEST_LOAD_LRU_LIMIT) return;
	// 超限：删最早 set 的键（Map 迭代序 = 插入序）
	const oldest = latestLoadBySession.keys().next().value;
	if (oldest !== undefined) latestLoadBySession.delete(oldest);
}
/** 首屏读盘与后续分页共用一个序号计数器：谁发起新请求，谁的旧响应就算迟到。 */
function allocateLoadSequence(): number {
	return ++nextLoadSequence;
}
function getLatestLoad(sessionId: string): number | undefined {
	return latestLoadBySession.get(sessionId);
}
/** sessionId 为空时的占位 atom：恒 undefined（无会话不订缓存条目）。 */
const NO_CACHE_ENTRY_ATOM = atom(undefined);

/** 跟底跟流时落盘阅读锚点的跳过距离。流式增长时跟随动画天然滞后（实测 SLOW 流式稳定
 *  48–93px），这段滞后仍属于「在跟底」，不能当成用户上滚：否则切回会话时
 *  anchor !== undefined → autoScroll=false → 正文继续输出却不再跟随、还冒出回底按钮。
 *  取跟底引擎回底窗口（followState STICK_TO_BOTTOM_OFFSET_PX = 70）的两倍，
 *  仍远小于真实上滚阅读的距离。 */
/** 揭示提交后最多等约 1 秒；超过即走已有 fallback，不无限转。 */
const EMPTY_OWNER_KEY = "empty-session";

export function useSessionTimelineController(options: { sessionId?: string; messages?: ChatMessage[] }): SessionTimelineController {
	const ownerKey = options.sessionId ?? EMPTY_OWNER_KEY;
	const timelineRef = useRef<HTMLElement | null>(null);
	const ownerKeyRef = useRef(ownerKey);
	ownerKeyRef.current = ownerKey;
	// 切换恢复时读滚动锚点快照用（不订阅：恢复后滚动写 atom 不打扰已恢复的视口）
	const store = useStore();
	// Keep version evidence only for the current read. A later request, session
	// change or completion releases its subscription and never retains messages.
	const stopRead = useRef<() => void>(() => {});
	useLayoutEffect(() => () => stopRead.current(), [store, options.sessionId]);
	const observeRead = useCallback(
		(id: string) => {
			stopRead.current();
			const entry = store.get(sessionMessagesCacheAtom)[id];
			const revision = entry?.revision;
			const versions = new Set<string>();
			const initial = entry?.historyBoundary;
			if (initial?.fileVersion) versions.add(initial.fileVersion);
			let unsubscribe: (() => void) | undefined;
			const finish = () => {
				unsubscribe?.();
				unsubscribe = undefined;
				if (stopRead.current === finish) stopRead.current = () => {};
			};
			if (entry?.source === "runtime" && initial && revision !== undefined) {
				unsubscribe = store.sub(sessionMessagesCacheAtom, () => {
					const next = store.get(sessionMessagesCacheAtom)[id];
					const boundary = next?.historyBoundary;
					if (!boundary || boundary.since > revision || boundary.generation !== initial.generation || boundary.agentId !== initial.agentId) {
						finish();
						return;
					}
					if (boundary.fileVersion) versions.add(boundary.fileVersion);
				});
			}
			stopRead.current = finish;
			return { revision, versions, finish };
		},
		[store],
	);
	// 从同一份缓存快照读取消息和游标，避免跳转提交时混用新旧两页。
	const cachedEntry = useAtomValue(options.sessionId ? sessionMessageCacheBySessionIdAtomFamily(options.sessionId) : NO_CACHE_ENTRY_ATOM);
	const messages = options.messages ?? cachedEntry?.messages ?? [];
	const controllerEnabled = options.sessionId !== undefined && options.messages === undefined;

	/** 与锚点一起保存：DOM 裁剪窗口是阅读位置的一部分，而非瞬时 UI 状态。 */

	// ── Load messages from disk when sessionId changes ──
	// 预热空窗口期间历史仍在前缀；加载/空态必须看完整显示数组，不能只看 runtime 窗口。
	const runtimeHistory = controllerEnabled && cachedEntry?.source === "runtime" ? cachedEntry.history : undefined;
	const combinedMessages = useMemo(() => (runtimeHistory?.nextAfterEntryId ? runtimeHistory.messages : runtimeHistory ? [...runtimeHistory.messages, ...messages] : messages), [runtimeHistory, messages]);
	const cacheMessages = useSetAtom(cacheSessionMessagesAtom);
	const prependMessagePage = useSetAtom(prependSessionMessagePageAtom);
	const appendMessagePage = useSetAtom(appendSessionMessagePageAtom);
	const prependHistoryPage = useSetAtom(prependSessionHistoryPageAtom);
	const setLoadState = useSetAtom(setSessionMessageLoadStateAtom);
	const touchMessages = useSetAtom(touchSessionMessagesAtom);
	const clearHistory = useSetAtom(clearSessionHistoryAtom);
	// 订阅收窄：整表订阅 sessionMessageLoadStateAtom 会让本栏在**任何**会话的加载
	// 状态变化时重渲染（分屏下每栏各放大一次）；只取本会话 status 切片
	// （与上方 cacheSliceAtom 同一模式，status 为原始值，Object.is 相等即不重渲染）。
	const loadStateStatusAtom = useMemo(() => selectAtom(sessionMessageLoadStateAtom, (states) => (options.sessionId ? states[options.sessionId]?.status : undefined)), [options.sessionId]);
	const loadStateStatus = useAtomValue(loadStateStatusAtom);
	const lastLoadedSessionRef = useRef<string | undefined>(undefined);
	const sessionRecord = useAtomValue(sessionRecordByIdAtomFamily(options.sessionId ?? ""));
	const knownEmptyFromRecord = isKnownEmptySessionRecord(sessionRecord);
	// 空会话粘性（跨挂载）：新建会话输入一半切走再切回时，hook 实例已销毁重建，
	// 旧的 useRef 粘性会丢失。若此时预热已写入 filePath/dshSessionId，knownEmptyFromRecord
	// 仍为 true（draft 始终 true），但对非 draft 的匿名/活跃空会话也需保持起始页，
	// 避免切回时变骨架、输入框从居中跳到底部（用户反馈）。
	const stickySessionId = options.sessionId;
	if (stickySessionId) {
		if (combinedMessages.length > 0) {
			stickyEmptySessionIds.delete(stickySessionId);
		} else if (knownEmptyFromRecord) {
			addStickyEmptySession(stickySessionId);
		}
	}
	const knownEmpty = Boolean(stickySessionId && (knownEmptyFromRecord || stickyEmptySessionIds.has(stickySessionId)));
	// 与 SessionMessageTimeline 同一套 deriveSessionSurfaceRuntime：历史会话首帧
	// messages 仍为空时视为加载中，底部 composer 不能卸掉。空草稿除外——
	// 新建/切回空会话必须留在起始页，不能先挂底部栏再卸（输入框上跳）。
	const isSurfaceLoading = deriveSessionSurfaceRuntime(combinedMessages.length, loadStateStatus, undefined, undefined, undefined, Boolean(cachedEntry), knownEmpty).isLoading;

	// useLayoutEffect 而非 useEffect：loading 状态必须在首帧 paint 之前写入，
	// 否则被动 effect 先于 loading 绘制一帧「空会话」→ 有历史的会话会闪出起始页。
	useLayoutEffect(() => {
		const sessionId = options.sessionId;
		if (!sessionId) return;
		// 触达缓存条目时提升 LRU 活跃度：读缓存不会自 touch（只有写会），
		// 不 touch 会让显示中的会话长期停在 LRU 尾部，稍几次其它会话写入就被挤出，
		// 切回时重读盘闪骨架（历史行为 155338e5 引入，缓存结构重建时丢失）。
		if (cachedEntry) touchMessages(sessionId);
		const previouslyLoaded = lastLoadedSessionRef.current === sessionId;
		if (!previouslyLoaded) lastLoadedSessionRef.current = sessionId;
		// 跳过初始读盘 = 缓存已是权威终态（草稿/非空内容/磁盘空应答），或本次挂载已经发起/
		// 拿到读盘结论（runtime 节流 flush 会不断重建缓存条目，不能每次都重读）。
		// 切会话复用同一 hook 实例（solo 栏无 sessionId key）：已有**真实内容**时不要把
		// loadState 打成 loading；但空 runtime 投影（主进程读盘失败/重启换代下发 0 条、
		// 或历史加载被取消）覆盖旧窗口后必须读盘核实，否则骨架屏永驻
		// （2026-10-08 fork/copy 现场、Issue #350）。
		if (shouldSkipInitialDiskRead({ previouslyLoaded, cachedEntry, knownEmpty, loadStateStatus })) return;

		const sequence = ++nextLoadSequence;
		trackLatestLoad(sessionId, sequence);
		setLoadState({ sessionId, state: { status: "loading" } });

		// 子代理子会话（parentSessionPath）首开把数据窗口补拉到 40 轮：上滚/「显示更早」
		// 在缓存内零延迟；DOM 挂载窗口仍按贴底治理渐进展开，不受影响。
		void readSessionFirstScreenPage((id, before, pageSize) => desktopApi.sessions.readRecordMessagePage(id, before, pageSize, firstPageHistoryOptions(sessionRecord ?? undefined)), sessionId, sessionRecord?.parentSessionPath)
			.then((page: SessionMessagePage) => {
				if (latestLoadBySession.get(sessionId) !== sequence) return;
				// DSH host 被手动停止：历史暂时读不了——不是空历史、也不是会话文件失效。
				// 必须进专态而不是写空缓存，写缓存会把它显示成空会话 + 起始页，
				// 用户看到「这个会话没了」而真实原因是运行时被自己停了（2026-09 反馈）。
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
				});
				setLoadState({ sessionId, state: { status: "ready" } });
			})
			.catch((error: unknown) => {
				if (latestLoadBySession.get(sessionId) !== sequence) return;
				setLoadState({
					sessionId,
					state: {
						status: "error",
						error: error instanceof Error ? error.message : String(error),
					},
				});
			});
	}, [options.sessionId, cachedEntry, knownEmpty, loadStateStatus]);

	const [autoScroll, setAutoScroll] = useState(true);
	const autoScrollRef = useRef(autoScroll);
	/** 新跳转、回底或切换会话使之前的翻页和定位失效。 */
	const historyBrowseGenerationRef = useRef(0);
	/** 发送定位只比较 user 身份变化；首帧/切会话取基线，不重播历史消息。
	 * entryId 随基线记录：预热重投影把同一消息换 id 时，靠它判等避免误触发定位。 */
	const sendMessageBaselineRef = useRef<SendMessageBaseline | undefined>(undefined);
	/**
	 * 视口未挂载时收到的用户提交：挂载后由共享视口定位。
	 *
	 * DSH 新会话（引导页首发 / host 冷启动）会在面板完成历史恢复前就把乐观气泡写进
	 * 缓存——旧实现只在这一帧记基线，之后 id 不再变化，整段「发送平滑置顶」被吞掉。
	 * 只登记发送态 in-flight（activating/sending）的变化，避免把冷会话读盘塞进来的
	 * 历史末条误当成一次发送（那会重播历史定位）。
	 */
	const pendingSendScrollRef = useRef<{ ownerKey: string; messageId: string } | undefined>(undefined);
	/** 已做过发送定位的消息：in-flight 发送态会在多次 render 里持续成立，不能重复播动画。 */
	const positionedSendMessageRef = useRef<string | undefined>(undefined);
	const [viewStateOwnerKey, setViewStateOwnerKey] = useState(ownerKey);
	// React re-renders this owner before committing children, so the target
	// session's follow mode reach the shared viewport atomically.
	if (viewStateOwnerKey !== ownerKey) {
		// 被复用的 pane 在 passive effect 前就可能收到旧分页结果；generation 必须
		// 与目标会话的 follow 快照一起在 render 阶段切换，旧 owner 只能继续写缓存。
		historyBrowseGenerationRef.current += 1;
		setViewStateOwnerKey(ownerKey);
		autoScrollRef.current = true;
		setAutoScroll(true);
		// 会话切换：发送定位与任何残留动画一律作废，不得把旧会话的动画带到新会话。
		pendingSendScrollRef.current = undefined;
		positionedSendMessageRef.current = undefined;
	}
	const invalidateHistoryBrowsing = useCallback(() => {
		historyBrowseGenerationRef.current += 1;
	}, []);
	const escapeAutoScroll = useCallback(() => {
		// 仅更新浏览状态。定位和滚动由共享视口处理。
		if (!autoScrollRef.current) return;
		autoScrollRef.current = false;
		setAutoScroll(false);
	}, []);
	useEffect(() => {
		setIsLoadingMessagePage(false);
		// 失败提示是会话级状态：切会话不能把上一会话的加载失败带过来显示
		setLoadMoreError(null);
	}, [ownerKey]);
	// ── 视口跟随状态与发送定位 ──
	const { flatTimelineRef, onViewportFollowChange: reportFollow } = useTimelineScrollOwnership({
		ownerKey,
		messages,
		autoScrollRef,
		setAutoScroll,
		sendMessageBaselineRef,
		pendingSendScrollRef,
		positionedSendMessageRef,
		sessionId: options.sessionId,
		invalidateHistoryBrowsing,
		store,
		scrollToLatestOnSendAtom,
		sessionSendStateByIdAtom,
	});

	// ── 历史窗口加载与分页（子 hook：请求编排 + 游标 + 失败文案）──
	const {
		diskPage,
		historyHasMore,
		hasEarlierPages,
		hasNewerPages,
		visibleMessages,
		isLoadingMessagePage,
		setIsLoadingMessagePage,
		loadMoreError,
		setLoadMoreError,
		loadMoreMessages,
		loadNewerMessages,
		noteScrollDirection,
		isPagePending,
		warmOlderPage,
		warmNewerPage,
		returnToLatest,
		reloadFromDisk,
		startDshHostAndReload,
	} = useTimelineHistoryPaging({
		sessionId: options.sessionId,
		controllerEnabled,
		messages,
		combinedMessages,
		runtimeHistory,
		cachedEntry,
		parentSessionPath: sessionRecord?.parentSessionPath,
		timelineRef,
		ownerKey,
		ownerKeyRef,
		autoScroll,
		autoScrollRef,
		historyBrowseGenerationRef,
		escapeAutoScroll,
		allocateLoadSequence,
		trackLatestLoad,
		getLatestLoad,
		isTimelineAtBottom,
		ports: {
			observeRead,
			getRevision: (id) => store.get(sessionMessagesCacheAtom)[id]?.revision,
			readRecordMessagePage: desktopApi.sessions.readRecordMessagePage,
			startDshHost: () => desktopApi.sessions.startDshHost(),
			setLoadState,
			cacheMessages,
			prependMessagePage,
			appendMessagePage,
			prependHistoryPage,
			clearHistory,
			translate: t,
		},
	});

	const loadNewerByButton = useCallback(() => loadNewerMessages("button"), [loadNewerMessages]);
	const loadTimelinePage = useCallback(
		(direction: "older" | "newer", readVisibleMessageIds: () => readonly string[], onApplied?: () => void) => (direction === "older" ? loadMoreMessages("scroll", readVisibleMessageIds, onApplied) : loadNewerMessages("scroll", readVisibleMessageIds, onApplied)),
		[loadMoreMessages, loadNewerMessages],
	);

	const jumpToMessage = useCallback(
		(messageId: string) => {
			if (!options.sessionId || !messageId || ownerKeyRef.current !== ownerKey) return;
			invalidateHistoryBrowsing();
			setIsLoadingMessagePage(false);
			setLoadMoreError(null);
			const detail = planSessionTimelineReveal(options.sessionId, messageId, combinedMessages);
			window.dispatchEvent(new CustomEvent(REVEAL_TIMELINE_ENTRY_EVENT, { detail }));
		},
		[combinedMessages, invalidateHistoryBrowsing, options.sessionId, ownerKey, setIsLoadingMessagePage, setLoadMoreError],
	);

	// A gesture supersedes a pending reveal, but must not invalidate an ordinary same-direction page.
	const entryIntent = useRef<AbortSignal | null>(null);
	const noteNavigation = useCallback(
		(direction?: "older" | "newer") => {
			entryIntent.current = null;
			noteScrollDirection(direction);
		},
		[noteScrollDirection],
	);
	const loadTimelineEntryPage = useCallback(
		async (entryId: string, signal: AbortSignal) => {
			const sessionId = options.sessionId;
			if (!sessionId || signal.aborted || ownerKeyRef.current !== ownerKey) return "superseded";
			invalidateHistoryBrowsing();
			setIsLoadingMessagePage(false);
			setLoadMoreError(null);
			const generation = historyBrowseGenerationRef.current;
			entryIntent.current = signal;
			const isCurrent = () => entryIntent.current === signal && !signal.aborted && ownerKeyRef.current === ownerKey && generation === historyBrowseGenerationRef.current;
			const read = observeRead(sessionId);
			signal.addEventListener("abort", read.finish, { once: true });
			return readTimelineJumpPage({ sessionId, entryId, revision: read.revision, readVersions: read.versions, isCurrent, readRecordMessagePage: desktopApi.sessions.readRecordMessagePage, prependHistoryPage, deferPlainToolBodies: firstPageHistoryOptions(sessionRecord ?? undefined)?.deferPlainToolBodies }).finally(
				() => {
					signal.removeEventListener("abort", read.finish);
					read.finish();
				},
			);
		},
		[observeRead, invalidateHistoryBrowsing, options.sessionId, ownerKey, prependHistoryPage, sessionRecord, setIsLoadingMessagePage, setLoadMoreError],
	);

	const onViewportFollowChange = useCallback(
		(following: boolean) => {
			if (following && hasNewerPages) return;
			reportFollow(following);
		},
		[hasNewerPages, reportFollow],
	);

	return {
		timelineRef,
		messages,
		visibleMessages: diskPage ? messages : visibleMessages,
		totalMessageCount: diskPage ? diskPage.total : combinedMessages.length,
		hasMoreMessages: hasEarlierPages,
		hasNewerMessages: hasNewerPages,
		loadNewerMessages: loadNewerByButton,
		loadTimelinePage,
		loadLatestTimelinePage: () => {
			noteNavigation();
			returnToLatest();
		},
		noteScrollDirection: noteNavigation,
		isPagePending,
		// 下一次「加载更多」是否触发 disk 轮次分页（窗口前还有历史）：
		// 2026-11 轮次模型：runtime 会话一律按轮补页（无内存扩窗阶段），文案恒为「加载更多对话」
		nextLoadIsHistory: controllerEnabled && !diskPage && historyHasMore,
		isLoadingMoreMessages: isLoadingMessagePage,
		/** 上一次「加载更多」失败原因（原始 IPC 文案，渲染层错误行 title）；null = 无错误。 */
		loadMoreError,
		loadMoreMessages,
		jumpToMessage,
		loadTimelineEntryPage,
		/** 滚动回调：维护会话切换用的滚动锚点（rAF 合并，不触发渲染） */
		autoScroll,
		showScrollToBottom: !autoScroll || hasNewerPages,
		flatTimelineRef,
		onViewportFollowChange,
		warmTimelinePage: (direction) => {
			if (direction === "older") warmOlderPage();
			else void warmNewerPage();
		},
		isSurfaceLoading,
		knownEmpty,
		reloadFromDisk,
		startDshHostAndReload,
	};
}
