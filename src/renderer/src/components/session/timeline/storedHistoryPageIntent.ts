import type { TimelinePaintWindow } from "./timelineRowGeometry";

export type StoredHistoryPageDirection = "older" | "newer";

/** A data/layout commit is not a request to change the reading window.
 * Only movement within the same geometry may advance a near-edge cursor. */
export function readStoredHistoryPageIntent(previous: TimelinePaintWindow | undefined, current: TimelinePaintWindow): StoredHistoryPageDirection | undefined {
	if (!previous || previous.layout !== current.layout || current.range.start === current.range.end) return undefined;
	// The first mounted row may itself span several screens. Do not slide
	// the disk window in the middle of a local drag just because it is mounted.
	const margin = Math.min(192, current.viewportHeight / 3);
	if (current.scrollTop < previous.scrollTop && current.range.start === 0 && current.scrollTop <= margin) return "older";
	if (current.scrollTop > previous.scrollTop && current.range.end === current.layout.count && current.layout.height - current.scrollTop - current.viewportHeight <= margin) return "newer";
	return undefined;
}

/** A first paint with a complete disk window and no saved reading should preload
 * one older page when all mounted content still leaves a genuine empty tail. */
export function shouldFillInitialStoredHistoryWindow(input: { movement: "layout" | "navigation" | "scroll"; initialFollow: boolean; paint: TimelinePaintWindow; openAtEnd?: boolean; hasSelection: boolean; hasInitialReading: boolean; hasOlder: boolean; pending: boolean; restoring: boolean }): boolean {
	const { movement, paint } = input;
	// The first estimates can overfill the viewport before rows have been measured.
	const initialFollowEnd = input.initialFollow && input.openAtEnd === true && movement !== "scroll" && !input.hasSelection;
	return initialFollowEnd && !input.hasInitialReading && input.hasOlder && !input.pending && !input.restoring && paint.layout.count > 0 && paint.layout.height + (paint.trailingSpacePx ?? 0) < paint.viewportHeight - 1;
}

export function resolveInitialStoredHistoryPageIntent(requested: StoredHistoryPageDirection | undefined, input: Parameters<typeof shouldFillInitialStoredHistoryWindow>[0]): { direction: StoredHistoryPageDirection | undefined; fillInitialWindow: boolean } {
	const fillInitialWindow = shouldFillInitialStoredHistoryWindow(input);
	return { direction: fillInitialWindow ? "older" : requested, fillInitialWindow };
}

export function advanceStoredHistoryPageTicket(current: number, direction: StoredHistoryPageDirection | undefined): number {
	return direction === undefined ? current : current + 1;
}

/** No scroll event fires when the requested movement is clamped (including a window shorter than its viewport). */
export function readStoredHistoryClampedWheel(scrollTop: number, maxScrollTop: number, deltaY: number): StoredHistoryPageDirection | undefined {
	if (deltaY < 0 && scrollTop <= 1) return "older";
	if (deltaY > 0 && scrollTop >= maxScrollTop - 1) return "newer";
	return undefined;
}

/** A fully folded, non-scrollable window can represent thousands of source
 * entries. Pinning both ends defeats eviction even though a whole viewport
 * of wheel input has asked to leave that window. Keep the leading edge only. */
export function historyPagePins(pins: readonly string[], paint: TimelinePaintWindow | undefined, delta: number, initialTailId?: string) {
	// Initial backfill is speculative. Its measured rows may omit the last
	// answer, but trimming that answer would silently move the user off EOF.
	if (initialTailId && delta === 0) return [initialTailId, ...pins];
	if (!paint || paint.viewportHeight <= 0 || Math.abs(delta) < paint.viewportHeight || paint.layout.height > paint.viewportHeight + 1) return pins;
	return delta < 0 ? pins.slice(0, 1) : pins.slice(-1);
}

export function nestedWheelOwner(target: EventTarget | null, viewport: HTMLElement, deltaY: number) {
	for (let node = target instanceof Element ? target : null; node && node !== viewport; node = node.parentElement) {
		if (node.scrollHeight <= node.clientHeight) continue;
		const style = getComputedStyle(node);
		if (!/^(auto|scroll)$/.test(style.overflowY)) continue;
		if (style.overscrollBehaviorY === "contain" || style.overscrollBehaviorY === "none") return true;
		if (!readStoredHistoryClampedWheel(node.scrollTop, node.scrollHeight - node.clientHeight, deltaY)) return true;
	}
	return false;
}
