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

/** No scroll event fires when the requested movement is clamped (including a window shorter than its viewport). */
export function readStoredHistoryClampedWheel(scrollTop: number, maxScrollTop: number, deltaY: number): StoredHistoryPageDirection | undefined {
	if (deltaY < 0 && scrollTop <= 1) return "older";
	if (deltaY > 0 && scrollTop >= maxScrollTop - 1) return "newer";
	return undefined;
}

/** A fully folded, non-scrollable window can represent thousands of source
 * entries. Pinning both ends defeats eviction even though a whole viewport
 * of wheel input has asked to leave that window. Keep the leading edge only. */
export function historyPagePins(pins: readonly string[], paint: TimelinePaintWindow | undefined, delta: number) {
	if (!paint || paint.viewportHeight <= 0 || Math.abs(delta) < paint.viewportHeight || paint.layout.height > paint.viewportHeight + 1) return pins;
	return delta < 0 ? pins.slice(0, 1) : pins.slice(-1);
}
