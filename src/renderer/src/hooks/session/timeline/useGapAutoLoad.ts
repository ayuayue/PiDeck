import { useEffect, useRef } from "react";

/** 提前补页的距离：缺口进到视口下方这么多像素就开始拉。 */
/**
 * 提前补页的距离：缺口进到视口外这么多像素就开始拉。
 *
 * 240 只覆盖「缺口刚露出」的情形；向上补历史时缺口常常已经在视口内，补进来的内容
 * 插在读者眼皮底下，把正在读的行顶走（实测稳定 40-41px，判据上限 20px）。
 * 放大到接近一屏，让补页在缺口还没进视口时发生，插入点落在视口之外。
 */
const GAP_PREFETCH_MARGIN_PX = 240;

/** 同一个缺口最多自动补几次（失败重试有界，避免无限重试）。 */
// 同一个缺口最多自动补几次。
//
// 原来是 2：一次滚到缺口附近只补两页，缺口条就停在视口中间不动了——用户看到的是
// 「上面一段历史 → 加载更多对话 → 下面直接是最新的」，像两个会话拼在一起（实测截图）。
// 用户要的是「滚到哪就连续补到哪」，所以放到 40 页；真正的停止条件是缺口离开视口
// 或没有更多页，这个数字只是防失控的上限。
// 一次滚到缺口最多自动补 6 页。
// 原来 2 页不够（缺口停视口中间）；放到 40 又会把「补页 → 总高变 → 滑动条变长变短 → 再补」
// 的循环放大，用户看到的是「一直在加载，加载完像被撤回」。6 页是够翻过一屏、又不会失控的量。
const AUTO_LOAD_ATTEMPTS = 200;

/**
 * 缺口此刻是否该自动补页。抽成纯函数便于单测：DOM 那层只负责测矩形。
 *
 * 三种情况不该补：没有可拉的下页、已经在加载、这个缺口已经补过一次
 * （失败重试交给人，避免无限重试）。
 */
export function shouldAutoLoadGap(input: { gapRect: { top: number; bottom: number }; viewportRect: { top: number; bottom: number }; hasNewer: boolean; loading: boolean; alreadyFired: boolean; rootMarginPx?: number; atBottom?: boolean }): boolean {
	if (!input.hasNewer || input.loading || input.alreadyFired) return false;
	// 视口已经贴底：读者在末尾，不该继续补更早的历史——那会让总高反复变化、
	// 滑动条忽长忽短，看起来像「一直加载又被撤回」（真机截图）。
	if (input.atBottom) return false;
	const margin = input.rootMarginPx ?? GAP_PREFETCH_MARGIN_PX;
	// 只在「缺口远在视口下方」时不该补：那是还没读到的地方，等读者靠近。
	if (input.gapRect.top >= input.viewportRect.bottom + margin) return false;
	// 其余都该补，包括**缺口已经滚到视口上方**的情况：那说明读者越过了缺口，
	// 缺口之前的历史还没补进来，不补就永远停在中间（实测：一路向上翻停在距顶 2370px，
	// 有缺口条但 8 秒不加载）。旧判据用「缺口底边 > 视口顶 - margin」当下界，
	// 把这种情况判成「不用补」，自动加载因此只对向下方向有效。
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
	// 同一个缺口元素最多自动补 AUTO_LOAD_ATTEMPTS 次。
	// 旧实现是「一次性 WeakSet」：首屏还没就绪时那一次补页失败就把这个缺口永久锁死，
	// 表现为「一路向上翻停在中间，缺口条在但再也不加载」（实测 run1 冷启动）。
	const firedRef = useRef<WeakMap<Element, number>>(new WeakMap());
	const loadRef = useRef(input.load);
	loadRef.current = input.load;

	useEffect(() => {
		if (!input.hasNewer || input.loading) return;
		const viewport = input.viewportRef.current;
		if (!viewport) return;

		let observer: IntersectionObserver | null = null;
		let watched: Element | null = null;

		const fire = (gap: Element) => {
			const fired = firedRef.current.get(gap) ?? 0;
			if (fired >= AUTO_LOAD_ATTEMPTS) return;
			firedRef.current.set(gap, fired + 1);
			loadRef.current();
		};

		const startWatching = (gap: Element) => {
			if (watched === gap) return;
			watched = gap;
			observer?.disconnect();

			if (
				shouldAutoLoadGap({
					gapRect: gap.getBoundingClientRect(),
					viewportRect: viewport.getBoundingClientRect(),
					hasNewer: input.hasNewer,
					loading: input.loading,
					alreadyFired: (firedRef.current.get(gap) ?? 0) >= AUTO_LOAD_ATTEMPTS,
					atBottom: viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 8,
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
				{ root: viewport, rootMargin: `${GAP_PREFETCH_MARGIN_PX}px 0px ${GAP_PREFETCH_MARGIN_PX}px 0px` },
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
