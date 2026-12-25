/** 过程项的阅读位置几何规则，与 React、DOM 和滚动引擎解耦。 */
export type ProcessEntryStickyMetrics = {
	expanded: boolean;
	viewportTop: number;
	viewportHeight: number;
	entryTop: number;
	entryBottom: number;
	entryHeight: number;
	headerHeight: number;
};

export type ProcessEntryStickyState = { sticky: boolean; pinned: boolean };

/** sticky 表示长项，pinned 表示其标题已经滚出，供末尾的返回按钮使用；不再固定标题。 */
export function resolveProcessEntryStickyState(metrics: ProcessEntryStickyMetrics): ProcessEntryStickyState {
	const { expanded, viewportTop, viewportHeight, entryTop, entryBottom, entryHeight, headerHeight } = metrics;
	const valid = [viewportTop, viewportHeight, entryTop, entryBottom, entryHeight, headerHeight].every(Number.isFinite);
	const sticky = valid && expanded && viewportHeight > 0 && headerHeight > 0 && entryHeight > viewportHeight;
	// 1px 容差吸收缩放/高 DPI 的亚像素偏差，避免原位标题反复闪出图标。
	// 标题不再固定吸顶，回到开头入口只需本项末尾仍在视口内（否则末尾加 headerHeight 的旧门槛会在滚到底时把它误藏）。
	return { sticky, pinned: sticky && entryTop < viewportTop - 1 && entryBottom > viewportTop };
}

/** 原始 section 相对于所属滚动视口的偏移。 */
export function processEntryStartOffset(metrics: { entryTop: number; viewportTop: number; scrollTop: number }): number | null {
	const { entryTop, viewportTop, scrollTop } = metrics;
	return [entryTop, viewportTop, scrollTop].every(Number.isFinite) ? Math.max(0, entryTop - viewportTop + scrollTop) : null;
}
