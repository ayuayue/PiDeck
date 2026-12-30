import { captureTimelineReadingAnchor, rebaseTimelineReadingAnchor, type RowId, type TimelineReadingAnchor } from "./timelineVisibleRows";

/** A zoom can round scrollTop by one physical pixel without a user gesture. */
export function isTimelineUserScroll(top: number, committedTop: number, deviceScale: number, committedScale: number): boolean {
	const delta = Math.abs(top - committedTop);
	return delta >= (committedScale === deviceScale ? 0.01 : 1 / deviceScale + 0.01);
}

/** An ancestor is only a fallback; while an exact address is loading it must not consume restoration. */
export function storedReadingCandidates(reading: { anchors: readonly TimelineReadingAnchor[]; entryId?: string; entryOffsetPx?: number } | undefined, sourceRow: RowId | undefined, unavailable: boolean): readonly TimelineReadingAnchor[] | undefined {
	if (!reading) return undefined;
	const { anchors, entryId } = reading;
	if (entryId && sourceRow === undefined && !unavailable) return anchors.slice(0, 1);
	if (sourceRow === undefined || anchors.some(({ rowId }) => rowId === sourceRow)) return anchors;
	return [anchors[0], { rowId: sourceRow, offsetPx: reading.entryOffsetPx ?? 0 }, ...anchors.slice(1)].filter((anchor): anchor is TimelineReadingAnchor => anchor !== undefined);
}

export interface TimelineLayoutRow {
	readonly id: RowId;
	readonly estimatedHeight: number;
}

export interface TimelineRowLayout {
	readonly count: number;
	readonly height: number;
	readonly rowAt: (index: number) => RowId | undefined;
	readonly topAt: (index: number) => number;
	readonly indexOf: (id: RowId) => number | undefined;
	readonly topOf: (id: RowId) => number | undefined;
	/** First row whose bottom is strictly after the supplied coordinate. */
	readonly firstIntersecting: (offset: number) => number;
	withHeights?: (changes: ReadonlyMap<RowId, number>) => TimelineRowLayout;
}

function rowExtent(measured: number | undefined, estimate: number): number {
	if (measured !== undefined && Number.isFinite(measured) && measured > 0) return measured;
	return Number.isFinite(estimate) && estimate > 0 ? estimate : 1;
}

// Sparse persistent sum tree over an immutable prefix array. Unmeasured ranges
// share the original offsets; a correction copies just the root-to-leaf path.
interface HeightNode {
	sum: number;
	left?: HeightNode;
	right?: HeightNode;
}
function replaceHeight(node: HeightNode | undefined, lo: number, hi: number, index: number, delta: number): HeightNode | undefined {
	if (hi - lo === 1) {
		if ((node?.sum ?? 0) === delta) return node;
		return delta === 0 ? undefined : { sum: delta };
	}
	const mid = (lo + hi) >>> 1;
	const left = index < mid ? replaceHeight(node?.left, lo, mid, index, delta) : node?.left;
	const right = index >= mid ? replaceHeight(node?.right, mid, hi, index, delta) : node?.right;
	if (left === node?.left && right === node?.right) return node;
	return left || right ? { left, right, sum: (left?.sum ?? 0) + (right?.sum ?? 0) } : undefined;
}
// Match firstIntersecting's left-to-right accumulation exactly. Regrouping
// fractional corrections can move an exact boundary into the previous row.
function prefixDelta(node: HeightNode | undefined, lo: number, hi: number, end: number, prior = 0): number {
	if (!node || end <= lo) return prior;
	if (end >= hi) return prior + node.sum;
	const mid = (lo + hi) >>> 1;
	return end <= mid ? prefixDelta(node.left, lo, mid, end, prior) : prefixDelta(node.right, mid, hi, end, prior + (node.left?.sum ?? 0));
}
/** A layout snapshot contains only identities and geometry. Building or
 * searching it must not fetch bodies, mount rows, or query the DOM. */
export function buildTimelineRowLayout(rows: readonly TimelineLayoutRow[], readMeasuredHeight: (id: RowId) => number | undefined): TimelineRowLayout {
	const starts = new Float64Array(rows.length + 1);
	const indexes = new Map<RowId, number>();
	const ids = rows.map((row, index) => {
		if (indexes.has(row.id)) throw new Error("TIMELINE_LAYOUT_DUPLICATE_ID");
		indexes.set(row.id, index);
		starts[index + 1] = starts[index] + rowExtent(readMeasuredHeight(row.id), row.estimatedHeight);
		return row.id;
	});
	const count = ids.length;
	function snapshot(root?: HeightNode): TimelineRowLayout {
		const topAt = (index: number) => starts[index] + prefixDelta(root, 0, count, index);
		const height = topAt(count);
		return {
			count,
			height,
			topAt,
			rowAt: (index) => ids[index],
			indexOf: (id) => indexes.get(id),
			topOf(id) {
				const i = indexes.get(id);
				return i === undefined ? undefined : topAt(i);
			},
			firstIntersecting(offset) {
				if (offset >= height) return count;
				let lo = 0,
					hi = count,
					node = root,
					prior = 0;
				while (hi - lo > 1) {
					const mid = (lo + hi) >>> 1;
					const through = prior + (node?.left?.sum ?? 0);
					if (starts[mid] + through <= offset) {
						lo = mid;
						node = node?.right;
						prior = through;
					} else {
						hi = mid;
						node = node?.left;
					}
				}
				return lo;
			},
			withHeights(changes) {
				let next = root;
				for (const [id, h] of changes) {
					const i = indexes.get(id);
					if (i === undefined || !Number.isFinite(h) || h <= 0) continue;
					next = replaceHeight(next, 0, count, i, h - (starts[i + 1] - starts[i]));
				}
				return next === root ? this : snapshot(next);
			},
		};
	}
	return snapshot();
}

