import { type Atom } from "jotai";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { ChatMessage } from "../../../../../shared/types";
import { type SessionScrollAnchor, type SessionSendState } from "../../../atoms";
import type { MessageScrollerScrollApi } from "../../../components/agents/message-scroller";
import type { StoredHistoryTimelinePilotHandle } from "../../../components/session/timeline/StoredHistoryTimelinePilot";
import { browsePinScrollTop, browsePinTarget, resolvePinnedRowFallback, shouldCompensateBrowsePin, type BrowsePin } from "../../timeline/browsePin";
import { latestConfirmedUserMessageId, latestUserMessage, resolveSendBaselineTransition, type SendMessageBaseline, type SendScrollPositioner } from "../../timeline/sendScroll";
import { shouldIgnoreFollowReport } from "../../timelineJumpGuard";
import { ROOT_ROW_SELECTOR, type VisibleTimelineRow } from "../../timeline/useVisibleTimelineRows";
import { findBrowsePin, timelineViewportTop } from "./timelineSurfacePolicy";

/** 只需读能力的 jotai store（与 useStore() 的返回值结构兼容）。 */
export type TimelineAtomStore = { get: <Value>(atom: Atom<Value>) => Value };

export interface TimelineScrollOwnershipOptions {
	ownerKey: string;
	ownerKeyRef: RefObject<string>;
	timelineRef: RefObject<HTMLElement | null>;
	messages: ChatMessage[];
	scrollerScrollApiRef: RefObject<MessageScrollerScrollApi | null>;
	autoScrollRef: RefObject<boolean>;
	setAutoScroll: (following: boolean) => void;
	setShowScrollToBottom: (show: boolean) => void;
	browsePinRef: RefObject<BrowsePin | null>;
	browsePinFrozenRef: RefObject<boolean>;
	skipBrowsePinRef: RefObject<boolean>;
	/** 本提交里刚插入过扩窗行（一次性标记，pinBrowseRow 消费式读取）。 */
	expandInsertedRef: RefObject<boolean>;
	pinFallbackHeightRef: RefObject<number>;
	readVisibleRowsRef: RefObject<() => VisibleTimelineRow[]>;
	measurePinnedRowTop: (timeline: HTMLElement, messageId: string) => number | null;
	pendingJumpRef: RefObject<unknown>;
	settleScrollCancelRef: RefObject<(() => void) | undefined>;
	sendScrollRef: RefObject<SendScrollPositioner>;
	sendMessageBaselineRef: RefObject<SendMessageBaseline | undefined>;
	pendingSendScrollRef: RefObject<{ ownerKey: string; messageId: string } | undefined>;
	positionedSendMessageRef: RefObject<string | undefined>;
	restoreAnchor: SessionScrollAnchor | undefined;
	restorePhase: "pending" | "complete";
	/** 发送态快照按会话归属：恢复完成后用它判「这条 user 消息就是本次提交」。 */
	sessionId: string | undefined;
	invalidateHistoryBrowsing: () => void;
	markProgrammaticScroll: (durationMs?: number) => void;
	clearProgrammaticTimelineScroll: () => void;
	/**
	 * jotai store 与两个 atom 由主 hook 传入，子 hook 不直接 import 它们：单测按 specifier
	 * stub 掉 ../atoms，子 hook 自己 import 会变成「真实 atom 对替身 store」，
	 * 发送态判据（requestId === 消息 id）会静默失效。
	 */
	store: TimelineAtomStore;
	scrollToLatestOnSendAtom: Atom<boolean> | undefined;
	sessionSendStateByIdAtom: Atom<Record<string, SessionSendState>> | undefined;
	/** 发送置顶动画进行中标记（session 级 atom），TurnRow 的折叠延迟读它。 */
	setSendPinAnimating: (active: boolean) => void;
}

export interface TimelineScrollOwnership {
	flatTimelineRef: RefObject<StoredHistoryTimelinePilotHandle | null>;
	scrollToBottom: () => void;
	scrollTimelineBy: (deltaY: number, precise?: boolean) => void;
	pinViewportAfterPrepend: (nextTop: number) => void;
	captureBrowsePin: (freeze: boolean, older?: { request: object; phase: "begin" | "apply" | "finish" }, direction?: "newer") => void;
	pinBrowseRow: (direction?: "older" | "newer") => void;
	readPinnedMessageIds: () => readonly string[];
	setAutoScrollFromScroller: (following: boolean, userRelock?: boolean) => void;
}

