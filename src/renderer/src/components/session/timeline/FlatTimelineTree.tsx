import { REVEAL_TIMELINE_ENTRY_TIMEOUT_MS } from "../../../hooks/timeline/timelineRevealChannel";
import { useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import type { TimelineNodeRequest } from "../../../../../shared/timelineNodeReads";
import { FlatTimelineViewport, type FlatTimelineViewportProps } from "./FlatTimelineViewport";
import type { TimelineNodeDemand } from "./timelineNodeDemand";
import { type BodyReveal, type DemandWindow, partitionProcessRows, TimelineProcessBody, useProcessReadings } from "./TimelineProcessBody";
import { orderTimelineDemand, type TimelinePaintWindow } from "./timelineRowGeometry";
import { resolveTimelineCollapseFallback, type TimelineNodeLocator } from "./timelineTreeNavigation";
import { projectTimelineRows, refreshTimelineBranch, type RowId, type TimelineTreeSlots, type VisibleTimelineRow } from "./timelineVisibleRows";

interface MountedNodeDemand {
	queue: TimelineNodeDemand;
	plan: (mounted: readonly VisibleTimelineRow[], liteMode: boolean, visible: number) => readonly TimelineNodeRequest[];
}

export interface FlatTimelineTreeProps extends Omit<FlatTimelineViewportProps, "rows" | "renderRow" | "resolveCollapsedAnchor" | "onCommittedPaint" | "suppressTailReserve"> {
	endAdornment?: ReactNode;
	processGroups?: boolean;
	processReadings?: ReturnType<typeof useProcessReadings>;
	bodyReveal?: BodyReveal;
	nodeDemand?: MountedNodeDemand;
	tree: TimelineTreeSlots & TimelineNodeLocator;
	expanded: ReadonlySet<RowId>;
	estimateRow: (row: VisibleTimelineRow) => number;
	renderRow: (row: VisibleTimelineRow) => ReturnType<FlatTimelineViewportProps["renderRow"]>;
}

/** Fold state is owned by the caller's reading scope. Projection does not
 * render or request payloads; only the viewport invokes the row renderer. */
export function FlatTimelineTree({ tree, expanded, processGroups, processReadings, bodyReveal, estimateRow, renderRow, nodeDemand, endAdornment, ...viewport }: FlatTimelineTreeProps) {
	const localReadings = useProcessReadings();
	// The tree outlives virtualized bodies. A new request for the same row has a distinct identity.
	const consumedReveal = useRef<BodyReveal | undefined>(undefined);
	useLayoutEffect(() => {
		if (!bodyReveal?.onTimeout) return;
		const timer = window.setTimeout(() => {
			if (consumedReveal.current !== bodyReveal) bodyReveal.onTimeout?.();
		}, REVEAL_TIMELINE_ENTRY_TIMEOUT_MS);
		return () => window.clearTimeout(timer);
	}, [bodyReveal]);
	const readings = processReadings ?? localReadings;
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
	const { outer, bodies } = useMemo(() => partitionProcessRows(projection, !!processGroups), [projection, processGroups]);
	const windows = useRef(new Map<RowId | null, DemandWindow>());
	const refresh = useRef<(() => void) | undefined>(undefined);
	const scheduled = useRef(false);
	const report = useCallback((id: RowId | null, value?: DemandWindow) => {
		if (value) windows.current.set(id, value);
		else windows.current.delete(id);
		if (scheduled.current) return;
		scheduled.current = true;
		queueMicrotask(() => {
			scheduled.current = false;
			refresh.current?.();
		});
	}, []);
	useLayoutEffect(() => {
		refresh.current = () => {
			if (!nodeDemand) return;
			const visible: VisibleTimelineRow[] = [],
				extra: VisibleTimelineRow[] = [];
			for (const { ordered, visible: count } of windows.current.values()) {
				visible.push(...ordered.slice(0, count));
				extra.push(...ordered.slice(count));
			}
			const lite = Boolean(viewport.liteMode);
			nodeDemand.queue.sync(nodeDemand.plan([...visible, ...extra], lite, visible.length), lite ? 2 : 8);
		};
		return () => {
			refresh.current = undefined;
		};
	}, [nodeDemand, viewport.liteMode]);
	const geometry = useMemo(() => outer.map((row) => ({ id: row.id, estimatedHeight: estimateRow(row) })), [outer, estimateRow]);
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
			const members = bodies.get(id);
			if (row === undefined) return null;
			// Attached actions belong to the last measured row, not to a second scroll surface.
			return (
				<>
					{renderRow(row)}
					{members && <TimelineProcessBody consumedReveal={consumedReveal} readings={readings} group={id} members={members} render={renderRow} reveal={bodyReveal?.group === id ? bodyReveal : undefined} report={report} liteMode={viewport.liteMode} suspended={viewport.suspended} />}
					{row === outer.at(-1) ? endAdornment : null}
				</>
			);
		},
		[readings, projected, outer, bodies, bodyReveal, report, viewport.liteMode, viewport.suspended, renderRow, endAdornment],
	);

	const activeQueue = nodeDemand?.queue;
	useLayoutEffect(() => () => activeQueue?.reset(), [activeQueue]);
	const commitDemand = (paint: TimelinePaintWindow, height: number, direction: -1 | 1) => {
		if (!nodeDemand) return;
		report(null, orderTimelineDemand(outer, paint, height, direction));
	};

	return <FlatTimelineViewport {...viewport} rows={geometry} renderRow={render} resolveCollapsedAnchor={collapse} suppressTailReserve={before !== undefined && before.expanded !== expanded} onCommittedPaint={commitDemand} />;
}
