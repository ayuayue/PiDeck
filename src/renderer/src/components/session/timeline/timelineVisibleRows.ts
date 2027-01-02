export type RowId = string;

export interface TimelineRowSlot {
	readonly id: RowId;
	readonly parentId: RowId | null;
	/** Canonical position within the parent, not an offset in a fetched page. */
	readonly order: number;
	readonly kind: "header" | "body" | "continuation";
	readonly expandable?: boolean;
}

export interface VisibleTimelineRow extends TimelineRowSlot {
	readonly depth: number;
}

/** Metadata-only view. Looking up a slot must not read its heading or body. */
export interface TimelineTreeSlots {
	children(parent: RowId | null): readonly TimelineRowSlot[];
}

export interface TimelineRowRead {
	readonly id: RowId;
	readonly part: TimelineRowSlot["kind"];
}

/** Merge two partial sibling windows. Reject an input that changes an existing
 * row's identity/position: a new branch projection belongs in a new store. */
export function mergeTimelineSiblingSlots(previous: readonly TimelineRowSlot[], page: readonly TimelineRowSlot[]): TimelineRowSlot[] {
	const slots = new Map<RowId, TimelineRowSlot>();
	const orders = new Map<number, RowId>();
	const parentId = previous[0]?.parentId ?? page[0]?.parentId ?? null;
	for (const range of [previous, page]) {
		for (const slot of range) {
			const prior = slots.get(slot.id);
			const occupied = orders.get(slot.order);
			if (slot.parentId !== parentId || !Number.isSafeInteger(slot.order) || slot.order < 0 || (occupied !== undefined && occupied !== slot.id) || (prior && (prior.order !== slot.order || prior.kind !== slot.kind || Boolean(prior.expandable) !== Boolean(slot.expandable)))) {
				throw new Error("TIMELINE_ROW_WINDOW_IDENTITY_CONFLICT");
			}
			if (!prior) slots.set(slot.id, slot);
			orders.set(slot.order, slot.id);
		}
	}
	return [...slots.values()].sort((a, b) => a.order - b.order);
}

/** A collapsed node is a leaf of the projection even if the store remembers
 * open descendants. The renderer can hand the result to one flat virtualizer. */
export function projectTimelineRows(tree: TimelineTreeSlots, expanded: ReadonlySet<RowId>): VisibleTimelineRow[] {
	return projectTimelineBranch(tree, expanded, null, 0);
}

function projectTimelineBranch(tree: TimelineTreeSlots, expanded: ReadonlySet<RowId>, parent: RowId | null, depth: number): VisibleTimelineRow[] {
	const rows: VisibleTimelineRow[] = [];
	const seen = new Set<RowId>();
	const stack = [{ siblings: tree.children(parent), next: 0, parent, depth }];
	while (stack.length > 0) {
		const frame = stack[stack.length - 1];
		const slot = frame.siblings[frame.next++];
		if (!slot) {
			stack.pop();
			continue;
		}
		if (slot.parentId !== frame.parent || seen.has(slot.id)) throw new Error("TIMELINE_ROW_TREE_IDENTITY_CONFLICT");
		seen.add(slot.id);
		rows.push({ ...slot, depth: frame.depth });
		if (slot.kind === "header" && slot.expandable && expanded.has(slot.id)) {
			stack.push({ siblings: tree.children(slot.id), next: 0, parent: slot.id, depth: frame.depth + 1 });
		}
	}
	return rows;
}

export interface TimelineProjection {
	readonly expanded: ReadonlySet<RowId>;
	readonly rows: readonly VisibleTimelineRow[];
}

/** Refresh only the affected visible branch after a fold or child-page commit.
 * Offscreen mounting is the virtualizer's job, not an expansion-state change. */
