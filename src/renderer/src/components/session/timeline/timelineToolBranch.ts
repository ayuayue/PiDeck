import type { TimelineProcessChildPage, TimelineProcessGroupHead, TimelineToolSlot } from "../../../../../shared/timelineNodeReads";
import type { RowId, TimelineRowSlot } from "./timelineVisibleRows";

export interface TimelineToolBranch {
	readonly group: TimelineProcessGroupHead;
	/** Child offset within this group, separate from the slot's branch-wide order. */
	readonly slots: ReadonlyMap<number, TimelineToolSlot>;
}

export interface TimelineToolGap {
	readonly start: number;
	readonly end: number;
}

export interface TimelineToolBranchProjection {
	readonly rows: readonly TimelineRowSlot[];
	readonly toolIds: ReadonlyMap<RowId, string>;
	readonly gaps: ReadonlyMap<RowId, TimelineToolGap>;
}

export function createTimelineToolBranch(group: TimelineProcessGroupHead): TimelineToolBranch {
	return { group, slots: new Map() };
}

export function timelineToolRowId(entryId: string): RowId {
	return "tool:" + entryId;
}

export function timelineProcessGroupRowId(groupId: string): RowId {
	return "process-group:" + groupId;
}

export class TimelineToolPageConflict extends Error {}

/** The generation belongs to requests; the row identity belongs to the
 * source entry. Late pages do not change the new group's mounted rows. */
export function mergeTimelineToolPage(branch: TimelineToolBranch, page: TimelineProcessChildPage): TimelineToolBranch {
	if (page.groupId !== branch.group.groupId || page.revision !== branch.group.revision) return branch;
	if (page.total !== branch.group.childCount || !Number.isSafeInteger(page.start) || page.start < 0 || page.slots.length === 0 || page.start > page.total - page.slots.length) throw new TimelineToolPageConflict("TIMELINE_TOOL_PAGE_RANGE_CONFLICT");
	const slots = new Map(branch.slots);
	const indexes = new Map(Array.from(slots, ([position, slot]) => [slot.entryId, position]));
	let changed = false;
	for (let i = 0; i < page.slots.length; i++) {
		const slot = page.slots[i];
		const position = page.start + i;
		const existing = slots.get(position);
		const occupied = indexes.get(slot.entryId);
		if ((occupied !== undefined && occupied !== position) || (existing && (existing.entryId !== slot.entryId || existing.order !== slot.order))) {
			throw new TimelineToolPageConflict("TIMELINE_TOOL_PAGE_IDENTITY_CONFLICT");
		}
		if (!existing) {
			slots.set(position, slot);
			indexes.set(slot.entryId, position);
			changed = true;
		}
	}
	return changed ? { group: branch.group, slots } : branch;
}

export interface TimelineToolCompanion {
	/** Number of indexed tool results before this step in the complete source group. */
	readonly beforeTool: number;
	readonly row: TimelineRowSlot;
}

/** A hole is an explicit continuation row, never a fabricated heading or a
 * zero-height item. Call only for expanded groups; descendants then remain
 * metadata-only until their respective rows reach the viewport buffer. */
export function projectTimelineToolBranch(branch: TimelineToolBranch, companions: readonly TimelineToolCompanion[] = []): TimelineToolBranchProjection {
	const parentId = timelineProcessGroupRowId(branch.group.groupId);
	const rows: TimelineRowSlot[] = [];
	const toolIds = new Map<RowId, string>();
	const gaps = new Map<RowId, TimelineToolGap>();
	const ordered = companions.filter(({ beforeTool, row }) => Number.isSafeInteger(beforeTool) && beforeTool >= 0 && beforeTool <= branch.group.childCount && row.parentId === parentId).sort((a, b) => a.beforeTool - b.beforeTool || a.row.order - b.row.order);
	const append = (row: TimelineRowSlot) => rows.push({ ...row, order: rows.length });
	const addGap = (start: number, end: number) => {
		if (start >= end) return;
		const id = "tool-gap:" + JSON.stringify([branch.group.groupId, start, end]);
		gaps.set(id, { start, end });
		append({ id, parentId, kind: "continuation", order: start });
	};
	let cursor = 0;
	let companionIndex = 0;
	const advance = (offset: number) => {
		while (companionIndex < ordered.length && ordered[companionIndex].beforeTool <= offset) {
			const companion = ordered[companionIndex++];
			addGap(cursor, companion.beforeTool);
			append(companion.row);
			cursor = companion.beforeTool;
		}
		addGap(cursor, offset);
	};
	for (const [offset, slot] of [...branch.slots].sort(([a], [b]) => a - b)) {
		advance(offset);
		const id = timelineToolRowId(slot.entryId);
		toolIds.set(id, slot.entryId);
		append({ id, parentId, kind: "header", order: offset });
		cursor = offset + 1;
	}
	advance(branch.group.childCount);
	return { rows, toolIds, gaps };
}
