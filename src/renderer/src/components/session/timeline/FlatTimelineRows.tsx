import { memo, useCallback, type ReactNode } from "react";
import type { RowId } from "./timelineVisibleRows";
import { TIMELINE_NEWER_CONTROL_PX, timelineNewerControlSpace, type TimelinePaintWindow } from "./timelineRowGeometry";

export type RegisterRow = (id: RowId, node: HTMLDivElement | null) => void;
type RenderRow = (id: RowId) => ReactNode;

const FlatTimelinePlacedRow = memo(function FlatTimelinePlacedRow({ id, index, top, renderRow, registerRow }: { id: RowId; index: number; top: number; renderRow: RenderRow; registerRow?: RegisterRow }) {
	const ref = useCallback((node: HTMLDivElement | null) => registerRow?.(id, node), [id, registerRow]);
	return (
		<div ref={ref} data-timeline-row-id={id} data-timeline-row-index={index} className="absolute inset-x-0 top-0 flow-root min-w-0" style={{ transform: `translateY(${top}px)` }}>
			{renderRow(id)}
		</div>
	);
});

/** Single flat paint surface. There is no nested scroller or per-subtree
 * virtualizer. Callers own the viewport, row metadata and on-demand data. */
export function FlatTimelineRows({ window, renderRow, registerRow, unloadedTail, retainedRows }: { window: TimelinePaintWindow; renderRow: RenderRow; registerRow?: RegisterRow; unloadedTail?: ReactNode; retainedRows?: readonly RowId[] }) {
	const { layout, range } = window;
	const mounted: ReactNode[] = [];
	let retained: number[] | undefined;
	if (retainedRows?.length) {
		const indices = new Set<number>();
		for (const id of retainedRows) {
			const index = layout.indexOf(id);
			if (index !== undefined && (index < range.start || index >= range.end)) indices.add(index);
		}
		retained = [...indices].sort((a, b) => a - b);
	}
	const mount = (index: number) => {
		const id = layout.rowAt(index);
		if (id !== undefined) mounted.push(<FlatTimelinePlacedRow key={id} id={id} index={index} top={layout.topAt(index)} renderRow={renderRow} registerRow={registerRow} />);
	};
	if (retained) for (const index of retained) if (index < range.start) mount(index);
	for (let index = range.start; index < range.end; index++) mount(index);
	if (retained) for (const index of retained) if (index >= range.end) mount(index);
	return (
		<div data-flat-timeline-rows="" className="relative w-full shrink-0" style={{ height: layout.height + (window.trailingSpacePx ?? 0) }}>
			{mounted}
			{window.trailingSpacePx && unloadedTail ? (
				<div data-timeline-unloaded-tail="" className="absolute inset-x-0 overflow-hidden text-xs text-muted-foreground" style={{ top: layout.height, height: window.trailingSpacePx, paddingTop: Math.max(0, timelineNewerControlSpace(layout, window.viewportHeight) - TIMELINE_NEWER_CONTROL_PX) }}>
					{unloadedTail}
				</div>
			) : null}
		</div>
	);
}
