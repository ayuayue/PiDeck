import type { TimelinePaintWindow } from "./timelineRowGeometry";
import type { RowId } from "./timelineVisibleRows";

// Rows are absolutely positioned. Animate the visible height of new content and
// move following rows together, without feeding transient sizes to ResizeObserver.
export function animateTimelineDisclosure(before: TimelinePaintWindow, after: TimelinePaintWindow, nodes: ReadonlyMap<RowId, HTMLElement>, reduced: boolean) {
	if (reduced || before.layout === after.layout || Math.abs(before.scrollTop - after.scrollTop) >= 1) return;
	const opening = after.layout.count > before.layout.count;
	const timing = opening ? { duration: 360, easing: "cubic-bezier(0.3, 0.85, 0.35, 1)" } : { duration: 200, easing: "cubic-bezier(0.4, 0, 0.2, 1)" };
	for (let i = after.range.start; i < after.range.end; i++) {
		const id = after.layout.rowAt(i);
		if (id === undefined) continue;
		const node = nodes.get(id);
		if (!node?.animate) continue;
		const top = after.layout.topAt(i);
		if (top < after.scrollTop || top >= after.scrollTop + after.viewportHeight) continue;
		const prior = before.layout.topOf(id);
		if (prior === undefined) {
			node.animate([{ clipPath: "inset(0 0 100% 0)" }, { clipPath: "inset(0)" }], timing);
		} else if (Math.abs(prior - top) >= 1 && Math.abs(prior - top) < after.viewportHeight) {
			node.animate([{ translate: `0 ${prior - top}px` }, { translate: "0 0" }], timing);
		}
	}
}
