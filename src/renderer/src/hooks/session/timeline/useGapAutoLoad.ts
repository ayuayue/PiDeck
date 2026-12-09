import { useEffect, useRef } from "react";

/** 提前补页的距离：缺口进到视口下方这么多像素就开始拉。 */
const GAP_PREFETCH_MARGIN_PX = 240;

/**
 * 缺口此刻是否该自动补页。抽成纯函数便于单测：DOM 那层只负责测矩形。
 *
 * 三种情况不该补：没有可拉的下页、已经在加载、这个缺口已经补过一次
 * （失败重试交给人，避免无限重试）。
 */
export function shouldAutoLoadGap(input: { gapRect: { top: number; bottom: number }; viewportRect: { top: number; bottom: number }; hasNewer: boolean; loading: boolean; alreadyFired: boolean; rootMarginPx?: number }): boolean {
	if (!input.hasNewer || input.loading || input.alreadyFired) return false;
	const margin = input.rootMarginPx ?? GAP_PREFETCH_MARGIN_PX;
	return input.gapRect.bottom > input.viewportRect.top - margin && input.gapRect.top < input.viewportRect.bottom + margin;
}

/**
 * 补页前后要补回去的滚动量。
 *
 * 缺口在读者上方：新内容插在那里，读者正在看的那一行会被撑下去。
 * 浏览器只对「插入点在它上方」做原生锚定，而缺口由虚拟列表重建，
 * 原生锚定抓不住——所以要自己算，把差量加回 scrollTop。
 *
 * 返回 null 表示不需要动（内容没长高，或长高发生在视口下方）。
 */
export function gapScrollCompensation(input: { scrollHeightBefore: number; scrollHeightAfter: number; scrollTop: number }): number | null {
	const grew = input.scrollHeightAfter - input.scrollHeightBefore;
	if (grew <= 0) return null;
	return input.scrollTop + grew;
}

/**
 * 追加内容后该把滚动位置放到哪。两个来源共用这份判据：
 * 缺口补页（useGapAutoLoad）与向下补页（useTimelineHistoryPaging）。
 *
 * 判据：浏览器没帮忙挪过（scrollTop 变化 < 2px）说明插入点在读者上方，
 * 按高度差补回去；已原生锚定就别补第二次，一补一挪反而跳。
 * 返回 null 表示不动。
 */
export function compensateAfterAppend(input: { scrollHeightBefore: number; scrollHeightAfter: number; scrollTopBefore: number; scrollTopAfter: number }): number | null {
	const grew = input.scrollHeightAfter - input.scrollHeightBefore;
	if (grew <= 0) return null;
	if (Math.abs(input.scrollTopAfter - input.scrollTopBefore) >= 2) return null;
	return input.scrollTopBefore + grew;
}

/**
 * 断层占位出现在视口里时自动补页，并在补页后把读者钉在原地。
 *
 * 为什么需要自动补页：向下补页的判据是「离底部不足一屏」，缺口在页面中间时
 * 离底部好几屏，那条永远不成立——用户看到的就是一个必须自己点的按钮。
 * 按钮只该是兜底（加载慢、失败重试）。
 *
 * 为什么需要补滚动：缺口上方的内容长高会把读者正在看的那一行推下去。
 * 这是「点一下按钮，页面跳了」的直接原因。
 */
export function useGapAutoLoad(input: {
	/** 缺口那一段的容器 ref（由渲染处挂 ref 写入）。 */
	gapElementRef: { current: HTMLElement | null };
	/** 视口容器 ref（滚动的那一层），也是 DOM 变化的观察范围。 */
	viewportRef: { current: HTMLElement | null };
	/** 还有没有下一页可拉。 */
	hasNewer: boolean;
	/** 是否正在加载（同一时间只发一次）。 */
	loading: boolean;
	/** 真正去拉下一页。 */
	load: () => void;
}) {
	const firedRef = useRef<WeakSet<Element>>(new WeakSet());
	const loadRef = useRef(input.load);
	loadRef.current = input.load;
	const pendingRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);

	// 补页完成后把读者钉回原位：缺口上方的行数变了，scrollTop 要跟着加。
	// 只在「这次加载由本 hook 发起」时补偿：别的路径（尾部恢复、上翻补页）自己
	// 有锚点机制，这里再动一次就是抢它们的活，表现为位置被拽走。
	useEffect(() => {
		if (input.loading) return;
		const pending = pendingRef.current;
		const viewport = input.viewportRef.current;
		if (!pending || !viewport) return;
		pendingRef.current = null;
		// 等一帧：loading 变 false 时新行还没提交到 DOM，此刻读 scrollHeight 是旧值。
		const frame = requestAnimationFrame(() => {
			const viewport2 = input.viewportRef.current;
			if (!viewport2) return;
			const next = gapScrollCompensation({
				scrollHeightBefore: pending.scrollHeight,
				scrollHeightAfter: viewport2.scrollHeight,
				scrollTop: pending.scrollTop,
			});
			if (next !== null) viewport2.scrollTop = next;
		});
		return () => cancelAnimationFrame(frame);
	}, [input.loading, input.viewportRef]);

	useEffect(() => {
		if (!input.hasNewer || input.loading) return;
		const viewport = input.viewportRef.current;
		if (!viewport) return;

		let observer: IntersectionObserver | null = null;
		let watched: Element | null = null;

		const fire = (gap: Element) => {
			if (firedRef.current.has(gap)) return;
			firedRef.current.add(gap);
			// 记账：补页开始时的高度与位置，补完据此把读者钉回去。
			pendingRef.current = { scrollHeight: viewport.scrollHeight, scrollTop: viewport.scrollTop };
			loadRef.current();
		};

		const startWatching = (gap: Element) => {
			if (watched === gap) return;
			watched = gap;
			firedRef.current.delete(gap);
			observer?.disconnect();

			if (
				shouldAutoLoadGap({
					gapRect: gap.getBoundingClientRect(),
					viewportRect: viewport.getBoundingClientRect(),
					hasNewer: input.hasNewer,
					loading: input.loading,
					alreadyFired: firedRef.current.has(gap),
				})
			) {
				fire(gap);
				return;
			}

			observer = new IntersectionObserver(
				(entries) => {
					for (const entry of entries) {
						if (entry.isIntersecting) {
							fire(entry.target);
							return;
						}
					}
				},
				{ root: viewport, rootMargin: `0px 0px ${GAP_PREFETCH_MARGIN_PX}px 0px` },
			);
			observer.observe(gap);
		};

		const existing = input.gapElementRef.current;
		if (existing) startWatching(existing);

		const mutations = new MutationObserver(() => {
			const gap = input.gapElementRef.current;
			if (gap) startWatching(gap);
		});
		mutations.observe(viewport, { childList: true, subtree: true });

		return () => {
			mutations.disconnect();
			observer?.disconnect();
		};
	}, [input.gapElementRef, input.viewportRef, input.hasNewer, input.loading]);
}