export interface TimelineRowRange {
	readonly start: number;
	readonly end: number;
}

export function timelineRangeAt(layout: TimelineRowLayout, scrollTop: number, viewportHeight: number, overscanPx = 0): TimelineRowRange {
	if (layout.count === 0 || viewportHeight <= 0) return { start: 0, end: 0 };
	const top = Math.max(0, scrollTop - Math.max(0, overscanPx));
	const bottom = Math.min(layout.height, scrollTop + viewportHeight + Math.max(0, overscanPx));
	if (bottom <= top) return { start: 0, end: 0 };
	const start = layout.firstIntersecting(top);
	const candidate = layout.firstIntersecting(bottom);
	const end = candidate < layout.count && layout.topAt(candidate) < bottom ? candidate + 1 : candidate;
	return { start, end };
}

export function readTimelineLayoutAnchor(layout: TimelineRowLayout, scrollTop: number): TimelineReadingAnchor | undefined {
	const index = layout.firstIntersecting(scrollTop);
	const id = layout.rowAt(index);
	return id === undefined ? undefined : captureTimelineReadingAnchor(id, layout.topAt(index), scrollTop);
}

/** Keep the position of a visible surviving row when a page evicts the leading row.
 * Only search the previous visible range, never its overscan or a stored anchor. */
export function findTimelineOverlapAnchor(previous: TimelineRowLayout, next: TimelineRowLayout, scrollTop: number, viewportHeight: number): TimelineReadingAnchor | undefined {
	const { start, end } = timelineRangeAt(previous, scrollTop, viewportHeight);
	for (let i = start; i < end; i++) {
		const rowId = previous.rowAt(i);
		if (rowId !== undefined && next.indexOf(rowId) !== undefined) return { rowId, offsetPx: scrollTop - previous.topAt(i) };
	}
	return undefined;
}
export interface TimelinePaintWindow {
	readonly viewportHeight: number;
	readonly layout: TimelineRowLayout;
	readonly scrollTop: number;
	readonly range: TimelineRowRange;
	readonly trailingSpacePx?: number;
}

/** A previously painted overscan range can cover a native scroll without a synchronous re-render. */
export function coversTimelineScroll(paint: TimelinePaintWindow | null, scrollTop: number, viewportHeight: number): boolean {
	if (!paint) return false;
	const visible = timelineRangeAt(paint.layout, scrollTop, viewportHeight);
	return visible.start === visible.end || (visible.start >= paint.range.start && visible.end <= paint.range.end);
}

export function timelinePaintWindow(layout: TimelineRowLayout, scrollTop: number, viewportHeight: number, overscanPx = 0, trailingSpacePx = 0): TimelinePaintWindow {
	const clamped = Math.min(Math.max(0, layout.height + trailingSpacePx - viewportHeight), Math.max(0, scrollTop));
	return { layout, viewportHeight, scrollTop: clamped, range: timelineRangeAt(layout, clamped, viewportHeight, overscanPx), ...(trailingSpacePx > 0 ? { trailingSpacePx } : {}) };
}

// A newer-page control must have space even when no reading anchor needs padding.
export const TIMELINE_NEWER_CONTROL_PX = 40;

export function timelineNewerControlSpace(layout: TimelineRowLayout, viewportHeight: number): number {
	return Math.max(TIMELINE_NEWER_CONTROL_PX, viewportHeight - layout.height);
}

export const SUBMISSION_TOP_GAP_PX = 24;

/** A confirmed send is a transient layout position inside the existing row model. */
export function planTimelineSubmission(layout: TimelineRowLayout, rowId: RowId, viewportHeight: number): { top: number; reserve: number } | undefined {
	if (viewportHeight <= 0) return undefined;
	const rowTop = layout.topOf(rowId);
	if (rowTop === undefined) return undefined;
	const tail = Math.max(0, layout.height - viewportHeight);
	// A short conversation stays at the natural tail without a blank viewport.
	if (tail <= 8) return { top: tail, reserve: 0 };
	const top = Math.max(0, rowTop - SUBMISSION_TOP_GAP_PX);
	return { top, reserve: Math.max(0, Math.ceil(top - tail)) };
}

