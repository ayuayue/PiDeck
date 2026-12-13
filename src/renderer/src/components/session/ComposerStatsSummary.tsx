import { useLayoutEffect, useRef, useState } from "react";
import type { ComposerStatPart } from "./ComposerStatsLine";
import { t } from "../../i18n";

/** Summary is a priority projection, not another persisted preference. At most one speed is shown. */
export function composerSummaryCandidates(parts: readonly ComposerStatPart[]): ComposerStatPart[] {
	const find = (metric: ComposerStatPart["metric"]) => parts.find((part) => part.metric === metric);
	return [find("turns"), find("replyDuration") ?? find("llmDuration"), find("tps") ?? find("sessionTps")].filter((part): part is ComposerStatPart => part !== undefined);
}

/** Fit whole labels in priority order; never truncate a value or shrink its font to make it fit. */
export function fitComposerSummary(widths: readonly number[], availableWidth: number): number[] {
	const selected: number[] = [];
	let used = 0;
	for (let index = 0; index < widths.length && selected.length < 3; index++) {
		const width = widths[index];
		const next = used + (selected.length ? 12 : 0) + width;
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
	const key = candidates.map((part) => `${part.metric}:${part.text}`).join("|");
	useLayoutEffect(() => {
		const slot = slotRef.current;
		const labels = measureRef.current;
		if (!slot || !labels) return;
		const measure = () => {
			const widths = Array.from(labels.children, (node) => node.getBoundingClientRect().width);
			const indexes = fitComposerSummary(widths, slot.getBoundingClientRect().width);
			setSelection((previous) => (previous.key === key && previous.indexes.join() === indexes.join() ? previous : { key, indexes }));
		};
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(slot);
		observer.observe(labels);
		return () => observer.disconnect();
	}, [key]);
	const visible = selection.key === key ? selection.indexes : [];
	return (
		<div ref={slotRef} className="relative flex min-w-0 flex-1 justify-end" data-testid="composer-stats-summary">
			{/* Intrinsic-size probes are out of flow and excluded from the accessibility tree. */}
			<div className="pointer-events-none invisible absolute size-0 overflow-hidden" aria-hidden="true">
				<div ref={measureRef} className="flex w-max gap-3 whitespace-nowrap">
					{candidates.map((part) => (
						<span key={part.metric}>{part.text}</span>
					))}
				</div>
			</div>
			{visible.length > 0 && (
				<button
					type="button"
					className="inline-flex shrink-0 items-center gap-3 whitespace-nowrap rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					onClick={props.onDetails}
					aria-haspopup="dialog"
					aria-expanded={props.detailsOpen}
					aria-label={t("composerStats.details")}
				>
					{visible.map((index) => (
						<span key={candidates[index].metric} data-metric={candidates[index].metric} title={candidates[index].hint}>
							{candidates[index].text}
						</span>
					))}
				</button>
			)}
		</div>
	);
}
