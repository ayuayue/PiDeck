import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ProcessGroupBodyScrollContext } from "../turn/processGroupScrollContext";
import { FlatTimelineViewport, type FlatTimelineViewportHandle, type FlatTimelineViewportProps } from "./FlatTimelineViewport";
import { orderTimelineDemand, readTimelineLayoutAnchor, type TimelinePaintWindow } from "./timelineRowGeometry";
import type { RowId, TimelineReadingAnchor, VisibleTimelineRow } from "./timelineVisibleRows";

export type ProcessReadings = Map<RowId, TimelineReadingAnchor>;
export function useProcessReadings() {
	return useState<ProcessReadings>(() => new Map())[0];
}

export type BodyReveal = { group: RowId; member: RowId; toolOffset?: number; onTimeout?: () => void };
export type DemandWindow = { ordered: readonly VisibleTimelineRow[]; visible: number };

export function partitionProcessRows(rows: readonly VisibleTimelineRow[], enabled: boolean) {
	const bodies = new Map<RowId, VisibleTimelineRow[]>();
	if (!enabled) return { outer: rows, bodies };
	const outer: VisibleTimelineRow[] = [];
	let owner: RowId | undefined;
	for (const row of rows) {
		// Session roots contain executions, which own groups and intervening prose.
		// Only a group's members move into its measured scroll region.
		if (row.depth < 2) {
			owner = row.depth === 1 ? row.id : undefined;
			outer.push(row);
			continue;
		}
		if (!owner) throw new Error("TIMELINE_GROUP_OWNER_MISSING");
		const list = bodies.get(owner) ?? [];
		list.push(row);
		bodies.set(owner, list);
	}
	return { outer, bodies };
}

interface Props {
	readings: ProcessReadings;
	group: RowId;
	members: readonly VisibleTimelineRow[];
	render: (row: VisibleTimelineRow) => ReactNode;
	reveal?: BodyReveal;
	consumedReveal?: { current: BodyReveal | undefined };
	report: (group: RowId, value?: DemandWindow) => void;
	liteMode?: boolean;
	suspended?: boolean;
}

export function TimelineProcessBody({ readings, group, members, render, reveal, consumedReveal, report, liteMode, suspended }: Props) {
	const api = useRef<FlatTimelineViewportHandle>(null);
	const byId = useMemo(() => new Map(members.map((row) => [row.id, row])), [members]);
	// Restore only a surviving member. Disclosure state belongs to the tree
	// and must still reset recursively. A group left at its end follows new steps.
	const [initial] = useState(() => {
		const anchor = readings.get(group);
		return anchor && byId.has(anchor.rowId) ? [anchor] : undefined;
	});
	const rows = useMemo(() => members.map(({ id }) => ({ id, estimatedHeight: 34 })), [members]);
	const localCompleted = useRef<BodyReveal | undefined>(undefined);
	const completed = consumedReveal ?? localCompleted;
	useLayoutEffect(() => {
		if (reveal && reveal !== completed.current && byId.has(reveal.member) && api.current?.scrollToRow(reveal.member, "start", true)) completed.current = reveal;
	}, [byId, completed, reveal]);
	useLayoutEffect(() => () => report(group), [group, report]);
	const commit = (paint: TimelinePaintWindow, height: number, direction: -1 | 1) => {
		if (height > 0 && !suspended) {
			const anchor = paint.layout.height - height - paint.scrollTop > 1 ? readTimelineLayoutAnchor(paint.layout, paint.scrollTop) : undefined;
			readings.delete(group);
			if (anchor) readings.set(group, anchor);
			if (readings.size > 64) readings.delete(readings.keys().next().value!);
		}
		report(group, orderTimelineDemand(members, paint, height, direction));
	};
	const wheel: FlatTimelineViewportProps["onWheel"] = (event) => {
		if (event.ctrlKey || event.shiftKey || !event.deltaY) return;
		const el = event.currentTarget;
		// Native wheel chaining hands the next outward gesture to the parent at either edge.
		if (event.deltaY < 0 ? el.scrollTop > 0.5 : el.scrollHeight - el.clientHeight - el.scrollTop > 0.5) event.stopPropagation();
	};
	return (
		<div data-process-group-body="" className="min-w-0 ml-5 mt-1 border-l-2 border-border-subtle pl-3">
			<ProcessGroupBodyScrollContext.Provider value>
				<FlatTimelineViewport
					ref={api}
					processBody
					overscanPx={100}
					plainContent
					openAtEnd
					initialReadingAnchors={initial}
					liteMode={liteMode}
					suspended={suspended}
					rows={rows}
					renderRow={(id) => {
						const row = byId.get(id);
						return row ? render(row) : null;
					}}
					onWheel={wheel}
					onCommittedPaint={commit}
				/>
			</ProcessGroupBodyScrollContext.Provider>
		</div>
	);
}
