import type { RowId } from "./timelineVisibleRows";

export interface Measurement {
	height: number;
	width: number;
	version: string | number | undefined;
}
interface Samples {
	values: Map<RowId, Measurement>;
	generation: number;
	changed: Set<RowId>;
	reset: boolean;
}

// The persistent geometry still owns measured offsets for this projection.
// Evict only the re-entry cache, never invalidate mounted rows just because
// a long expanded process has more slots than the cache budget.
export function mergeTimelineMeasurements(prev: Samples, batch: ReadonlyMap<RowId, Measurement>, reset: boolean, pinned: ReadonlySet<RowId>): Samples {
	const changed = new Set<RowId>();
	let next: Map<RowId, Measurement> | undefined = reset ? new Map() : undefined;
	for (const [id, sample] of batch) {
		const before = reset ? undefined : prev.values.get(id);
		if (before?.height === sample.height && before.width === sample.width && before.version === sample.version) continue;
		changed.add(id);
		(next ??= new Map(prev.values)).set(id, sample);
	}
	if (!next) return prev;
	if (next.size > 4096) {
		for (const id of next.keys()) {
			if (next.size <= 3072) break;
			if (!pinned.has(id) && !batch.has(id)) next.delete(id);
		}
	}
	return { values: next, generation: prev.generation + 1, changed, reset };
}

const typography = ["data-font-base", "data-font-mono", "data-font-size", "data-ui-font-size", "data-chat-font-size", "data-chat-line-height", "data-code-block-wrap", "data-appearance"];
const fonts = ["--font-family-base", "--font-family-mono", "--font-family-md"];
export function timelineTypographyKey(root: HTMLElement) {
	return JSON.stringify([...typography.map((name) => root.getAttribute(name)), ...fonts.map((name) => root.style.getPropertyValue(name))]);
}
export function observeTimelineTypography(refresh: () => void) {
	const root = document.documentElement;
	let committed = timelineTypographyKey(root);
	const observer = new MutationObserver(() => {
		const next = timelineTypographyKey(root);
		if (next === committed) return;
		committed = next;
		refresh();
	});
	observer.observe(root, { attributes: true, attributeFilter: [...typography, "style"] });
	document.fonts.addEventListener("loadingdone", refresh);
	return () => {
		observer.disconnect();
		document.fonts.removeEventListener("loadingdone", refresh);
	};
}
