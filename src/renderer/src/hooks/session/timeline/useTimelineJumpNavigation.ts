import { type Dispatch, type RefObject, type SetStateAction, useCallback, useEffect, useRef } from "react";
import type { ChatMessage } from "../../../../../shared/types";
import type { MessageScrollerScrollApi } from "../../../components/agents/message-scroller";
import { isPendingRailItemId, pendingEntryIdOf } from "../../../components/session/timeline/outlineRailTicks";
import { resolveJumpFallbackEntry } from "../../../components/session/timeline/jumpWindowPolicy";
import { planJumpSettleStep } from "../../../components/session/timeline/jumpSettle";
import { pickJumpFocusElement, pickJumpFocusRect, resolveJumpMessageIndex, resolveJumpScrollTarget } from "../../../components/session/timeline/jumpTarget";
import { revealInNestedScrollers } from "../../../components/session/timeline/nestedScrollerReveal";
import type { BrowsePin } from "../../timeline/browsePin";
import { shouldDeferJumpUntilLoaded } from "../../timeline/timelineRevealChannel";

/** 挂起跳转的请求：expandAttempts / loadAttempts 是两套防呆预算，nonce 保证重复点击也重跑 effect。 */
export type TimelineJumpRequest = {
	messageId: string;
	expandAttempts: number;
	loadAttempts: number;
	nonce: number;
	/** 命中片段（会话内查找给的摘要）：有它就把落位对准片段而不是行顶，见 pickJumpFocusElement。 */
	focusText?: string;
	/** 已向目标所在轮发出展开请求，避免每次 effect 重复写 atom。 */
	revealRequested?: boolean;
	/** 目标轮已挂载但折叠揭示仍在提交，最多等待若干帧。 */
	domWaitFrames?: number;
	/** 已经按 entryId 取过一次页：失败也不再取，交给扩窗与放弃（否则每次 effect 重跑都发一次 IPC）。 */
	pageFetched?: boolean;
	/** 已经真正发起的取页次数（被拒/失败也算一次，但允许再试到上限）。 */
	pageAttempts?: number;
	/** 精确条目 IPC 持有请求，直至响应提交或失败。 */
	pageFetching?: boolean;
	/** 目录第 N 条给出的名次（0 起）。有它就走跳表名次通道，不再依赖 entryId 解析。 */
	/** 目录中的 0 起名次，交给跳表分页器做绝对定位。 */
	jumpRank?: number;
};
export type TaggedTimelineJumpRequest = { ownerKey: string; value: TimelineJumpRequest };

export interface TimelineJumpNavigationOptions {
	ownerKey: string;
	ownerKeyRef: RefObject<string>;
	timelineRef: RefObject<HTMLElement | null>;
	combinedMessages: ChatMessage[];
	scrollerScrollApiRef: RefObject<MessageScrollerScrollApi | null>;
	browsePinRef: RefObject<BrowsePin | null>;
	browsePinFrozenRef: RefObject<boolean>;
	skipBrowsePinRef: RefObject<boolean>;
	/** 用户在跳转收敛期间真动手了（引擎上报的真实输入），循环下一帧就收手。主 hook 的
	 *  滚动意图入口也会置它（用户真动手就该放弃纠偏），所以 ref 由主 hook 持有。 */
	jumpSettleInterruptedRef: RefObject<boolean>;
	jumpNonceRef: RefObject<number>;
	hasEarlierPages: boolean;
	hasNewerPages?: boolean;
	loadSearchContext?: () => void;
	/** 跳转落位后补齐上方一页（复用分页入口，保持当前视口）；命中前后的上下文才连续。 */
	backfillEarlier?: () => void;
	isSurfaceLoading: boolean;
	escapeAutoScroll: () => void;
	markProgrammaticScroll: (durationMs?: number) => void;
	highlightMessage: (element: HTMLElement, expectedOwnerKey: string) => void;
	requestTimelineReveal: (messageId: string) => void;
	clearTimelineReveal: () => void;
	setShowScrollToBottom: (show: boolean) => void;
	setPendingJump: Dispatch<SetStateAction<TaggedTimelineJumpRequest | undefined>>;
}

export interface TimelineJumpNavigation {
	jumpToMessage: (messageId: string, focusText?: string, jumpRank?: number) => void;
	/** 落位到目标行（定位 + 交给收敛循环），pendingJump effect 与刻度点击共用。 */
	scrollJumpTargetIntoView: (timeline: HTMLElement, element: HTMLElement) => void;
	settleJumpTarget: (timeline: HTMLElement, messageId: string, focusText?: string) => void;
	/** 目标节点挂不出来时的兜底落点（落到包含它的那一轮）。 */
	findFallbackJumpRow: (messageId: string) => HTMLElement | null;
}

