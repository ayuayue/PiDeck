"use client";
// 基于 beui.dev/components/agents/message-scroller（2026-08 双轨收敛后的唯一实现）
// 滚动引擎替换为 use-stick-to-bottom（MIT，StackBlitz，src/lib/stick-to-bottom 本地移植）：
// 只有内容「增长」才锁底跟随，收缩保留当前视口（官方原版 RO 对收缩也追底，会触发
// 「收起思考后视口突兀弹到底部」的用户反馈 bug）；scrollApiRef 向时间线 controller /
// RPC 日志回底按钮暴露引擎 API（回底弹簧 / 原子恢复位置）。
// 注：beUI 原版的右侧消息导航 rail（PreviewRail）未保留——本项目从未挂载过
// navigation="rail"，属死代码；如未来需要导航轴，用 `npx shadcn add @beui/...` 重装。

import { useReducedMotion } from "motion/react";
import { type ComponentPropsWithRef, type Ref, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { isFollowEscapeEdge, isFollowSnapshotFresh, useStickToBottom, type ScrollToBottom, type ScrollByWheel, type ScrollIntentSource, type ScrollUserIntent, type StopScroll } from "@/lib/stick-to-bottom";
import { MessageScrollerGeometryContext, useMessageScrollerGeometry } from "./message-scroller-context";

/** 供时间线 controller 调用的引擎滚动 API（回底弹簧 / 原子恢复位置）。 */
export type MessageScrollerScrollApi = {
	scrollToBottom: ScrollToBottom;
	/** 原子恢复历史位置：定位 + 解锁锁底 + 取消在途动画（见引擎 restoreAt）。 */
	restoreAt: (scrollTop: number) => void;
	/** 解锁锁底并取消在途弹簧，发送置顶动画插入垫片前必须先调，否则 RO 会瞬间贴底。 */
	stopScroll: StopScroll;
	/** Routes wheel input from sibling controls through the stick-to-bottom engine. */
	scrollByWheel: ScrollByWheel;
};

export interface MessageScrollerProps extends ComponentPropsWithRef<"div"> {
	/** Keep streamed output pinned while the reader remains near the end. */
	followOutput?: boolean;
	/** Distance from the end that still counts as following the output. */
	followThreshold?: number;
	/** Smoothly follow growing content. */
	smooth?: boolean;
	/** Reports when the reader leaves or returns to the live edge. */
	onFollowChange?: (following: boolean) => void;
	/** 引擎上报的真实用户滚动意图（wheel/触摸/键盘/滚动条）。
	 *  布局 resize/动画/程序化定位不会上报。 */
	onUserScrollIntent?: (intent: ScrollUserIntent, source: ScrollIntentSource) => void;
	allowRelock?: boolean;
	/** Accessible label for the scrollable transcript. */
	label?: string;
	/** Marks the transcript as waiting for more streamed content. */
	busy?: boolean;
	viewportClassName?: string;
	contentClassName?: string;
	viewportRef?: Ref<HTMLElement>;
	/**
	 * 向时间线 controller 暴露 stick-to-bottom 引擎 API。
	 * 回底按钮应走弹簧 smooth，而不是原生 timeline.scrollTo。
	 */
	scrollApiRef?: Ref<MessageScrollerScrollApi | null>;
	viewportProps?: Omit<ComponentPropsWithRef<"section">, "children" | "className" | "ref">;
	contentProps?: Omit<ComponentPropsWithRef<"div">, "children" | "className" | "ref">;
	viewportOverlay?: MessageScrollerProps["children"];
}

export function MessageScroller({
	followOutput = true,
	followThreshold = 56,
	smooth = true,
	onFollowChange,
	onUserScrollIntent,
	allowRelock,
	label = "Conversation",
	busy,
	viewportClassName,
	contentClassName,
	viewportRef: externalViewportRef,
	scrollApiRef,
	viewportProps,
	contentProps,
	className,
	viewportOverlay,
	children,
	...props
}: MessageScrollerProps) {
	const reduce = useReducedMotion() ?? false;
	const viewportRef = useRef<HTMLElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	// 流式结束过渡（needsInstant）：busy（等待流式输出）true→false 后的窗口期内，
	// 内容增长追底用 instant 而非 smooth，避免最终文本长高触发平滑滚动动画造成跳屏。
	// 注意：busyEnding 必须是 state（不能用 ref）——useStickToBottom 每次渲染读 options，
	// ref 变化不触发渲染，resize 不会随过渡窗口切换。
	const [busyEnding, setBusyEnding] = useState(false);
	const busyEndingTimerRef = useRef<number | undefined>(undefined);
	const { onScroll: onViewportScroll, onWheel: onViewportWheel, onTouchStart: onViewportTouchStart, onKeyDown: onViewportKeyDown, ...restViewportProps } = viewportProps ?? {};

	// ── 滚动引擎：use-stick-to-bottom（弹簧物理 + 锁底/逃逸 + 350ms 保留期）──
	// smooth=false 或 reduced-motion 时 resize 用 instant（与旧手写逻辑等价）。
	// 流式期间不再因 busy 一刀切 instant：逐行增高走弹簧，才有「流体上移」。
	// 工具卡/折叠/插件切全量那种几百 px 跳变由 instantResizeThreshold（28）同步 instant，
	// 避免弹簧「先撑上去再弹回」。busyEnding 只覆盖流结束 150ms，防收尾长高跳屏。
	const stick = useStickToBottom({
		initial: "instant",
		resize: busyEnding || reduce || !smooth ? "instant" : "smooth",
		instantResizeThreshold: 28,
		onUserIntent: onUserScrollIntent,
		allowRelock,
	});
	// 解构出稳定引用：stick 每次渲染是新对象，effect 依赖不能直接用它。
	const engineScrollRef = stick.scrollRef;
	const engineContentRef = stick.contentRef;
	const engineScrollToBottom = stick.scrollToBottom;
	const engineIsAtBottom = stick.isAtBottom;
	// state 是引擎内的可变单例（useMemo([])），isAtBottom 字段始终反映引擎当前实况，
	// 不随 React 提交快照走——上报新鲜度守卫依赖它区分「过期的 isFollowing」。
	const engineLiveState = stick.state;
	const engineRestoreAt = stick.restoreAt;
	const engineStopScroll = stick.stopScroll;
	const engineScrollByWheel = stick.scrollByWheel;
	// 是否「真的在跟底」：引擎 isAtBottom 可能与 controller 的 autoScroll 分叉（跳转/钉行时
	// shouldIgnoreFollowReport 会保留 autoScroll=false 而引擎仍 isAtBottom=true），所以同时看 followOutput。
	// 只暴露只读探针（无状态、引用稳定），供展开折叠前判断读者是否在跟底。
	const followOutputRef = useRef(followOutput);
	followOutputRef.current = followOutput;
	const geometryFollow = useMemo(() => ({ isFollowing: () => engineLiveState.isAtBottom && followOutputRef.current }), [engineLiveState]);
	const geometry = useMessageScrollerGeometry(viewportRef, contentRef, engineRestoreAt, geometryFollow);

	// 把引擎能力挂到外部 ref，供 SessionTimelineController 的回底按钮/历史位置恢复使用。
	useEffect(() => {
		if (!scrollApiRef) return;
		const api: MessageScrollerScrollApi = {
			scrollToBottom: engineScrollToBottom,
			restoreAt: engineRestoreAt,
			stopScroll: engineStopScroll,
			scrollByWheel: engineScrollByWheel,
		};
		if (typeof scrollApiRef === "function") {
			scrollApiRef(api);
			return () => {
				scrollApiRef(null);
			};
		}
		scrollApiRef.current = api;
		return () => {
			scrollApiRef.current = null;
		};
	}, [scrollApiRef, engineScrollToBottom, engineRestoreAt, engineStopScroll, engineScrollByWheel]);

	const setViewportRef = useCallback(
		(node: HTMLElement | null) => {
			viewportRef.current = node;
			// 桥接给 stick-to-bottom 引擎（内部会挂 scroll/wheel 监听并同步 scrollRef.current）
			engineScrollRef(node);
			if (typeof externalViewportRef === "function") {
				externalViewportRef(node);
			} else if (externalViewportRef) {
				externalViewportRef.current = node;
			}
		},
		[engineScrollRef, externalViewportRef],
	);

	const setContentRef = useCallback(
		(node: HTMLDivElement | null) => {
			contentRef.current = node;
			engineContentRef(node);
		},
		[engineContentRef],
	);

	// ── followOutput / onFollowChange 桥接 ──
	// engineIsAtBottom 即「用户仍在实时尾部」；跟随开关（followOutput）变化时
	// 重新锁底或逃逸，向上兼容旧的 onFollowChange 语义。
	const isFollowing = engineIsAtBottom;

	// stopScroll 只在 followOutput true→false 的沿执行一次；ref 切始 true，
	// 挂载即 follow=false 时也触发首次解锁。其余依赖（阈值/动画偏好）变化时重复
	// 解锁会在同一 cascade 里与引擎/controller/ResizeObserver 乒乓（React #185 根源之一）。
	const previousFollowOutputRef = useRef(true);

	useLayoutEffect(() => {
		// 关闭跟随必须**主动解锁**：是否追底由引擎自己的 state.isAtBottom 决定，它不读这个 prop。
		// 只 return 的话「脱离锁底」只会发生在用户上滚那一刻，停在底部时关掉跟随毫无效果
		// （RPC 日志面板「自动滚动」开关实测无效）。时间线 controller 本就自己调 stopScroll，
		// 对它是幂等重复（resetReaderUp + escapedFromLock + isAtBottom=false）。
		const previousFollowOutput = previousFollowOutputRef.current;
		previousFollowOutputRef.current = followOutput;
		if (!followOutput) {
			if (isFollowEscapeEdge(previousFollowOutput, followOutput)) engineStopScroll();
			return;
		}
		// 回底按钮会先 setAutoScroll(true) 再发起弹簧；若这里无条件 instant，
		// layout 阶段会抢跑把弹簧掐死，观感变成「唰」一下。
		// 距底较远用弹簧滞空；已在近底则 instant 即可。
		const scroll = viewportRef.current;
		const distance = scroll ? scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight : 0;
		const animation = reduce || distance <= followThreshold ? "instant" : "smooth";
		engineScrollToBottom({ animation });
	}, [followOutput, followThreshold, reduce, engineScrollToBottom, engineStopScroll]);

	useEffect(() => {
		// 新鲜度守卫（ACP 崩溃根因）：isFollowing 是本次渲染提交的快照，而 layout-effect
		// 级联中（followOutput 效应 → scrollToBottom/stopScroll → engine setState）引擎的
		// 可变单例 state.isAtBottom 已经再次翻转。把过期快照上报给 controller 会写进
		// autoScroll → followOutput 反相 → 引擎再翻转 → 下一份反相的过期上报……
		// 周期-2 永不收敛，最终 Maximum update depth exceeded 崩掉整窗（AppErrorBoundary
		// 重载后内存缓存全丢 = ACP 会话「切走再切回消息消失」的入口）。丢弃过期上报即可
		// 断链：引擎每次翻转都会提交一份新快照，收敛后自然有一份新鲜上报补上；级联里被
		// 合并抵消（净零变化）的翻转本就无需上报。
		if (!isFollowSnapshotFresh(isFollowing, engineLiveState.isAtBottom)) return;
		onFollowChange?.(isFollowing);
	}, [isFollowing, onFollowChange, engineLiveState]);

	// 流式结束瞬间：busy true→false，开启 150ms 过渡窗口（期间追底用 instant）。
	useEffect(() => {
		if (busy) return;
		if (busyEndingTimerRef.current) window.clearTimeout(busyEndingTimerRef.current);
		setBusyEnding(true);
		busyEndingTimerRef.current = window.setTimeout(() => {
			setBusyEnding(false);
		}, 150);
		return () => {
			if (busyEndingTimerRef.current) window.clearTimeout(busyEndingTimerRef.current);
		};
	}, [busy]);

	useEffect(
		() => () => {
			if (busyEndingTimerRef.current) window.clearTimeout(busyEndingTimerRef.current);
		},
		[],
	);

	const viewport = (
		<section
			ref={setViewportRef}
			aria-label={label}
			{...restViewportProps}
			onScroll={(event) => {
				onViewportScroll?.(event);
			}}
			onWheel={(event) => {
				onViewportWheel?.(event);
			}}
			onTouchStart={(event) => {
				onViewportTouchStart?.(event);
			}}
			onKeyDown={(event) => {
				onViewportKeyDown?.(event);
			}}
			// scroll-ok: nested —— 本层是通用滚动视口：行由调用方的 children 提供，这里拿不到 items，且它同时是贴底引擎的滚动锚点；要虚拟化必须先把 rows 上提到调用方，属另一批。
			className={cn("h-full overflow-y-auto overscroll-contain outline-none [overflow-anchor:none] [scrollbar-gutter:stable] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", viewportClassName)}
		>
			<div ref={setContentRef} role="log" aria-live="polite" aria-relevant="additions text" aria-busy={busy} className={contentClassName} {...contentProps}>
				{children}
			</div>
		</section>
	);

	return (
		<div data-slot="message-scroller" className={cn("min-h-0", className)} {...props}>
			<MessageScrollerGeometryContext.Provider value={geometry}>{viewport}</MessageScrollerGeometryContext.Provider>
			{viewportOverlay}
		</div>
	);
}
