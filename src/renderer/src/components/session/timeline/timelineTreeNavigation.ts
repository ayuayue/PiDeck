import { refreshTimelineBranch, type RowId, type TimelineProjection, type TimelineTreeSlots, type VisibleTimelineRow } from "./timelineVisibleRows";

export interface TimelineNodeLocator {
	/** Undefined means the containing node page is not indexed locally. */
	parentOf(id: RowId): RowId | null | undefined;
}

/** Unknown or cyclic ancestry cannot be opened without resolving a source node page. */
export function timelineRevealAncestors(row: RowId, locator: TimelineNodeLocator): readonly RowId[] | undefined {
	const visited = new Set<RowId>();
	const parents: RowId[] = [];
	let current = row;
	while (!visited.has(current)) {
		visited.add(current);
		const parent = locator.parentOf(current);
		if (parent === undefined) return undefined;
		if (parent === null) return parents;
		parents.push(parent);
		current = parent;
	}
	return undefined;
}
/** Resolve a reveal without unfolding nodes. Unknown ancestry must take the paging path. */
export function findVisibleTimelineTarget(row: RowId, locator: TimelineNodeLocator, expanded?: ReadonlySet<RowId>): RowId | undefined {
	const parents = timelineRevealAncestors(row, locator);
	if (!parents) return undefined;
	let target = row;
	for (const parent of parents) if (!expanded?.has(parent)) target = parent;
	return target;
}

/** Find the reading fallback from the same tree that produced the painted row. */
export function findTimelineRoot(row: RowId, locator: TimelineNodeLocator): RowId | undefined {
	return findVisibleTimelineTarget(row, locator);
}

/** A disappeared row is a collapse only if an actual ancestor changed from
 * open to closed in the same commit. A missing page must not jump to a header. */
export function resolveTimelineCollapseFallback(row: RowId, locator: TimelineNodeLocator, previousExpanded: ReadonlySet<RowId>, nextExpanded: ReadonlySet<RowId>): RowId | undefined {
	if (previousExpanded === nextExpanded) return undefined;
	const seen = new Set([row]);
	let collapsed: RowId | undefined;
	for (let ancestor = locator.parentOf(row); ancestor != null; ancestor = locator.parentOf(ancestor)) {
		if (seen.has(ancestor)) throw new Error("TIMELINE_NAVIGATION_PARENT_CYCLE");
		seen.add(ancestor);
		if (previousExpanded.has(ancestor) && !nextExpanded.has(ancestor)) collapsed = ancestor;
	}
	return collapsed;
}

export type TimelineNavigation = { readonly kind: "ready"; readonly rowId: RowId; readonly state: TimelineProjection } | { readonly kind: "needs-page"; readonly rowId: RowId; readonly state: TimelineProjection };

/** Resolve a search, outline, or explicit jump without querySelector. Only
 * the target's ancestor chain opens; a sibling's saved state is untouched. */
export function expandTimelineAncestors(tree: TimelineTreeSlots, locator: TimelineNodeLocator, state: TimelineProjection, target: RowId): TimelineNavigation {
	const ready = (next: TimelineProjection): TimelineNavigation => ({ kind: "ready", rowId: target, state: next });
	if (state.rows.some((row) => row.id === target)) return ready(state);
	const visited = new Set<RowId>();
	const ancestors: RowId[] = [];
	let current: RowId = target;
	for (;;) {
		if (visited.has(current)) throw new Error("TIMELINE_NAVIGATION_PARENT_CYCLE");
		visited.add(current);
		const parent = locator.parentOf(current);
		if (parent === undefined) return { kind: "needs-page", rowId: current, state };
		if (parent === null) break;
		ancestors.push(parent);
		current = parent;
	}
	const closestVisible = ancestors.find((id) => state.rows.some((row) => row.id === id));
	if (closestVisible === undefined) return { kind: "needs-page", rowId: current, state };
	const expanded = new Set(state.expanded);
	for (const id of ancestors) expanded.add(id);
	const next = refreshTimelineBranch(tree, { expanded, rows: state.rows }, closestVisible);
	return next.rows.some((row) => row.id === target) ? ready(next) : { kind: "needs-page", rowId: target, state: next };
}

export interface TimelineExportSelection {
	readonly rows: readonly VisibleTimelineRow[];
	readonly unresolved: readonly RowId[];
}

/** Resolve explicit export against logical visibility, not the mounted
 * buffer. The caller must handle unresolved IDs before serializing. */
export function selectTimelineRowsForExport(rows: readonly VisibleTimelineRow[], ids: ReadonlySet<RowId>): TimelineExportSelection {
	const unresolved = new Set(ids);
	const selected = rows.filter((row) => unresolved.delete(row.id));
	return { rows: selected, unresolved: [...unresolved] };
}