/**
 * 刻度跳转的落位与收敛（2026-12 从 useSessionTimelineController 提出）。
 *
 * 三件事：把目标滚到视口顶（restoreAt，不用 scrollIntoView）、落位后逐帧按实测漂移
 * 纠偏直到收敛、以及目标挂不出来时退到包含它的轮次行。策略判据仍是纯函数
 * （jumpTarget / jumpSettle / jumpWindowPolicy），这里只做 DOM 编排；行为与搬迁前逐行一致。
 */
export function useTimelineJumpNavigation(options: TimelineJumpNavigationOptions): TimelineJumpNavigation {
	const {
		ownerKey,
		ownerKeyRef,
		timelineRef,
		combinedMessages,
		scrollerScrollApiRef,
		browsePinRef,
		browsePinFrozenRef,
		skipBrowsePinRef,
		jumpSettleInterruptedRef,
		jumpNonceRef,
		hasEarlierPages,
		hasNewerPages,
		loadSearchContext,
		isSurfaceLoading,
		escapeAutoScroll,
		markProgrammaticScroll,
		highlightMessage,
		requestTimelineReveal,
		clearTimelineReveal,
		setShowScrollToBottom,
		setPendingJump,
	} = options;

	/**
	 * 跳转落位：计算目标相对时间线的偏移并原子定位（restoreAt = 定位 + 解锁锁底
	 * + 取消在途动画）。不用 scrollIntoView：它会级联滚动所有祖先容器，且 smooth
	 * 动画会与贴底引擎/扩窗布局竞争——跟随态下点刻度「看似没反应、再点一次才生效」
	 * 的直接根因就是贴底引擎把 smooth 滚动拽了回去。
	 *
	 * 但「不走 scrollIntoView」不等于「可以忽略嵌套窗口」：过程组组体是限高视口，目标行
	 * 即使布局正常也可能被组体裁掉（实测可见高度 0px）。所以先由内向外把目标露出来，
	 * 再算会话偏移——否则就是「跳到一条空白」。内层必须走它自己注册的 restoreAt（见
	 * nestedScrollerReveal 的头注释），不能裸写 scrollTop。
	 */
	const scrollJumpTargetIntoView = useCallback(
		(timeline: HTMLElement, element: HTMLElement) => {
			revealInNestedScrollers(element, timeline);
			const elementTop = element.getBoundingClientRect().top - timeline.getBoundingClientRect().top + timeline.scrollTop;
			// 目标可能落在「执行过程」组里：组头对齐视口顶，同一轮的提问行就被切到视口上方
			//（2026-12 实测：组头在 0px，question-30 在 -111px，用户看到的是「跳到下一轮去了」）。
			// 落位时把所属提问行一起带进视口：目标在组内就向上让出提问行，使它落在视口内。
			// entry-60 这类「执行过程」组头没有 .user-turn 祖先：提问行是它的兄弟节点，
			// 挂在同一个 .turn-row 下。所以先找所属轮，再在那一轮里取提问行。
			const ownerRow = element.closest<HTMLElement>(".turn-row");
			const ownerTurn = ownerRow?.querySelector<HTMLElement>(".user-turn") ?? element.closest<HTMLElement>(".user-turn");
			const ownerTop = ownerTurn && ownerTurn !== element ? ownerTurn.getBoundingClientRect().top - timeline.getBoundingClientRect().top + timeline.scrollTop : null;
			const anchorTop = ownerTop !== null && ownerTop < elementTop ? ownerTop : elementTop;
			markProgrammaticScroll();
			const api = scrollerScrollApiRef.current;
			if (api?.restoreAt) {
				api.restoreAt(Math.max(0, anchorTop));
			} else {
				// 引擎尚未挂上（会话切换首帧等）时回退原生定位
				timeline.scrollTop = Math.max(0, anchorTop);
			}
		},
		[markProgrammaticScroll],
	);
	/**
	 * 落位之后的收敛纠偏（闭环）。
	 *
	 * 落位那一刻读到的位置只反映「当时的」布局：上方未挂载行的估算高度还没被实测替换、
	 * 扩窗/补页批次还在往上插行、浏览器还把 scrollTop 截在旧的 maxScrollTop 上。
	 * 于是用户看到的是「跳了一段、没到」，只能再点一次刻度、再点一次（真机原话：
	 * 「都要点很多次」「我希望一次性跳转过去」）。
	 *
	 * 这里每帧重测目标行相对视口顶的漂移（正 = 目标在下面），偏了就把 scrollTop 加上漂移
	 * 再落一次，直到 |漂移| <= 1px。位移量不是瞎试：每一帧都按实测值修正，误差单调收敛。
	 * 停的判据有三条（帧数 24 / 600ms / 用户动手），判定本身是纯函数见 jumpSettle.ts。
	 */
	const jumpSettleCancelRef = useRef<(() => void) | null>(null);
	const contextLoader = useRef(loadSearchContext);
	contextLoader.current = loadSearchContext;
	const cancelJumpSettle = useCallback(() => {
		const cancel = jumpSettleCancelRef.current;
		jumpSettleCancelRef.current = null;
		cancel?.();
	}, []);
	const settleJumpTarget = useCallback(
		(timeline: HTMLElement, messageId: string, focusText?: string) => {
			cancelJumpSettle();
			const startedAt = performance.now();
			let frames = 0;
			let requestedContext = false;
			let frame = 0;
			// 「人动手了」只认引擎判定过的真实输入（wheel/触摸/键盘），见 setUserScrollIntent。
			// 不在这里自己挂 wheel/pointer 监听：那是 2026-09 已经拆掉的完结定位取消链的形状，
			// 而且分不清「用户滚了」与「浏览器为锚定自行修正了 scrollTop」——后者恰恰是本循环
			// 要补的那种漂移，误判成用户动手就等于这次跳转不修了。
			jumpSettleInterruptedRef.current = false;
			// 先把浏览钉钉在目标行：钉行会被 VirtualRunList 的 pinnedRunKeys 强制挂载
			// （rangeExtractor），收敛期间目标行不会因为视口重算被卸载 —— 卸载就等于
			// 再也测不到漂移，这次跳转半途而废。钉的期望偏移 0 与本循环同一个不动点
			// （目标行对齐视口顶），两者的补偿方向一致，不会互相拉扯。
			browsePinRef.current = { messageId, expectedViewportTop: 0 };
			browsePinFrozenRef.current = true;
			const stop = () => {
				if (frame) cancelAnimationFrame(frame);
				frame = 0;
			};
			const step = () => {
				frame = 0;
				// 读者接管后，旧跳转不能再展开文字、移动内层滚动条或重设阅读位置。
				const interrupted = jumpSettleInterruptedRef.current;
				const row = interrupted ? null : (timeline.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`) as HTMLElement | null);
				// 折叠预览外的文字也有坐标。展开后再量，避免把被裁掉的行当成可见行。
				if (row && focusText && !interrupted) {
					row.querySelector(".user-turn-text")?.dispatchEvent(new Event("timeline-reveal-match"));
				}
				if (row) revealInNestedScrollers(row, timeline);
				// height <= 0 = 没被布局（折叠区里 display:none、或正在卸载）：它的 rect 全是 0，
				// 拿去算漂移会得出一个巨大的负数，把视口滚到莫名其妙的位置。当作量不到处理。
				const focusRect = row && focusText ? pickJumpFocusRect(row, focusText, timeline.clientHeight) : null;
				const rowRect = row?.getBoundingClientRect();
				const anchorRect = focusRect ?? rowRect;
				// 命中行留出上边距，滚动取整后仍能看清首行。布局变化时保持同一偏移。
				const inset = focusRect ? 12 : 0;
				const expectedViewportTop = rowRect && focusRect ? rowRect.top - focusRect.top + inset : 0;
				if (focusRect) browsePinRef.current = { messageId, expectedViewportTop };
				const driftPx = anchorRect && anchorRect.height > 0 ? anchorRect.top - timeline.getBoundingClientRect().top - inset : null;
				const decision = planJumpSettleStep({
					driftPx,
					frames,
					elapsedMs: performance.now() - startedAt,
					interrupted: jumpSettleInterruptedRef.current,
					waitingForFocus: Boolean(focusText) && !focusRect,
				});
				if (decision.kind === "wait") {
					frames += 1;
					frame = requestAnimationFrame(step);
					return;
				}
				if (decision.kind !== "scroll") {
					if (jumpSettleCancelRef.current === stop) jumpSettleCancelRef.current = null;
					stop();
					// 跳转收敛结束即接管完成：必须清掉入口设下的 skip 标记。
					// 它只有「目标当时就在 DOM」那条分支才会复位；走 pendingJump 补页路径时不复位，
					// 于是从那一刻起 pinBrowseRow 的每条出口都被跳过 —— 钉在、补偿全不做。
					// 实测：跳转第 100 轮后上方插入 4302px，视口停在第 144 轮再也回不来。
					skipBrowsePinRef.current = false;
					// 命中行对齐视口顶部时，消息顶部可能在视口上方。
					if (decision.kind === "settled" && row) {
						browsePinRef.current = { messageId, expectedViewportTop };
						browsePinFrozenRef.current = true;
					} else if (decision.kind === "give-up" && decision.reason === "interrupted") {
						// 用户主动滚动后，后续布局变化不应再把视口拉回跳转目标。
						browsePinRef.current = null;
						browsePinFrozenRef.current = false;
					}
					// frames / timeout 保留钉行：那是「没追完」而不是「追不到」，下一次点击能接上。
					return;
				}
				frames += 1;
				markProgrammaticScroll();
				const apiAfter = scrollerScrollApiRef.current;
				const next = Math.max(0, timeline.scrollTop + decision.delta);
				// 跳转页在目标轮结束。仅当命中行受页尾限制时补读一次，不把定位当作连续下翻。
				if (focusRect && !requestedContext && next > timeline.scrollHeight - timeline.clientHeight + 1 && contextLoader.current) {
					requestedContext = true;
					contextLoader.current();
				}
				if (apiAfter?.restoreAt) apiAfter.restoreAt(next);
				else timeline.scrollTop = next;
				frame = requestAnimationFrame(step);
			};
			jumpSettleCancelRef.current = stop;
			frame = requestAnimationFrame(step);
		},
		[cancelJumpSettle, markProgrammaticScroll],
	);
	// 切会话/卸载时别让上一段收敛循环继续改写新会话的滚动位置。
	useEffect(() => cancelJumpSettle, [ownerKey, cancelJumpSettle]);

	const jumpToMessage = useCallback(
		(messageId: string, focusText?: string, jumpRank?: number) => {
			// 大纲里的占位刻度给的是 outline-pending:<entryId>（轮次还没加载、没有投影消息 id）。
			// 不剥前缀，取页会把 "outline-pending:user-1" 当成 entryId 传给主进程，查不到 → 跳转放弃、视口留在原处。
			const targetMessageId = isPendingRailItemId(messageId) ? (pendingEntryIdOf(messageId) ?? messageId) : messageId;

			const requestOwnerKey = ownerKey;
			const timeline = timelineRef.current;
			if (!timeline || ownerKeyRef.current !== requestOwnerKey) return;
			// 新目标可能需要异步取页，先停止旧目标的逐帧定位。
			cancelJumpSettle();
			escapeAutoScroll();
			skipBrowsePinRef.current = true;
			browsePinRef.current = null;
			browsePinFrozenRef.current = false;
			// 入口给的是**会话文件条目 id**（会话内查找、刻度命中都是），不是投影消息 id。
			// 直接按 meta.entryId 认，不走「先在一堆已加载消息里查下标」那条路，
			// 目标没加载时必然 -1，于是掉进「补一页、看看在不在、不在再补」的逐页逼近。
			const index = resolveJumpMessageIndex(combinedMessages, { kind: "unknown", id: targetMessageId });
			const targetNodeId = index >= 0 ? combinedMessages[index].id : targetMessageId;
			if (index >= 0) {
				browsePinRef.current = { messageId: targetNodeId, expectedViewportTop: 0 };
				browsePinFrozenRef.current = true;
			}
			const existing = timeline.querySelector(`[data-message-id="${CSS.escape(targetNodeId)}"]`) as HTMLElement | null;
			if (existing) {
				skipBrowsePinRef.current = false;
				// 目标行在 DOM 里也可能被折叠挡住：轮内中间回答（.execution-interim）随「显示执行过程」
				// 收起时不渲染，只留组头。此时先请求该轮展开，再落位——否则 settle 会对齐到一个
				// 看不见内容的行，「跳转成功但看不到搜到的词」（2026-12 用户反馈「运行时跳转是乱的，上下文」）。
				// 必须在这一分支里请求：下面的 pendingJump 分支只管「目标还没挂上」，覆盖不到这里。
				requestTimelineReveal(targetNodeId);
				const target = resolveJumpScrollTarget(existing);
				// 命中片段优先（会话内查找）：让视口落在命中的那句上，而不是这条消息的开头。
				// 找不到片段就退回元素自身——旧行为，不会更差。
				const focusElement = focusText ? pickJumpFocusElement(target, focusText) : null;
				scrollJumpTargetIntoView(timeline, focusElement ?? target);
				settleJumpTarget(timeline, target.dataset.messageId ?? targetNodeId, focusText);
				// 落位后若还有更早历史，补一页让命中前后的对话连续（按钮/自动加载同一入口）。
				if (hasEarlierPages) options.backfillEarlier?.();
				highlightMessage(target, requestOwnerKey);
				// 不在这里 clearTimelineReveal：请求刚写进 atom，清掉就等于没请求（TurnRow 的 effect
				// 还没跑）。展开后 settle 每帧按 focusText 重测漂移，会把视口再对到命中的那句上；
				// 请求的生命周期交给下一次跳转（下面的 pendingJump 分支）与切会话。
				// 浏览钉交给 settleJumpTarget：它在收敛后把钉钉到目标行（偏移 0）。
				// 这里同步建钉会用到上一帧的可见行快照（新挂载的行还没进 IO 集合），
				// 钉错行反而会在下一次布局增高时把视口拽回跳转前的位置。
				return;
			}
			// 命中可能在已完成轮的「执行过程」折叠区里：Radix 收起会把中间回答/工具整块卸载，
			// 扩窗（只多挂轮次）永远挂不出这些节点。先请求包含它的 TurnRow 展开折叠，
			// 再由下面的 pendingJump 重试循环完成落位。
			if (index >= 0) requestTimelineReveal(targetNodeId);
			const hasMorePages = hasEarlierPages || Boolean(hasNewerPages);
			// 冷会话（消息还没上屏 / 首屏仍在加载）里 index<0 不等于「目标不存在」：挂起跳转，
			// 等数据到达后由 pendingJump effect 落位。旧实现这里直接 return，宿主插件按 entryId
			// 导航到尚未加载完消息的会话时静默失效（#401 复审 P0）。
			if (index < 0 && !hasMorePages && !shouldDeferJumpUntilLoaded({ targetIndex: index, messageCount: combinedMessages.length, surfaceLoading: isSurfaceLoading })) return;
			// 目标可能在贴底 turn 窗口外（先取消跟随以展开挂载），也可能在尚未加载的
			// 历史页里：挂起跳转，由 pendingJump effect 按策略补页/扩窗直到完成。
			setShowScrollToBottom(true);
			// 锚点窗口已直接挂载目标附近的固定半径，不再按目标距尾部扩整窗。
			jumpNonceRef.current += 1;
			setPendingJump({
				ownerKey: requestOwnerKey,
				value: { messageId: targetMessageId, focusText, jumpRank, expandAttempts: 0, loadAttempts: 0, nonce: jumpNonceRef.current },
			});
		},
		[cancelJumpSettle, clearTimelineReveal, combinedMessages, escapeAutoScroll, hasEarlierPages, hasNewerPages, highlightMessage, isSurfaceLoading, ownerKey, requestTimelineReveal, scrollJumpTargetIntoView, settleJumpTarget],
	);

	/**
	 * 目标节点挂不出来时的兜底落点：在已渲染的 [data-message-id] 里找包含目标（或离它最近且
	 * 在其之前）的那一轮，落到轮次行——折叠区没展开/超出单轮挂载预算时，至少停在正确的一轮，
	 * 而不是弹「未能跳转」。行长取子树里最靠前的消息下标：run.id 可能是思考组 id
	 * （msg-thinking-*）而不是消息 id，但行内渲染的节点一定是消息。
	 */
	const findFallbackJumpRow = useCallback(
		(messageId: string): HTMLElement | null => {
			const timeline = timelineRef.current;
			if (!timeline) return null;
			const targetIndex = resolveJumpMessageIndex(combinedMessages, { kind: "unknown", id: messageId });
			if (targetIndex < 0) return null;
			const indexById = new Map<string, number>();
			for (let index = 0; index < combinedMessages.length; index += 1) indexById.set(combinedMessages[index].id, index);
			const rows = new Map<HTMLElement, number>();
			for (const node of timeline.querySelectorAll<HTMLElement>("[data-message-id]")) {
				const id = node.getAttribute("data-message-id");
				if (!id) continue;
				// 思考组 id = msg-thinking-<消息 id>：降级到消息本身，避免整轮缺席兜底索引。
				const index = indexById.get(id) ?? (id.startsWith("msg-thinking-") ? indexById.get(id.slice("msg-thinking-".length)) : undefined);
				if (index === undefined) continue;
				const row = node.closest<HTMLElement>(".turn-row, .user-turn") ?? node;
				const current = rows.get(row);
				if (current === undefined || index < current) rows.set(row, index);
			}
			const entries = [...rows].map(([row, index]) => ({ row, index }));
			const picked = resolveJumpFallbackEntry(entries, targetIndex);
			return picked >= 0 ? entries[picked].row : null;
		},
		[combinedMessages],
	);

	return { jumpToMessage, scrollJumpTargetIntoView, settleJumpTarget, findFallbackJumpRow };
}
