import { useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import type { TimelineNodeRequest } from "../../../../../shared/timelineNodeReads";
import { FlatTimelineViewport, type FlatTimelineViewportProps } from "./FlatTimelineViewport";
import type { TimelineNodeDemand } from "./timelineNodeDemand";
import { orderTimelineDemand, type TimelinePaintWindow } from "./timelineRowGeometry";
import { resolveTimelineCollapseFallback, type TimelineNodeLocator } from "./timelineTreeNavigation";
import { projectTimelineRows, refreshTimelineBranch, type RowId, type TimelineTreeSlots, type VisibleTimelineRow } from "./timelineVisibleRows";

interface MountedNodeDemand {
	queue: TimelineNodeDemand;
	plan: (mounted: readonly VisibleTimelineRow[], liteMode: boolean, visible: number) => readonly TimelineNodeRequest[];
}

export interface FlatTimelineTreeProps extends Omit<FlatTimelineViewportProps, "rows" | "renderRow" | "resolveCollapsedAnchor" | "onCommittedPaint" | "suppressTailReserve"> {
	endAdornment?: ReactNode;
	nodeDemand?: MountedNodeDemand;
	tree: TimelineTreeSlots & TimelineNodeLocator;
	expanded: ReadonlySet<RowId>;
	estimateRow: (row: VisibleTimelineRow) => number;
	renderRow: (row: VisibleTimelineRow) => ReturnType<FlatTimelineViewportProps["renderRow"]>;
}

/** Fold state is owned by the caller's reading scope. Projection does not
 * render or request payloads; only the viewport invokes the row renderer. */
export function FlatTimelineTree({ tree, expanded, estimateRow, renderRow, nodeDemand, endAdornment, ...viewport }: FlatTimelineTreeProps) {
	const committed = useRef<{ tree: typeof tree; expanded: typeof expanded; rows: readonly VisibleTimelineRow[] } | undefined>(undefined);
	const projection = useMemo(() => {
		const prior = committed.current;
		if (prior?.tree === tree) {
			const changed = [...new Set([...prior.expanded, ...expanded])].filter((id) => prior.expanded.has(id) !== expanded.has(id));
			if (changed.length === 1) return refreshTimelineBranch(tree, { rows: prior.rows, expanded }, changed[0]).rows;
			if (changed.length === 0) return prior.rows;
		}
		return projectTimelineRows(tree, expanded);
	}, [tree, expanded]);
	const geometry = useMemo(() => projection.map((row) => ({ id: row.id, estimatedHeight: estimateRow(row) })), [projection, estimateRow]);
	const projected = useMemo(() => new Map(projection.map((row) => [row.id, row])), [projection]);

	// A removed child may no longer exist in the new generation's metadata.
	// Walk the old tree, but only accept an ancestor still in the new projection.
	const before = committed.current;
	const collapse = (id: RowId) => {
		if (before === undefined) return undefined;
		const ancestor = resolveTimelineCollapseFallback(id, before.tree, before.expanded, expanded);
		return ancestor !== undefined && projected.has(ancestor) ? ancestor : undefined;
	};
	useLayoutEffect(() => {
		committed.current = { tree, expanded, rows: projection };
	}, [tree, expanded, projection]);
	const render = useCallback(
		(id: RowId) => {
			const row = projected.get(id);
			if (row === undefined) return null;
			// Attached actions belong to the last measured row, not to a second scroll surface.
			return (
				<>
					{renderRow(row)}
					{row === projection.at(-1) ? endAdornment : null}
				</>
			);
		},
		[projected, projection, renderRow, endAdornment],
	);

	const activeQueue = nodeDemand?.queue;
	useLayoutEffect(() => () => activeQueue?.reset(), [activeQueue]);
	const commitDemand = (paint: TimelinePaintWindow, height: number, direction: -1 | 1) => {
		if (!nodeDemand) return;
		const { ordered, visible } = orderTimelineDemand(projection, paint, height, direction);
		const lite = Boolean(viewport.liteMode);
		nodeDemand.queue.sync(nodeDemand.plan(ordered, lite, visible), lite ? 2 : 8);
	};

	return <FlatTimelineViewport {...viewport} rows={geometry} renderRow={render} resolveCollapsedAnchor={collapse} suppressTailReserve={before !== undefined && before.expanded !== expanded} onCommittedPaint={commitDemand} />;
}
