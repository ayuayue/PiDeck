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
 * 追加内容后该把滚动位置放到哪。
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

/** 缺口接近视口时请求下一页，滚动位置由分页控制器维护。 */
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

	useEffect(() => {
		if (!input.hasNewer || input.loading) return;
		const viewport = input.viewportRef.current;
		if (!viewport) return;

		let observer: IntersectionObserver | null = null;
		let watched: Element | null = null;

		const fire = (gap: Element) => {
			if (firedRef.current.has(gap)) return;
			firedRef.current.add(gap);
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
