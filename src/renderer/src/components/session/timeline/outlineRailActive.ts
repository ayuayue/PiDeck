/**
 * Pure selection rules for the session outline rail.
 *
 * Positions are measured in timeline content coordinates, so scroll handling can
 * locate the active checkpoint without reading message DOM geometry every frame.
 */
import type { TimelineRowLayout } from "./timelineRowGeometry";

export function projectOutlineRailPositions(layout: Pick<TimelineRowLayout, "topOf">, items: readonly { id: string; entryId?: string }[], byEntry: Pick<ReadonlyMap<string, string>, "get">, byMessage: Pick<ReadonlyMap<string, string>, "get">): OutlineItemPosition[] {
	const positions: OutlineItemPosition[] = [];
	for (const item of items) {
		const row = (item.entryId ? byEntry.get(item.entryId) : undefined) ?? byMessage.get(item.id);
		const top = row === undefined ? undefined : layout.topOf(row);
		if (top !== undefined && Number.isFinite(top)) positions.push({ id: item.id, top });
	}
	return positions.sort((left, right) => left.top - right.top);
}
export type OutlineItemWithId = {
	id: string;
};

export type OutlineItemPosition = {
	id: string;
	top: number;
};

export type OutlineItemIndex = ReadonlyMap<string, number>;
export type OutlineRailItem = OutlineItemWithId & {
	role: string;
	title: string;
	entryId?: string;
	searchText?: string;
	persistedTimestamp?: number;
	pending?: boolean;
	time: string;
};

export function areOutlineRailItemsEqual(previous: readonly OutlineRailItem[], next: readonly OutlineRailItem[]): boolean {
	if (previous === next) return true;
	if (previous.length !== next.length) return false;
	for (let index = 0; index < previous.length; index += 1) {
		const left = previous[index]!;
		const right = next[index]!;
		if (left.entryId !== right.entryId || left.searchText !== right.searchText || left.persistedTimestamp !== right.persistedTimestamp || left.pending !== right.pending || left.id !== right.id || left.role !== right.role || left.title !== right.title || left.time !== right.time) return false;
	}
	return true;
}

export function createOutlineItemIndex<T extends OutlineItemWithId>(items: readonly T[]): OutlineItemIndex {
	const indexById = new Map<string, number>();
	for (let index = 0; index < items.length; index += 1) {
		indexById.set(items[index]!.id, index);
	}
	return indexById;
}

/**
 * 视口贴底容差（px）：Windows 高 DPI（125%/150%/175%）浮点舍入与亚像素布局
 * 在滚到底部后仍可能残留 1~2px 余量，按已到底部处理，避免最后一条短轮次永远达不到
 * 视口顶部锚点而无法高亮。
 */
export const OUTLINE_BOTTOM_TOLERANCE_PX = 4;

export type OutlineViewportMetrics = {
	scrollTop: number;
	clientHeight: number;
	scrollHeight: number;
};

/**
 * 判断滚动容器是否已到达物理底部（含内容不足一屏、无需滚动的场景）。
 * 容器未完成布局（clientHeight <= 0）时返回 false，避免隐藏标签页误判到底。
 */
export function isOutlineViewportAtBottom(viewport: OutlineViewportMetrics): boolean {
	if (viewport.clientHeight <= 0) return false;
	return viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - OUTLINE_BOTTOM_TOLERANCE_PX;
}

/**
 * Returns the last checkpoint at or above the viewport anchor, or the final
 * checkpoint when the timeline has reached the bottom so a short last turn
 * still activates its tick. Positions must be finite and sorted from top to
 * bottom, which makes the scroll hot path a binary search instead of a full
 * message-DOM scan.
 */
export function resolveActiveOutlineItemId(positions: readonly OutlineItemPosition[], anchorOffset: number, viewport?: OutlineViewportMetrics): string | undefined {
	if (positions.length === 0) return undefined;
	if (viewport && isOutlineViewportAtBottom(viewport)) {
		return positions[positions.length - 1]!.id;
	}

	let low = 0;
	let high = positions.length - 1;
	let activeIndex = -1;

	while (low <= high) {
		const middle = (low + high) >>> 1;
		const position = positions[middle]!;
		if (position.top <= anchorOffset) {
			activeIndex = middle;
			low = middle + 1;
		} else {
			high = middle - 1;
		}
	}

	return activeIndex >= 0 ? positions[activeIndex]!.id : positions[0]?.id;
}

/**
 * A long history may be sampled to fit the available rail height. Keep the
 * current location visible by highlighting the closest rendered checkpoint.
 */
export function resolveVisibleRailActiveId<T extends OutlineItemWithId>(activeId: string | undefined, sourceIndexById: OutlineItemIndex, railItems: readonly T[]): string | undefined {
	if (!activeId) return undefined;

	const sourceIndex = sourceIndexById.get(activeId);
	if (sourceIndex === undefined) return undefined;

	let nearestId: string | undefined;
	let nearestDistance = Number.POSITIVE_INFINITY;
	for (const railItem of railItems) {
		const railIndex = sourceIndexById.get(railItem.id);
		if (railIndex === undefined) continue;
		const distance = Math.abs(railIndex - sourceIndex);
		if (distance < nearestDistance) {
			nearestDistance = distance;
			nearestId = railItem.id;
		}
	}

	return nearestId;
}