/**
 * 滚动所有权：谁在写视口位置（2026-12 从 useSessionTimelineController 提出）。
 *
 * 三组入口共用同一套「浏览钉 / 程序化滚动标记 / 跟底状态」：
 *   - 回底与回底引擎（scrollToBottom / scrollTimelineBy）；
 *   - 顶部插入后的钉行补偿（pinViewportAfterPrepend / captureBrowsePin / pinBrowseRow）；
 *   - 引擎跟底上报（setAutoScrollFromScroller）与发送那一刻的置顶定位（useLayoutEffect）。
 * 判据仍是纯函数（browsePin / timelineJumpGuard / sendScroll），这里只做编排；
 * hook 调用顺序、依赖数组与搬迁前逐行一致。
 */
export function useTimelineScrollOwnership(options: TimelineScrollOwnershipOptions): TimelineScrollOwnership {
	const {
		ownerKey,
		ownerKeyRef,
		timelineRef,
		messages,
		scrollerScrollApiRef,
		autoScrollRef,
		setAutoScroll,
		setShowScrollToBottom,
		browsePinRef,
		browsePinFrozenRef,
		skipBrowsePinRef,
		expandInsertedRef,
		pinFallbackHeightRef,
		readVisibleRowsRef,
		measurePinnedRowTop,
		pendingJumpRef,
		settleScrollCancelRef,
		sendScrollRef,
		sendMessageBaselineRef,
		pendingSendScrollRef,
		positionedSendMessageRef,
		restoreAnchor,
		restorePhase,
		sessionId,
		invalidateHistoryBrowsing,
		markProgrammaticScroll,
		clearProgrammaticTimelineScroll,
		store,
		scrollToLatestOnSendAtom,
		sessionSendStateByIdAtom,
		setSendPinAnimating,
	} = options;

	const flatTimelineRef = useRef<StoredHistoryTimelinePilotHandle>(null);
	const reserveRef = useRef({ start: 0, end: 0 });
	const setPageReserve = useCallback(
		(end: number | null, start: number | null = end === 0 ? 0 : null) => {
			const setHeight = (edge: "start" | "end", height: number | null, selector: string) => {
				const previous = reserveRef.current[edge];
				if (height === null || height === previous) return 0;
				const reserve = timelineRef.current?.querySelector<HTMLElement>(selector);
				if (!reserve) return 0;
				reserve.style.height = height + "px";
				reserveRef.current[edge] = height;
				return height - previous;
			};
			const delta = setHeight("start", start, "[data-history-start-reserve]");
			setHeight("end", end, "[data-history-scroll-reserve]");
			return delta;
		},
		[timelineRef],
	);
	useLayoutEffect(() => {
		setPageReserve(0);
	}, [ownerKey, setPageReserve]);
	const scrollToBottom = useCallback(() => {
		const requestOwnerKey = ownerKey;
		if (ownerKeyRef.current !== requestOwnerKey) return;
		// 原子回底事务：旧历史浏览周期的扩窗批次、锚点与迟到分页的呈现动作全部作废。
		// 必须同步完成，不能依赖下一帧的 state effect——回底收回 6→3 轮窗口会立刻
		// 触发一次大幅 scrollTop clamp 并派发 scroll；若此刻仍有在途 rAF 扩窗或
		// 待消费批次，会把刚收回的窗口又扩回去（「回底按钮连点无效」的直接根因）。
		invalidateHistoryBrowsing();
		setPageReserve(0);
		// 显式点击「回到底部」必须清掉发送定位残留垫片（cancel() 为防上滚 clamp 会保留留白，
		// 但点回底按钮就是要看对话真实末尾，不该滚进一片空白垫片里）。
		sendScrollRef.current.reset();
		settleScrollCancelRef.current?.();
		settleScrollCancelRef.current = undefined;
		markProgrammaticScroll();
		autoScrollRef.current = true;
		setAutoScroll(true);
		setShowScrollToBottom(false);
		const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
		const animation = reduceMotion ? "instant" : "smooth";
		const api = scrollerScrollApiRef.current;
		if (api) {
			// 走 stick-to-bottom 弹簧（mergeAnimations 修好后 "smooth" = 默认弹簧）
			void api.scrollToBottom({ animation });
			return;
		}
		// 引擎尚未挂上时的兜底（会话切换首帧等）
		const timeline = timelineRef.current;
		if (!timeline) return;
		timeline.scrollTo({
			top: timeline.scrollHeight,
			behavior: reduceMotion ? "instant" : "smooth",
		});
	}, [invalidateHistoryBrowsing, markProgrammaticScroll, ownerKey, setPageReserve]);

	/**
	 * The outline rail is a sibling of the scroll viewport, so its wheel event
	 * needs to be forwarded here for the existing scroll lifecycle to observe it.
	 */
	const remainder = useRef<{ owner: string; pixels: number; request?: object } | null>(null);
	const pendingOlder = useRef<object | undefined>(undefined);
	const pagePins = useRef<BrowsePin[]>([]);
	const collapsedPagePins = useRef<Array<{ replyId: string; edge: number }>>([]);
	const scrollTimelineBy = useCallback(
		(deltaY: number, precise?: boolean) => {
			const requestOwnerKey = ownerKey;
			if (!Number.isFinite(deltaY) || deltaY === 0 || ownerKeyRef.current !== requestOwnerKey) return;
			const api = scrollerScrollApiRef.current;
			if (api) {
				const el = timelineRef.current;
				// 只累计浏览器无法消费的位移，最多保留一次 Home 的距离。
				const overflow = el && deltaY < 0 ? Math.min(0, Math.max(0, el.scrollTop) + deltaY) : 0;
				const previous = remainder.current?.owner === requestOwnerKey && remainder.current.request === pendingOlder.current ? remainder.current.pixels : 0;
				remainder.current = el && overflow < -1 ? { owner: requestOwnerKey, request: pendingOlder.current, pixels: Math.max(-3 * el.clientHeight, previous + overflow) } : null;
				api.scrollByWheel(deltaY, precise);
				return;
			}
			const timeline = timelineRef.current;
			if (!timeline) return;
			timeline.scrollBy({ top: deltaY });
		},
		[ownerKey],
	);

	/**
	 * 顶部插入内容后钉住当前视口。必须走 restoreAt：原生 scrollTop 赋值不会解锁引擎，
	 * ResizeObserver 在 isAtBottom 时会把视口钉回底部（上滑扩窗跳到最新一轮的根因）。
	 */
	const pinViewportAfterPrepend = useCallback(
		(nextTop: number) => {
			markProgrammaticScroll(120);
			const api = scrollerScrollApiRef.current;
			if (api?.restoreAt) {
				(globalThis as typeof globalThis & { __pideckPinTrace?: (top: number) => void }).__pideckPinTrace?.(nextTop);
				api.restoreAt(nextTop);
				return;
			}
			const timeline = timelineRef.current;
			if (timeline) timeline.scrollTop = nextTop;
		},
		[markProgrammaticScroll],
	);

	const captureBrowsePin: TimelineScrollOwnership["captureBrowsePin"] = useCallback((freeze, older, direction) => {
		if (older?.phase === "begin") {
			pendingOlder.current = older.request;
			if (remainder.current && !remainder.current.request) remainder.current.request = older.request;
			return;
		}
		const carry = older && remainder.current?.request === older.request ? remainder.current : null;
		if (carry) remainder.current = null;
		if (older?.phase === "finish") {
			if (pendingOlder.current === older.request) pendingOlder.current = undefined;
			return;
		}
		pagePins.current = [];
		collapsedPagePins.current = [];
		if (skipBrowsePinRef.current || autoScrollRef.current) return;
		const timeline = timelineRef.current;
		let next = findBrowsePin(timeline, freeze ? undefined : readVisibleRowsRef.current());
		if (!next) return;
		const wheelDelta = carry && carry.owner === ownerKeyRef.current && (timeline?.scrollTop ?? Infinity) <= 1 ? carry.pixels : 0;
		if ((direction === "newer" || older?.phase === "apply") && timeline) {
			// Keep alternatives from the same frame; clipping can change which row owns
			// the start of the window. A fractured first row can keep its ID but lose
			// height. When advancing, prefer the visible boundary after that row.
			const viewportTop = timelineViewportTop(timeline);
			const candidates: BrowsePin[] = [];
			let clippedReplyPin = false;
			for (const row of timeline.querySelectorAll<HTMLElement>(ROOT_ROW_SELECTOR)) {
				const { messageId, collapsedHistoryReplyId } = row.dataset;
				if (!messageId) continue;
				const { top, bottom } = row.getBoundingClientRect();
				if (top >= viewportTop + timeline.clientHeight) break;
				if (bottom <= viewportTop) continue;
				if (messageId === next.messageId) clippedReplyPin = Boolean(collapsedHistoryReplyId && top < viewportTop);
				else candidates.push({ messageId, expectedViewportTop: top - viewportTop });
				if (collapsedHistoryReplyId) {
					const edge = direction === "newer" ? top : bottom;
					collapsedPagePins.current.push({ replyId: collapsedHistoryReplyId, edge: edge - viewportTop - wheelDelta });
				}
			}
			const successor = candidates[0];
			if (direction === "newer" && clippedReplyPin && successor && successor.expectedViewportTop >= 0) {
				candidates.shift();
				candidates.push(next);
				next = successor;
			}
			pagePins.current = candidates.map((candidate) => ({ ...candidate, expectedViewportTop: candidate.expectedViewportTop - wheelDelta }));
		}
		next.expectedViewportTop -= wheelDelta;
		if (!freeze && timeline) next.contentTop = timeline.scrollTop + next.expectedViewportTop;
		browsePinRef.current = next;
		if (freeze) browsePinFrozenRef.current = true;
	}, []);

	/**
	 * 浏览态钉行：上方长高后把冻住的那一轮拉回 expectedViewportTop。
	 * 必须走 restoreAt。人手滚动不走这里（只更新 expected，见 handleTimelineScroll）。
	 */
	const pinBrowseRow = useCallback(
		(direction?: "older" | "newer") => {
			// 消费式读取放在最前面：本函数任何一条出口都算结算了这一帧的插入标记。
			// 标记由 consumeExpandBatch 每帧置 true（只要有 pending），所以这里清掉不会
			// 永久丢信号 —— 下一帧还在扩窗就会重新置上。
			// 清在出口之外是必须的：只清某几条分支，正常路径（扩窗帧最常见）和
			// skip/autoScroll 提前 return 都会把 true 留到下一帧，那一帧若因 Markdown 异步
			// 长高把钉行挤出虚拟区，就会把「内容自己长高」误判成「正在扩窗插入」并补一次。
			// 贴底（autoScroll）与 skip 本来就不该补偿，清标记正是结算这件事的写法。
			const expanding = expandInsertedRef.current;
			expandInsertedRef.current = false;
			if (skipBrowsePinRef.current || autoScrollRef.current || sendScrollRef.current.isAnimating) return;
			let pin = browsePinRef.current;
			const timeline = timelineRef.current;
			if (!timeline || !timeline.getClientRects().length) return;
			let currentTop = pin ? measurePinnedRowTop(timeline, pin.messageId) : null;
			for (const candidate of direction ? pagePins.current : []) {
				if (currentTop !== null) break;
				currentTop = measurePinnedRowTop(timeline, candidate.messageId);
				if (currentTop !== null) browsePinRef.current = pin = candidate;
			}
			if (direction) pagePins.current = [];
			// Joining fragments of the same collapsed reply can replace the wrapper ID.
			// For prepends, the trailing edge stays beside the previously visible content.
			const collapsed = direction ? collapsedPagePins.current : [];
			if (direction) collapsedPagePins.current = [];
			if (direction && currentTop === null && collapsed.length > 0) {
				const viewportTop = timelineViewportTop(timeline);
				for (const candidate of collapsed) {
					if (collapsed.filter((item) => item.replyId === candidate.replyId).length !== 1) continue;
					const matches = timeline.querySelectorAll<HTMLElement>(`[data-collapsed-history-reply-id="${CSS.escape(candidate.replyId)}"]`);
					if (matches.length !== 1 || !matches[0].dataset.messageId) continue;
					const rect = matches[0].getBoundingClientRect();
					const expectedViewportTop = candidate.edge - (direction === "older" ? rect.height : 0);
					browsePinRef.current = pin = { messageId: matches[0].dataset.messageId, expectedViewportTop };
					currentTop = rect.top - viewportTop;
					break;
				}
			}
			if (direction && currentTop === null) {
				setPageReserve(0);
				if (direction === "newer") pinViewportAfterPrepend(0);
				// 无重叠时旧锚已离开数据窗，不能在将来重新出现时反拉视口。
				browsePinRef.current = null;
				browsePinFrozenRef.current = false;
				pinFallbackHeightRef.current = timeline.scrollHeight;
				return;
			}
			if (!pin) return;
			const nextHeight = timeline.scrollHeight;
			// 钉行不在 DOM（虚拟区外的行不渲染，扩窗分帧期间常见）：按容器高度差兜底。
			// 必须放在 shouldCompensateBrowsePin 之前 —— 它在 currentViewportTop === null
			// 时返回 false（browsePin.ts:shouldCompensateBrowsePin），放在后面就是死代码。
			if (currentTop === null) {
				const delta = resolvePinnedRowFallback({
					expanding,
					previousHeight: pinFallbackHeightRef.current,
					nextHeight,
					viewportHeight: timeline.clientHeight,
				});
				// 更新点必须在所有出口之前，否则 shouldCompensate 早退后高度基准停在很早的值，
				// 下一次 null 会把已经补过的量再补一遍。
				pinFallbackHeightRef.current = nextHeight;
				if (delta !== null) pinViewportAfterPrepend(timeline.scrollTop + delta);
				return;
			}
			pinFallbackHeightRef.current = nextHeight;
			const scrollTop = timeline.scrollTop;
			const expectedViewportTop = browsePinTarget(pin, scrollTop, expanding || browsePinFrozenRef.current);
			if (!direction && !shouldCompensateBrowsePin({ following: autoScrollRef.current, currentViewportTop: currentTop, expectedViewportTop })) return;
			let targetTop = browsePinScrollTop(scrollTop, currentTop, expectedViewportTop);
			let leadingShift = 0;
			if (direction) {
				const viewport = timeline.clientHeight;
				// If front eviction would make the desired scroll offset negative, use
				// geometry rather than requiring another source row to fit in the window.
				const leading = Math.max(0, Math.min(viewport, reserveRef.current.start - targetTop));
				leadingShift = setPageReserve(null, leading);
				targetTop += leadingShift;
				// scrollHeight is floored at clientHeight: temporarily measure past it.
				if (targetTop > 0 && timeline.scrollHeight <= viewport) setPageReserve(viewport);
				const naturalHeight = timeline.scrollHeight - reserveRef.current.end;
				const needed = targetTop > 0 ? Math.max(0, Math.ceil(targetTop + viewport - naturalHeight)) : 0;
				setPageReserve(Math.min(viewport, needed), null);
			}
			const reachableTop = Math.max(0, Math.min(targetTop, timeline.scrollHeight - timeline.clientHeight));
			// Rebase from the actual content coordinate after resizing the leading reserve.
			const contentTop = currentTop + scrollTop + leadingShift;
			if (Math.abs(timeline.scrollTop - reachableTop) > 1) pinViewportAfterPrepend(reachableTop);
			if (direction) {
				pin.expectedViewportTop = contentTop - reachableTop;
				browsePinFrozenRef.current = false;
			}
			if (direction || pin.contentTop !== undefined) pin.contentTop = contentTop;
		},
		[pinViewportAfterPrepend, setPageReserve],
	);

	const setAutoScrollFromScroller = useCallback(
		(following: boolean, userRelock = false) => {
			// 普通跟随快照不能覆盖跳转或浏览钉。引擎确认读者主动回底后，才允许结束这些事务。
			if (!userRelock && shouldIgnoreFollowReport(following, Boolean(pendingJumpRef.current), browsePinRef.current !== null)) return;
			// stopScroll 的迟到 onFollowChange(false) 不得覆盖发送动画的恢复跟随。
			if (sendScrollRef.current.isAnimating) return;
			// 从历史浏览回到跟随时，先同步关闭旧浏览事务；不能等 autoScroll effect，
			// 否则同一帧内的扩窗 rAF 或迟到分页仍可覆盖这次重锁。
			if (following && !autoScrollRef.current) {
				invalidateHistoryBrowsing();
				setPageReserve(0);
			}
			autoScrollRef.current = following;
			setAutoScroll(following);
			setShowScrollToBottom(!following);
		},
		[invalidateHistoryBrowsing, setPageReserve],
	);

	const sendMessage = latestUserMessage(messages);
	const sendMessageId = sendMessage?.id;
	useLayoutEffect(() => {
		const baseline = sendMessageBaselineRef.current;
		// 发送态用于区分「用户提交」和「读盘/投影填充历史」：部分单测沙箱会整体 stub
		// ../atoms 后单独加载真实模块，缺这个 atom 时按「无在途发送」处理（生产恒存在）。
		const sendState = sessionId && sessionSendStateByIdAtom != null ? store.get(sessionSendStateByIdAtom)[sessionId] : undefined;
		const sendingRequestId = sendState && (sendState.status === "activating" || sendState.status === "sending") ? sendState.requestId : undefined;
		const isCurrentPending = Boolean(sendMessage && (sendMessage.pending || sendMessage.id === sendingRequestId));
		const nextLastConfirmedId = latestConfirmedUserMessageId(messages, sendingRequestId);
		sendMessageBaselineRef.current = {
			ownerKey,
			messageId: sendMessageId,
			entryId: sendMessage?.entryId,
			pending: isCurrentPending,
			lastConfirmedId: nextLastConfirmedId,
		};
		if (!baseline || baseline.ownerKey !== ownerKey) return;
		// 用户关掉「发送消息后自动滚动到最新」：发送不动视口，也不登记挂起定位。
		// baseline 仍照常推进（上面已写），否则重新打开开关后会把这条旧发送误判成新消息再拽一次。
		// 停在底部时仍由跟底引擎按内容增长跟随新回复——这里只禁止「发送那一刻的强制定位」。
		// 沙箱兜底：部分单测整体 stub ../atoms（见下方 sendState 同款处理），缺该 atom 时按默认「开启」。
		if (scrollToLatestOnSendAtom != null && store.get(scrollToLatestOnSendAtom) === false) {
			pendingSendScrollRef.current = undefined;
			positionedSendMessageRef.current = sendMessageId;
			return;
		}
		const changed = Boolean(sendMessageId) && baseline.messageId !== sendMessageId;
		// 重投影同 entryId / 乐观气泡被后端确认换 id：只迁移追踪目标，避免垫片失联冻结；
		// 乐观气泡被回滚或追踪目标消失：清掉孤儿垫片（纯策略见 sendScroll.ts）。
		const transition = resolveSendBaselineTransition({
			baseline,
			nextMessageId: sendMessageId,
			nextEntryId: sendMessage?.entryId,
			nextPending: isCurrentPending,
			isTrackingBaseline: sendScrollRef.current.isTracking(baseline.messageId),
			baselineStillInMessages: Boolean(baseline.messageId) && messages.some((message) => message.id === baseline.messageId),
		});
		if (transition.kind === "rebind") {
			if (positionedSendMessageRef.current === transition.previousId) positionedSendMessageRef.current = transition.nextId;
			const pending = pendingSendScrollRef.current;
			if (pending?.ownerKey === ownerKey && pending.messageId === transition.previousId) pending.messageId = transition.nextId;
			sendScrollRef.current.rebindMessage(transition.previousId, transition.nextId);
			return;
		}
		if (transition.kind === "reset") {
			if (positionedSendMessageRef.current === transition.previousId) positionedSendMessageRef.current = undefined;
			const pending = pendingSendScrollRef.current;
			if (pending?.ownerKey === ownerKey && pending.messageId === transition.previousId) pendingSendScrollRef.current = undefined;
			if (sendScrollRef.current.isTracking(transition.previousId)) sendScrollRef.current.reset();
		}
		// restorePhase 属于旧滚动器。单视口自己管理恢复；不能等一个永远不会结束的旧阶段。
		// 仍须由下方的提交 ID 匹配来授权回底，翻页与普通追加不取得跟随权。
		if (!flatTimelineRef.current && restorePhase !== "complete") {
			// 恢复/激活期间的用户提交暂存，恢复完成后补定位（DSH 新会话首发就走这条窗口）。
			// 仅在发送态 in-flight 时登记：读盘/投影填充历史也会改变末条 user id，
			// 没有在途提交时不能误判为一次发送（否则会重播历史定位）。
			if (sendMessageId) {
				const pending = pendingSendScrollRef.current;
				if (pending?.ownerKey === ownerKey) {
					// 宿主回填把乐观 id 换成投影 id 时沿用同一条挂起项。
					if (changed) pending.messageId = sendMessageId;
				} else if (sendingRequestId) {
					pendingSendScrollRef.current = { ownerKey, messageId: sendMessageId };
				}
			}
			return;
		}
		if (!sendMessageId) {
			pendingSendScrollRef.current = undefined;
			return;
		}
		if (positionedSendMessageRef.current === sendMessageId) return;
		const pending = pendingSendScrollRef.current;
		const pendingMatches = Boolean(pending && pending.ownerKey === ownerKey && pending.messageId === sendMessageId);
		// 无历史锚点的面板挂载时乐观气泡已在缓存（如引导页首发）：此前的 id 变化没人观察到，
		// 但发送态仍 in-flight 且 requestId 就是这条 user 消息，恢复完成后补一次定位。
		const submissionMatches = !restoreAnchor && sendingRequestId === sendMessageId && !changed;
		// 替换文件页也会改变最后一条 user id；
		// 仅匹配的提交可启动发送动画并重新取得跟随所有权。
		const submittedChange = changed && sendingRequestId === sendMessageId;
		if (!submittedChange && !pendingMatches && !submissionMatches) {
			if (pending?.ownerKey === ownerKey) pendingSendScrollRef.current = undefined;
			return;
		}
		pendingSendScrollRef.current = undefined;
		// Both viewports consume the same verified submission, never a disk-page replacement.
		if (flatTimelineRef.current) {
			positionedSendMessageRef.current = sendMessageId;
			flatTimelineRef.current.followLatest();
			return;
		}
		const timeline = timelineRef.current;
		if (!timeline) return;
		positionedSendMessageRef.current = sendMessageId;
		sendScrollRef.current.pin(timeline, sendMessageId, {
			onStart: () => {
				// 先立标记再滚：TurnRow 的折叠 effect 与本动画跑在同一帧窗口里，
				// 标记晚一步就会漏掉这次折叠。
				setSendPinAnimating(true);
				invalidateHistoryBrowsing();
				scrollerScrollApiRef.current?.restoreAt(timeline.scrollTop);
				autoScrollRef.current = false;
				setAutoScroll(false);
				setShowScrollToBottom(false);
			},
			onComplete: () => {
				setSendPinAnimating(false);
				if (ownerKeyRef.current !== ownerKey) return;
				autoScrollRef.current = true;
				setAutoScroll(true);
				setShowScrollToBottom(false);
				void scrollerScrollApiRef.current?.scrollToBottom({ animation: "instant" });
			},
			// 用户滚动 / 切会话 / 下一次 pin 打断：不留标记，否则折叠会被无限期推迟。
			onCancel: () => setSendPinAnimating(false),
			isFollowing: () => autoScrollRef.current,
			markProgrammaticScroll,
			clearProgrammaticScroll: clearProgrammaticTimelineScroll,
		});
		// 短会话 / 行未挂载 / 距离为 0 时 pin 可能一次都不动画就返回（不触发 onStart）：
		// 同步结算标记，避免残留 true。
		if (!sendScrollRef.current.isAnimating) setSendPinAnimating(false);
	}, [clearProgrammaticTimelineScroll, invalidateHistoryBrowsing, markProgrammaticScroll, sessionId, ownerKey, restoreAnchor, restorePhase, sendMessageId, setSendPinAnimating]);
	useEffect(
		() => () => {
			pendingSendScrollRef.current = undefined;
			positionedSendMessageRef.current = undefined;
			sendScrollRef.current.reset();
		},
		[],
	);

	const readPinnedMessageIds = () => [browsePinRef.current?.messageId, ...pagePins.current.map((pin) => pin.messageId)].filter((id): id is string => Boolean(id));
	return { flatTimelineRef, scrollToBottom, scrollTimelineBy, pinViewportAfterPrepend, captureBrowsePin, pinBrowseRow, readPinnedMessageIds, setAutoScrollFromScroller };
}
