type VerticalBounds = { readonly top: number; readonly bottom: number };

export const TIMELINE_LAYOUT_ERROR_LIMIT_PX = 1;

/** Inspect painted rows in order, clipped to the viewport rather than the overscan buffer. */
export function measureTimelinePaintSeams(view: VerticalBounds, rows: readonly VerticalBounds[]) {
	let gap = 0;
	let overlap = 0;
	let edge = view.top;
	for (const row of rows) {
		const top = Math.max(row.top, view.top);
		const bottom = Math.min(row.bottom, view.bottom);
		if (bottom <= top) continue;
		gap = Math.max(gap, top - edge);
		overlap = Math.max(overlap, Math.min(edge, bottom) - top);
		edge = Math.max(edge, bottom);
	}
	return { gap: Math.max(gap, view.bottom - edge), overlap };
}

/** Diagnostic only. Distinguish unpainted space within the declared loaded-row
 * layer from blank viewport below it. This does not relax the full-viewport gate
 * or prove that the source projection itself has no missing rows. */
export function measureTimelineLoadedCoverage(view: VerticalBounds, loaded: VerticalBounds, rows: readonly VerticalBounds[]) {
	const clipped = { top: Math.max(view.top, loaded.top), bottom: Math.min(view.bottom, loaded.bottom) };
	const afterLoaded = Math.max(0, view.bottom - Math.max(view.top, loaded.bottom));
	if (clipped.bottom <= clipped.top) return { insideGap: 0, insideOverlap: 0, afterLoaded };
	const { gap, overlap } = measureTimelinePaintSeams(clipped, rows);
	return { insideGap: gap, insideOverlap: overlap, afterLoaded };
}
