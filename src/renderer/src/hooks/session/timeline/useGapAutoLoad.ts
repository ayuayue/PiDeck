import { useEffect, useRef } from "react";

/** 缺口进入视口下方的预取范围就可以补页。 */
const GAP_PREFETCH_MARGIN_PX = 240;

/** 单个缺口元素的请求上限，不是每次滚动要加载的页数。 */
const AUTO_LOAD_ATTEMPTS = 200;

/** 初次挂载和延迟通知共用同一套补页条件。 */
export function shouldAutoLoadGap(input: { gapRect: { top: number; bottom: number }; viewportRect: { top: number; bottom: number }; hasNewer: boolean; loading: boolean; alreadyFired: boolean; rootMarginPx?: number; atBottom?: boolean }): boolean {
	if (!input.hasNewer || input.loading || input.alreadyFired) return false;
	// 视口已经贴底：读者在末尾，不该继续补更早的历史——那会让总高反复变化、
	// 滑动条忽长忽短，看起来像「一直加载又被撤回」（真机截图）。
	if (input.atBottom) return false;
	const margin = input.rootMarginPx ?? GAP_PREFETCH_MARGIN_PX;
	// 向上翻过缺口后仍需补历史，只排除远在视口下方的缺口。
	if (input.gapRect.top >= input.viewportRect.bottom + margin) return false;
	return true;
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
	// 按缺口元素计数，重新渲染不会重置同一元素的预算。
	const firedRef = useRef<WeakMap<Element, number>>(new WeakMap());
	const loadRef = useRef(input.load);
	loadRef.current = input.load;

	useEffect(() => {
		if (!input.hasNewer || input.loading) return;
		const viewport = input.viewportRef.current;
		if (!viewport) return;

		let observer: IntersectionObserver | null = null;
		let watched: Element | null = null;

		const tryLoad = (gap: Element) => {
			if (gap !== input.gapElementRef.current || gap !== watched) return false;
			const attempts = firedRef.current.get(gap) ?? 0;
			// 相交通知可能晚于滚动或换页，以回调执行时的位置为准。
			const eligible = shouldAutoLoadGap({
				gapRect: gap.getBoundingClientRect(),
				viewportRect: viewport.getBoundingClientRect(),
				hasNewer: input.hasNewer,
				loading: input.loading,
				alreadyFired: attempts >= AUTO_LOAD_ATTEMPTS,
				atBottom: viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 8,
			});
			if (!eligible) return false;
			observer?.disconnect();
			watched = null;
			firedRef.current.set(gap, attempts + 1);
			loadRef.current();
			return true;
		};

		const startWatching = (gap: Element) => {
			if (watched === gap) return;
			watched = gap;
			observer?.disconnect();
			if (tryLoad(gap)) return;
			observer = new IntersectionObserver(
				(entries) => {
					if (entries.some((entry) => entry.isIntersecting && entry.target === gap)) tryLoad(gap);
				},
				{ root: viewport, rootMargin: GAP_PREFETCH_MARGIN_PX + "px 0px" },
			);
			observer.observe(gap);
		};

		const onScroll = () => {
			if (watched) tryLoad(watched);
		};
		viewport.addEventListener("scroll", onScroll, { passive: true });
		const existing = input.gapElementRef.current;
		if (existing) startWatching(existing);

		const mutations = new MutationObserver(() => {
			const gap = input.gapElementRef.current;
			if (gap) startWatching(gap);
		});
		mutations.observe(viewport, { childList: true, subtree: true });

		return () => {
			viewport.removeEventListener("scroll", onScroll);
			mutations.disconnect();
			observer?.disconnect();
		};
	}, [input.gapElementRef, input.viewportRef, input.hasNewer, input.loading]);
}
