import { type Atom } from "jotai";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { ChatMessage } from "../../../../../shared/types";
import { type SessionScrollAnchor, type SessionSendState } from "../../../atoms";
import type { MessageScrollerScrollApi } from "../../../components/agents/message-scroller";
import { browsePinScrollTop, isStaleBrowsePin, resolvePinnedRowFallback, shouldCompensateBrowsePin, type BrowsePin } from "../../timeline/browsePin";
import { latestConfirmedUserMessageId, latestUserMessage, resolveSendBaselineTransition, type SendMessageBaseline, type SendScrollPositioner } from "../../timeline/sendScroll";
import { shouldIgnoreFollowReport } from "../../timelineJumpGuard";
import type { VisibleTimelineRow } from "../../timeline/useVisibleTimelineRows";
import { findBrowsePin } from "./timelineSurfacePolicy";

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
	scrollToBottom: () => void;
	scrollTimelineBy: (deltaY: number) => void;
	pinViewportAfterPrepend: (nextTop: number) => void;
	captureBrowsePin: (freeze: boolean) => void;
	pinBrowseRow: () => void;
	/** 标记「这一帧刚插入过内容」：钉行可能已被虚拟器回收，此时按容器高度差补偿一次。 */
	markViewportInsert: () => void;
	/**
	 * 「这一帧内容几何变了」（ResizeObserver / scroll）：复用 MessageScroller 的几何订阅，
	 * 让补偿发生在 DOM 已更新的那一帧，而不是早一帧量到旧位置。
	 */
	notifyGeometryChange: () => void;
	setAutoScrollFromScroller: (following: boolean, userRelock?: boolean) => void;
	/** 加载事务期间锁住视口：记下读者正在看的那一行，每帧无条件对齐回去，结束再解锁。 */
	lockViewport: () => void;
	unlockViewport: () => void;
	/**
	 * 「用户刚接管了视口」（键盘输入 / 主动滚动）：记下时刻，并放弃当前钉行——
	 * 旧钉行不再代表他在读哪一行，留着会让下一次补偿把他拉回去。
	 */
	markUserInput: () => void;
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

	const scrollToBottom = useCallback(() => {
		const requestOwnerKey = ownerKey;
		if (ownerKeyRef.current !== requestOwnerKey) return;
		// 原子回底事务：旧历史浏览周期的扩窗批次、锚点与迟到分页的呈现动作全部作废。
		// 必须同步完成，不能依赖下一帧的 state effect——回底收回 6→3 轮窗口会立刻
		// 触发一次大幅 scrollTop clamp 并派发 scroll；若此刻仍有在途 rAF 扩窗或
		// 待消费批次，会把刚收回的窗口又扩回去（「回底按钮连点无效」的直接根因）。
		// 回底结束补页保位，旧消息不能在下一次布局时重新接管视口。
		viewportLockRef.current = null;
		invalidateHistoryBrowsing();
		// 显式点击「回到底部」必须清掉发送定位残留垫片（cancel() 为防上滚 clamp 会保留留白，
		// 但点回底按钮就是要看对话真实末尾，不该滚进一片空白垫片里）。
		sendScrollRef.current.reset();
		settleScrollCancelRef.current?.();
		settleScrollCancelRef.current = undefined;
		markProgrammaticScroll();
		autoScrollRef.current = true;
		setAutoScroll(true);
		setShowScrollToBottom(false);
		// 先在点击这一帧到达底部，再由引擎跟随收窗后的高度变化。
		const timeline = timelineRef.current;
		if (timeline) timeline.scrollTop = timeline.scrollHeight;
		void scrollerScrollApiRef.current?.scrollToBottom({ animation: "instant" });
	}, [invalidateHistoryBrowsing, markProgrammaticScroll, ownerKey]);

	/**
	 * The outline rail is a sibling of the scroll viewport, so its wheel event
	 * needs to be forwarded here for the existing scroll lifecycle to observe it.
	 */
	const scrollTimelineBy = useCallback(
		(deltaY: number) => {
			const requestOwnerKey = ownerKey;
			if (!Number.isFinite(deltaY) || deltaY === 0 || ownerKeyRef.current !== requestOwnerKey) return;
			const api = scrollerScrollApiRef.current;
			if (api) {
				api.scrollByWheel(deltaY);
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
				api.restoreAt(nextTop);
				return;
			}
			const timeline = timelineRef.current;
			if (timeline) timeline.scrollTop = nextTop;
		},
		[markProgrammaticScroll],
	);

	const captureBrowsePin = useCallback((freeze: boolean) => {
		if (skipBrowsePinRef.current || autoScrollRef.current) return;
		const next = findBrowsePin(timelineRef.current, readVisibleRowsRef.current());
		if (!next) return;
		browsePinRef.current = next;
		if (freeze) browsePinFrozenRef.current = true;
	}, []);

	/**
	 * 浏览态钉行：上方长高后把冻住的那一轮拉回 expectedViewportTop。
	 * 必须走 restoreAt。人手滚动不走这里（只更新 expected，见 handleTimelineScroll）。
	 */
	/**
	 * 钉住的行在文档里的坐标（相对内容顶）。用来分辨两种大漂移：用户滚动不改它，
	 * 上方插入内容会把它整体推走。每帧更新，没有上一帧时是 null。
	 */
	const pinRowDocTopRef = useRef<number | null>(null);
	/**
	 * 加载事务期间锁住视口：记下读者正在看的那一行和它相对视口的位置，
	 * 每帧无条件把它对齐回去。加载会分多帧插入/测量，靠「漂移超阈值才补」永远会看到跳；
	 * 锁定后视角不动，等到加载结束再解锁（用户报「一加载页面就乱跳」）。
	 */
	const viewportLockRef = useRef<{ messageId: string; expectTop: number } | null>(null);
	/** 最近一次真实 wheel/touch 输入的时间：用户自己在滚时，任何位置补偿都要让路。
	 *  否则「加载中 + 用户滚动」同时发生，补偿会把人拽回去——实测就是「一滚动界面乱跳，看不到内容」。 */
	const lastUserInputAtRef = useRef(0);
	/** 当前钉住的行是否被测到过：区分「虚拟器回收」与「永远挂不出来」。 */
	const pinRowSeenRef = useRef(false);
	// 仅补页期间跟踪异步排版，手动操作或切换会话立即释放。
	const insertRowAnchorRef = useRef<(() => void) | null>(null);
	useLayoutEffect(() => () => insertRowAnchorRef.current?.(), [ownerKey]);
	/** 上面两个状态属于哪一行：换行就重置。 */
	const pinRowIdRef = useRef<string | null>(null);
	const pinBrowseRow = useCallback(() => {
		// 消费式读取放在最前面：本函数任何一条出口都算结算了这一帧的插入标记。
		// 标记由 consumeExpandBatch 每帧置 true（只要有 pending），所以这里清掉不会
		// 永久丢信号 —— 下一帧还在扩窗就会重新置上。
		// 清在出口之外是必须的：只清某几条分支，正常路径（扩窗帧最常见）和
		// skip/autoScroll 提前 return 都会把 true 留到下一帧，那一帧若因 Markdown 异步
		// 长高把钉行挤出虚拟区，就会把「内容自己长高」误判成「正在扩窗插入」并补一次。
		// 贴底（autoScroll）与 skip 本来就不该补偿，清标记正是结算这件事的写法。
		const expanding = expandInsertedRef.current;
		expandInsertedRef.current = false;
		{
			// 加载事务锁：无条件把读者正在看的那一行对齐回原位，然后结束这一帧。
			const lock = viewportLockRef.current;
			const tl = timelineRef.current;
			if (lock && tl) {
				const current = measurePinnedRowTop(tl, lock.messageId);
				if (current !== null && Math.abs(current - lock.expectTop) > 0.5) {
					pinViewportAfterPrepend(tl.scrollTop + (current - lock.expectTop));
				} else if (current === null) {
					// 钉住的行被虚拟器回收：退回按容器高度差对齐。
					const previous = pinFallbackHeightRef.current;
					const next = tl.scrollHeight;
					if (previous > 0 && Math.abs(next - previous) > 0.5) pinViewportAfterPrepend(tl.scrollTop + (next - previous));
					pinFallbackHeightRef.current = next;
				}
				return;
			}
		}
		// 用户刚动过滚轮/触摸（300ms 内）：这时屏幕上发生的是他自己在滚，任何补偿都会变成「乱跳」。
		if (performance.now() - lastUserInputAtRef.current < 300) return;
		const geometryTick = geometryTickRef.current;
		geometryTickRef.current = false;
		// 贴底与发送动画期间一律不补；跳转中不补，除非是尺寸变化帧（geometryTick）。
		if (autoScrollRef.current || sendScrollRef.current.isAnimating) return;
		if (skipBrowsePinRef.current && !geometryTick) return;
		const pin = browsePinRef.current;
		const timeline = timelineRef.current;
		if (!pin || !timeline) return;
		const currentTop = measurePinnedRowTop(timeline, pin.messageId);
		const nextHeight = timeline.scrollHeight;
		// 钉换到另一行：那个目标还没被测到过，不能沿用上一行的「见过」结论，
		// 否则一条永远挂不出来的行也会被当成「虚拟器回收」而持续补偿。
		if (pinRowIdRef.current !== pin.messageId) {
			pinRowIdRef.current = pin.messageId;
			pinRowSeenRef.current = false;
			pinRowDocTopRef.current = null;
		}
		// 钉行不在 DOM（虚拟区外的行不渲染，扩窗分帧期间常见）：按容器高度差兜底。
		// 必须放在 shouldCompensateBrowsePin 之前 —— 它在 currentViewportTop === null
		// 时返回 false（browsePin.ts:shouldCompensateBrowsePin），放在后面就是死代码。
		if (currentTop === null) {
			const delta = resolvePinnedRowFallback({
				expanding,
				previousHeight: pinFallbackHeightRef.current,
				nextHeight,
				viewportHeight: timeline.clientHeight,
				rowSeenBefore: pinRowSeenRef.current,
			});
			// 更新点必须在所有出口之前，否则 shouldCompensate 早退后高度基准停在很早的值，
			// 下一次 null 会把已经补过的量再补一遍。
			pinFallbackHeightRef.current = nextHeight;
			if (delta !== null) pinViewportAfterPrepend(timeline.scrollTop + delta);
			return;
		}
		pinFallbackHeightRef.current = nextHeight;
		pinRowSeenRef.current = true;
		if (
			!shouldCompensateBrowsePin({
				following: autoScrollRef.current,
				currentViewportTop: currentTop,
				expectedViewportTop: pin.expectedViewportTop,
			})
		) {
			return;
		}
		// 大漂移要能分清成因：用户自己滚过要放弃旧偏移，上方插入内容则是行被动被推走、必须补。
		// 只看漂移量的旧闸门会把后者也当成前者，把期望偏移改写成错位后的值（实测 exp 0 →
		// -4302，跳转后被推走 44 轮）。容器高度不能当判据：估值换实测会让总高先增后减，
		// 实测失败帧的基准 20251 比当前 20213 还大 38px，4302px 的被动位移就被漏掉了。
		const rowDocTop = currentTop + timeline.scrollTop;
		const prevDocTop = pinRowDocTopRef.current;
		pinRowDocTopRef.current = rowDocTop;
		if (
			// 显式跳转锁定的消息只由真实输入解除，布局位移不表示用户改变了阅读位置。
			!browsePinFrozenRef.current &&
			!expanding &&
			isStaleBrowsePin({
				driftPx: currentTop - pin.expectedViewportTop,
				rowDocShiftPx: prevDocTop === null ? null : rowDocTop - prevDocTop,
				viewportHeight: timeline.clientHeight,
			})
		) {
			browsePinRef.current = { messageId: pin.messageId, expectedViewportTop: currentTop };
			return;
		}
		pinViewportAfterPrepend(browsePinScrollTop(timeline.scrollTop, currentTop, pin.expectedViewportTop));
		const after = measurePinnedRowTop(timeline, pin.messageId);
		if (after !== null) {
			browsePinRef.current = { messageId: pin.messageId, expectedViewportTop: after };
		}
	}, [pinViewportAfterPrepend]);

	const setAutoScrollFromScroller = useCallback(
		(following: boolean, userRelock = false) => {
			// 普通跟随快照不能覆盖跳转或浏览钉。引擎确认读者主动回底后，才允许结束这些事务。
			if (!userRelock && shouldIgnoreFollowReport(following, Boolean(pendingJumpRef.current), browsePinRef.current !== null)) return;
			// stopScroll 的迟到 onFollowChange(false) 不得覆盖发送动画的恢复跟随。
			if (sendScrollRef.current.isAnimating) return;
			// 从历史浏览回到跟随时，先同步关闭旧浏览事务；不能等 autoScroll effect，
			// 否则同一帧内的扩窗 rAF 或迟到分页仍可覆盖这次重锁。
			if (following && !autoScrollRef.current && !browsePinRef.current) invalidateHistoryBrowsing();
			autoScrollRef.current = following;
			setAutoScroll(following);
			setShowScrollToBottom(!following);
		},
		[invalidateHistoryBrowsing],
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
		if (restorePhase !== "complete") {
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

	/**
	 * 尺寸变化帧：几何订阅方（MessageScroller geometry）在内容高度/位置变化时置位。
	 * 只允许这一帧越过「用户上滚就不补」的早退——此刻 DOM 已更新，实测补偿不会多推。
	 */
	const geometryTickRef = useRef(false);
	const notifyGeometryChange = useCallback(() => {
		geometryTickRef.current = true;
	}, []);
	const markViewportInsert = useCallback(() => {
		// 插入（补页/扩窗）当帧：钉行可能已被虚拟器回收，measure 拿不到位置。
		// 置上 insert 标记，pinBrowseRow 的 fallback 分支才会按容器高度差补一次 ——
		// 否则那一帧没人补，可见行先掉一页高度再被下一帧补回来（实测 120px 台阶）。
		expandInsertedRef.current = true;
		// 钉行可能已被虚拟器回收：先记下一条可见行的文档坐标，插入后按它的真实位移精确补。
		const timeline = timelineRef.current;
		insertRowAnchorRef.current?.();
		if (timeline && typeof ResizeObserver !== "undefined" && !autoScrollRef.current && !skipBrowsePinRef.current) {
			const box = timeline.getBoundingClientRect();
			for (const row of timeline.querySelectorAll<HTMLElement>("[data-message-id]")) {
				const rect = row.getBoundingClientRect();
				if (rect.bottom <= box.top || rect.top >= box.bottom) continue;
				const id = row.dataset.messageId;
				if (!id) continue;
				const expected = rect.top - box.top;
				const owner = ownerKeyRef.current;
				const observer = new ResizeObserver(() => {
					if (insertRowAnchorRef.current !== stop) return;
					if (owner !== ownerKeyRef.current || autoScrollRef.current || skipBrowsePinRef.current || sendScrollRef.current.isAnimating) return stop();
					const current = timeline.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
					if (!current) return;
					const delta = current.getBoundingClientRect().top - timeline.getBoundingClientRect().top - expected;
					if (Math.abs(delta) > 0.5) pinViewportAfterPrepend(timeline.scrollTop + delta);
				});
				function stop() {
					observer.disconnect();
					clearTimeout(timer);
					if (insertRowAnchorRef.current === stop) insertRowAnchorRef.current = null;
				}
				const timer = setTimeout(stop, 2500);
				insertRowAnchorRef.current = stop;
				for (const child of timeline.children) observer.observe(child);
				break;
			}
		}
	}, []);
	const markUserInput = useCallback(() => {
		lastUserInputAtRef.current = performance.now();
		viewportLockRef.current = null;
		insertRowAnchorRef.current?.();
		// 跳转与补页的旧位置都必须让位于这次输入。
	}, []);
	const lockViewport = useCallback(() => {
		const tl = timelineRef.current;
		const pin = browsePinRef.current;
		if (!tl) return;
		const target = pin ?? findBrowsePin(tl, readVisibleRowsRef.current());
		if (!target) return;
		viewportLockRef.current = { messageId: target.messageId, expectTop: target.expectedViewportTop };
	}, []);
	const unlockViewport = useCallback(() => {
		viewportLockRef.current = null;
	}, []);
	return { scrollToBottom, scrollTimelineBy, pinViewportAfterPrepend, captureBrowsePin, pinBrowseRow, markViewportInsert, notifyGeometryChange, setAutoScrollFromScroller, markUserInput, lockViewport, unlockViewport };
}
