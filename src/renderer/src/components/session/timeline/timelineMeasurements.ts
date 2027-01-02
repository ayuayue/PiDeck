import type { RowId } from "./timelineVisibleRows";

export interface Measurement {
	height: number;
	width: number;
	version: string | number | undefined;
}
interface Samples {
	values: ReadonlyMap<RowId, Measurement>;
	generation: number;
	resetAt: number;
	pending: ReadonlyMap<RowId, { generation: number; sample: Measurement }>;
}
export function createTimelineMeasurements(): Samples {
	return { values: new Map(), generation: 0, resetAt: 0, pending: new Map() };
}

/** Retain only measurements newer than the committed layout, independently
 * of the bounded re-entry cache. React may batch multiple observer updates. */
export function mergeTimelineMeasurements(prev: Samples, batch: ReadonlyMap<RowId, Measurement>, reset: boolean, pinned: ReadonlySet<RowId>, committed = prev.generation): Samples {
	const generation = prev.generation + 1;
	let next: Map<RowId, Measurement> | undefined = reset ? new Map() : undefined;
	const observed = new Map<RowId, { generation: number; sample: Measurement }>();
	for (const [id, sample] of batch) {
		const before = reset ? undefined : prev.values.get(id);
		if (before?.height === sample.height && before.width === sample.width && before.version === sample.version) continue;
		observed.set(id, { generation, sample });
		(next ??= new Map(prev.values)).set(id, sample);
	}
	if (!next) return prev;
	if (next.size > 4096) {
		for (const id of next.keys()) {
			if (next.size <= 3072) break;
			if (!pinned.has(id) && !batch.has(id)) next.delete(id);
		}
	}
	if (!reset) {
		for (const [id, prior] of prev.pending) {
			if (prior.generation > committed && !observed.has(id)) observed.set(id, prior);
		}
	}
	return { values: next, generation, resetAt: reset ? generation : prev.resetAt, pending: observed };
}

export function readTimelineHeightCorrections(samples: Samples, committed: number, width: number, readVersion?: (id: RowId) => Measurement["version"]): ReadonlyMap<RowId, number> | undefined {
	if (samples.resetAt > committed) return undefined;
	const updates = new Map<RowId, number>();
	for (const [id, { generation, sample }] of samples.pending) {
		if (generation > committed && sample.width === width && sample.version === readVersion?.(id)) updates.set(id, sample.height);
	}
	return updates;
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
