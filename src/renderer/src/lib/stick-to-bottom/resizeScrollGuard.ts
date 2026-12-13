/** 读历史时不接管位置；仅小幅增高沿用调用方的动画。 */
export function resizeFollowMode(following: boolean, delta: number, threshold: number, instant: boolean) {
	if (!following) return "keep";
	return instant || delta <= 0 || delta >= threshold ? "instant" : "animate";
}

/**
 * Resize-induced scroll events must not be treated as reader scroll intent.
 *
 * A generation token is required instead of comparing the pixel difference:
 * streaming rows commonly grow by the same line height in consecutive frames.
 * An older cleanup must never clear the guard installed by a newer resize.
 */
export type ResizeScrollGuardState = {
	resizeDifference: number;
	resizeGeneration: number;
};

/** Mark the latest layout resize and return its unique cleanup token. */
export function markResizeScrollGuard(state: ResizeScrollGuardState, difference: number): number {
	state.resizeDifference = difference;
	state.resizeGeneration += 1;
	return state.resizeGeneration;
}

/** Clear only the guard that is still the latest observed resize. */
export function clearResizeScrollGuard(state: ResizeScrollGuardState, generation: number): void {
	if (state.resizeGeneration === generation) {
		state.resizeDifference = 0;
	}
}