export function refreshTimelineBranch(tree: TimelineTreeSlots, state: TimelineProjection, id: RowId): TimelineProjection {
	const start = state.rows.findIndex((row) => row.id === id);
	const parent = state.rows[start];
	if (!parent || parent.kind !== "header" || !parent.expandable) return state;
	let stop = start + 1;
	while (stop < state.rows.length && state.rows[stop].depth > parent.depth) stop++;
	const body = state.expanded.has(id) ? projectTimelineBranch(tree, state.expanded, id, parent.depth + 1) : [];
	if (body.length === 0 && stop === start + 1) return state;
	const before = state.rows.slice(0, start + 1);
	const after = state.rows.slice(stop);
	if (body.length > 0) {
		const branchIds = new Set(body.map((row) => row.id));
		if (before.some((row) => branchIds.has(row.id)) || after.some((row) => branchIds.has(row.id))) {
			throw new Error("TIMELINE_ROW_TREE_IDENTITY_CONFLICT");
		}
	}
	return { expanded: state.expanded, rows: [...before, ...body, ...after] };
}

/** Drop only the selected path's descendants. Parent links remain available
 * when the member is outside the mounted window. Never request child payloads. */
export function collapseTimelineBranch(expanded: ReadonlySet<RowId>, id: RowId, parentOf: (key: RowId) => RowId | null | undefined) {
	const next = new Set(expanded);
	next.delete(id);
	for (const child of expanded) {
		const seen = new Set<RowId>();
		for (let parent = parentOf(child); parent != null; parent = parentOf(parent)) {
			if (parent === id) {
				next.delete(child);
				break;
			}
			if (seen.has(parent)) throw new Error("TIMELINE_NAVIGATION_PARENT_CYCLE");
			seen.add(parent);
		}
	}
	return next.size === expanded.size ? expanded : next;
}

export function setTimelineNodeExpanded(tree: TimelineTreeSlots & { parentOf?: (key: RowId) => RowId | null | undefined }, state: TimelineProjection, id: RowId, open: boolean): TimelineProjection {
	if (state.expanded.has(id) === open) return state;
	const parents = !open && !tree.parentOf ? new Map(state.rows.map((row) => [row.id, row.parentId])) : undefined;
	const expanded = open ? new Set(state.expanded).add(id) : collapseTimelineBranch(state.expanded, id, (key) => (tree.parentOf ? tree.parentOf(key) : parents?.get(key)));
	return refreshTimelineBranch(tree, { expanded, rows: state.rows }, id);
}

/** The list's half-open row range includes its bounded buffer. Geometry and
 * read decisions are separate: overscan never opens a folded branch. */
export function readTimelineRowWindow(rows: readonly VisibleTimelineRow[], start: number, end: number): TimelineRowRead[] {
	const first = Math.max(0, start);
	const last = Math.min(rows.length, Math.max(first, end));
	const reads: TimelineRowRead[] = [];
	for (let i = first; i < last; i++) reads.push({ id: rows[i].id, part: rows[i].kind });
	return reads;
}

export interface TimelineReadingAnchor {
	readonly rowId: RowId;
	/** Viewport top minus row top; signed when the row starts below the viewport. */
	readonly offsetPx: number;
}

// Attaching a runtime can replace a history group ID while retaining every
// member ID. Only the current tree can identify the saved row's new parent.
export function restoreProcessReading(readings: Map<RowId, TimelineReadingAnchor>, id: RowId, parentOf: (row: RowId) => RowId | null | undefined): boolean {
	const previousAnchor = readings.get(id);
	if (previousAnchor && parentOf(previousAnchor.rowId) === id) return true;
	for (const [previous, anchor] of readings) {
		if (parentOf(anchor.rowId) !== id) continue;
		readings.delete(previous);
		readings.set(id, anchor);
		return true;
	}
	// Deferred branches can be closed before their children have been indexed.
	return previousAnchor !== undefined;
}

export function captureTimelineReadingAnchor(rowId: RowId, rowTop: number, viewportTop: number): TimelineReadingAnchor {
	return { rowId, offsetPx: viewportTop - rowTop };
}

/** Convert the same reading point to the new layout. An absent row is not
 * permission to guess a neighbor; the controller may choose an explicitly
 * captured ancestor only if the reader intentionally closed the branch. */
export function rebaseTimelineReadingAnchor(anchor: TimelineReadingAnchor, rowTop: (id: RowId) => number | undefined, maxScrollTop: number): { scrollTop: number; residual: number } | undefined {
	const top = rowTop(anchor.rowId);
	if (top === undefined) return undefined;
	const desired = top + anchor.offsetPx;
	const scrollTop = Math.max(0, Math.min(Math.max(0, maxScrollTop), desired));
	return { scrollTop, residual: desired - scrollTop };
}
