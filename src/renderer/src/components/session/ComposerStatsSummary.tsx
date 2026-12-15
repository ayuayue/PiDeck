import { useLayoutEffect, useRef, useState } from "react";
import type { ComposerStatPart } from "./ComposerStatsLine";
import { t } from "../../i18n";

/** Keep every enabled metric eligible; width only affects this temporary projection. */
export function composerSummaryCandidates(parts: readonly ComposerStatPart[]): ComposerStatPart[] {
	return [...parts];
}

/** Fit whole labels in priority order; never truncate a value or shrink its font to make it fit. */
export function fitComposerSummary(widths: readonly number[], availableWidth: number): number[] {
	const selected: number[] = [];
	let used = 0;
	for (let index = 0; index < widths.length; index++) {
		const width = widths[index];
		const next = used + (selected.length ? 8 : 0) + width;
		if (width > 0 && next <= availableWidth - 2) {
			selected.push(index);
			used = next;
		}
	}
	return selected;
}

/** Measure translated labels at the real pane width; resize never changes the user's saved switches. */
export function ComposerStatsSummary(props: { parts: readonly ComposerStatPart[]; onDetails: () => void; detailsOpen: boolean }) {
	const slotRef = useRef<HTMLDivElement>(null);
	const measureRef = useRef<HTMLDivElement>(null);
	const [selection, setSelection] = useState<{ key: string; indexes: number[] }>({ key: "", indexes: [] });
	const candidates = composerSummaryCandidates(props.parts);
	const key = candidates.map((part) => `${part.metric}\u0000${part.text}`).join("\u0001");
	useLayoutEffect(() => {
		const slot = slotRef.current;
		const labels = measureRef.current;
		if (!slot || !labels) return;
		const measure = () => {
			const widths = Array.from(labels.children, (node) => node.getBoundingClientRect().width).slice(0, candidates.length);
			const indexes = fitComposerSummary(widths, slot.getBoundingClientRect().width);
			setSelection((previous) => (previous.key === key && previous.indexes.join() === indexes.join() ? previous : { key, indexes }));
		};
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(slot);
		observer.observe(labels);
		return () => observer.disconnect();
	}, [key, candidates.length]);
	const visible = (selection.key === key ? selection.indexes : []).filter((index) => index >= 0 && index < candidates.length);
	return (
		<div ref={slotRef} className="relative flex min-w-0 flex-1 justify-end" data-testid="composer-stats-summary">
			{/* Intrinsic-size probes are out of flow and excluded from the accessibility tree. */}
			<div className="pointer-events-none invisible absolute size-0 overflow-hidden" aria-hidden="true">
				<div ref={measureRef} className="flex w-max gap-2 whitespace-nowrap">
					{/* 多窗口配额（如 5h + 周）共享 metric="providerUsage"，探针必须带下标防 React 重复 key 遗留孤儿 DOM。 */}
					{candidates.map((part, index) => (
						<span key={`${part.metric}-${index}`}>{part.text}</span>
					))}
				</div>
			</div>
			{visible.length > 0 && (
				<button
					type="button"
					className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					onClick={props.onDetails}
					aria-haspopup="dialog"
					aria-expanded={props.detailsOpen}
					aria-label={t("composerStats.details")}
				>
					{visible.map((index) => {
						const part = candidates[index];
						return (
							<span key={`${part.metric}-${index}`} data-metric={part.metric} title={part.hint}>
								{part.text}
							</span>
						);
					})}
				</button>
			)}
		</div>
	);
}
