/**
 * 虚拟列表内容盒在滚动容器里的起始偏移（scrollMargin）。
 *
 * 为什么需要它：多仓抽屉（GitDrawerHost）的每个仓库 section 平铺在**同一个外层滚动容器**里，
 * 各仓变更区的滚动容器被刻意做成无高度约束（`changesOnly`），好让滚轮一路穿透到外层。
 * 代价是虚拟器若拿这个无界容器当视口，会得到 `clientHeight === scrollHeight`、判定「全部可见」，
 * 把上万行一次性挂进 DOM——单仓 2 万条变更实测挂 4.3 万行 DOM、卡 21.7s、最长 long task 19.9s。
 *
 * 所以虚拟器改用外层滚动容器当视口，并按本 hook 量出的偏移把可视窗口对上内容盒的真实位置
 * （TanStack Virtual 的 `scrollMargin` 语义：item.start 含偏移，getTotalSize() 已扣回）。
 *
 * 量测口径：`内容盒顶边 - 滚动容器顶边 + scrollTop`，对滚动位置不变，只随上方内容的布局变化。
 *
 * **为什么是 passive effect 而不是 layout effect**：React 在 layout 阶段按「子先于父」提交，
 * 本 hook 挂在 GitPanel（子孙）上，它跑的时候宿主那个外层滚动容器的 ref **还没 attach**，
 * `scrollRef.current` 恒为 null——量测直接落空且依赖不变永不重跑，偏移停在 0，
 * 表现为「滚到第二个仓起一片空白」。整棵树的 ref 在 passive effect 之前必然全部 attach，
 * 所以量测必须放在这里（与 `virtual-stack.tsx` 记录的「滚动窗迟到」是同一类失败）。
 */
import { useEffect, useState, type RefObject } from "react";

export type ScrollMarginInput = {
	/** 关闭时恒返回 0（单仓 full 布局：虚拟器直接用自己那个限高滚动窗）。 */
	enabled: boolean;
	/** 内容盒或其包裹元素：它的顶边就是虚拟行的起点。 */
	contentRef: RefObject<HTMLElement | null>;
	/** 虚拟器实际使用的滚动容器。 */
	scrollRef: RefObject<HTMLElement | null>;
};

export function useScrollMargin({ enabled, contentRef, scrollRef }: ScrollMarginInput): number {
	const [margin, setMargin] = useState(0);

	useEffect(() => {
		if (!enabled) {
			setMargin((current) => (current === 0 ? current : 0));
			return;
		}
		const scroller = scrollRef.current;
		const content = contentRef.current;
		// 拿不到元素就保持 0：宁可退回未对齐（虚拟器仍按外层视口算行数，不会退化成全量渲染），
		// 也不空转重试——ref 永不出现的宿主不应被本 hook 拖进渲染循环。
		if (!scroller || !content) {
			setMargin((current) => (current === 0 ? current : 0));
			return;
		}

		const measure = () => {
			const next = Math.round(content.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop);
			// 值没变就返回原引用：偏移稳定后不得再触发重渲染，否则与虚拟器互相唤醒。
			setMargin((current) => (current === next ? current : next));
		};

		const observer = new ResizeObserver(measure);
		let observedChildren: Element[] = [];
		/** 兄弟节点集合变了就重新登记（新增仓库会插到既有仓库之前，旧登记看不到它的高度变化）。 */
		const syncChildren = () => {
			const next = Array.from(scroller.children);
			if (next.length === observedChildren.length && next.every((child, index) => child === observedChildren[index])) return;
			for (const child of observedChildren) observer.unobserve(child);
			for (const child of next) observer.observe(child);
			observedChildren = next;
		};

		observer.observe(scroller);
		observer.observe(content);
		syncChildren();
		measure();

		const mutations = new MutationObserver(() => {
			syncChildren();
			measure();
		});
		mutations.observe(scroller, { childList: true });

		scroller.addEventListener("scroll", measure, { passive: true });
		return () => {
			observer.disconnect();
			mutations.disconnect();
			scroller.removeEventListener("scroll", measure);
		};
	}, [enabled, contentRef, scrollRef]);

	return margin;
}
