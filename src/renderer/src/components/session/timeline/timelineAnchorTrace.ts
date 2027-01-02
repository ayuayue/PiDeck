import type { RowId } from "./timelineVisibleRows";

export interface TimelineAnchorCommitTrace {
	readonly kind: "anchored" | "collapsed-anchor" | "missing-anchor";
	readonly rowId: RowId;
	readonly expectedOffsetPx: number;
	readonly actualOffsetPx: number | null;
	readonly residualPx: number | null;
	readonly scrollTop: number;
}

export function timelineAnchorTraceSink() {
	const sink = (globalThis as typeof globalThis & { __pideckTimelineAnchorTrace?: (point: TimelineAnchorCommitTrace) => void }).__pideckTimelineAnchorTrace;
	return typeof sink === "function" ? sink : undefined;
}