/** Keep DOM order intact. Only demand changes order on a physical reversal. */
export function orderTimelineDemand<T>(items: readonly T[], paint: TimelinePaintWindow, height: number, direction: -1 | 1) {
	const { layout, range, scrollTop } = paint;
	const { start, end } = timelineRangeAt(layout, scrollTop, height);
	if (start === end) return { ordered: items.slice(range.start, range.end), visible: 0 };
	const ordered = items.slice(start, end);
	for (let l = start - 1, r = end; l >= range.start || r < range.end; l--, r++) {
		if (direction < 0 && l >= range.start) ordered.push(items[l]);
		if (r < range.end) ordered.push(items[r]);
		if (direction > 0 && l >= range.start) ordered.push(items[l]);
	}
	return { ordered, visible: end - start };
}
export type TimelineRowAlignment = "start" | "center" | "nearest";

/** Navigation uses the metadata layout, including rows with no mounted DOM. */
export function timelineScrollTopForRow(layout: TimelineRowLayout, id: RowId, scrollTop: number, viewportHeight: number, align: TimelineRowAlignment): number | undefined {
	const index = layout.indexOf(id);
	if (index === undefined || viewportHeight <= 0) return undefined;
	const top = layout.topAt(index);
	const bottom = layout.topAt(index + 1);
	let target = top;
	if (align === "center") target = (top + bottom - viewportHeight) / 2;
	if (align === "nearest") {
		const end = scrollTop + viewportHeight;
		const taller = bottom - top >= viewportHeight;
		if ((top >= scrollTop && bottom <= end) || (taller && top <= scrollTop && bottom >= end)) target = scrollTop;
		else if ((bottom > end && !taller) || (top < scrollTop && taller)) target = bottom - viewportHeight;
	}
	return Math.max(0, Math.min(Math.max(0, layout.height - viewportHeight), target));
}

/** An ancestor can expose the demand for an unloaded page; only the exact row completes navigation. */
export function planTimelineRowNavigation(layout: TimelineRowLayout, id: RowId, ancestors: readonly RowId[] | undefined, scrollTop: number, viewportHeight: number, align: TimelineRowAlignment) {
	const exact = timelineScrollTopForRow(layout, id, scrollTop, viewportHeight, align);
	if (exact !== undefined) return { top: exact, reached: true };
	for (const ancestor of ancestors ?? []) {
		const via = timelineScrollTopForRow(layout, ancestor, scrollTop, viewportHeight, "start");
		if (via !== undefined) return { top: via, reached: false };
	}
	return undefined;
}
export type TimelineLayoutCommit = ({ readonly kind: "anchored"; readonly residual: number } & TimelinePaintWindow) | ({ readonly kind: "collapsed-anchor"; readonly rowId: RowId; readonly residual: number } & TimelinePaintWindow) | { readonly kind: "missing-anchor"; readonly rowId: RowId };

/** Resolve both scroll coordinates and the mounted range against the SAME
 * layout snapshot. Waiting for a native scroll event to choose the range can
 * paint a correctly placed anchor surrounded by rows from the old window. */
export function planTimelineLayoutCommit(next: TimelineRowLayout, anchor: TimelineReadingAnchor, viewportHeight: number, overscanPx = 0, collapsedAncestor?: (id: RowId) => RowId | undefined, reserveUnloadedTail = false): TimelineLayoutCommit {
	const maxTop = next.height - viewportHeight;
	const rebase = rebaseTimelineReadingAnchor(anchor, next.topOf, maxTop);
	if (rebase !== undefined) {
		const desired = rebase.scrollTop + rebase.residual;
		const index = reserveUnloadedTail ? next.indexOf(anchor.rowId) : undefined;
		if (index !== undefined && rebase.residual > 0.01 && desired < next.topAt(index + 1)) {
			const trailingSpacePx = Math.max(0, desired + viewportHeight - next.height);
			return { kind: "anchored", residual: 0, ...timelinePaintWindow(next, desired, viewportHeight, overscanPx, trailingSpacePx) };
		}
		return { kind: "anchored", residual: rebase.residual, ...timelinePaintWindow(next, rebase.scrollTop, viewportHeight, overscanPx) };
	}
	const target = collapsedAncestor?.(anchor.rowId);
	if (target !== undefined) {
		const header = rebaseTimelineReadingAnchor({ rowId: target, offsetPx: 0 }, next.topOf, maxTop);
		if (header !== undefined) return { kind: "collapsed-anchor", rowId: target, residual: header.residual, ...timelinePaintWindow(next, header.scrollTop, viewportHeight, overscanPx) };
	}
	return { kind: "missing-anchor", rowId: anchor.rowId };
}
