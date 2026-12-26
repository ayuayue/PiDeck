import { memo, useCallback, type ReactNode } from "react";
import type { RowId } from "./timelineVisibleRows";
import type { TimelinePaintWindow } from "./timelineRowGeometry";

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
export function FlatTimelineRows({ window, renderRow, registerRow, unloadedTail }: { window: TimelinePaintWindow; renderRow: RenderRow; registerRow?: RegisterRow; unloadedTail?: ReactNode }) {
	const { layout, range } = window;
	const mounted: ReactNode[] = [];
	for (let index = range.start; index < range.end; index++) {
		const id = layout.rowAt(index);
		if (id !== undefined) mounted.push(<FlatTimelinePlacedRow key={id} id={id} index={index} top={layout.topAt(index)} renderRow={renderRow} registerRow={registerRow} />);
	}
	return (
		<div data-flat-timeline-rows="" className="relative w-full shrink-0" style={{ height: layout.height + (window.trailingSpacePx ?? 0) }}>
			{mounted}
			{window.trailingSpacePx && unloadedTail ? (
				<div data-timeline-unloaded-tail="" className="absolute inset-x-0 overflow-hidden text-xs text-muted-foreground" style={{ top: layout.height, height: window.trailingSpacePx }}>
					{unloadedTail}
				</div>
			) : null}
		</div>
	);
}
