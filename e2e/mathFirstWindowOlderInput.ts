import type { Locator, Page } from "@playwright/test";
import type { HistoryPageTracePoint } from "../src/renderer/src/hooks/session/timeline/historyPageTrace";
import { measureTimelinePaintSeams } from "./timelineScaleMetrics";

type Phase = HistoryPageTracePoint["phase"];
type Trace = { id: number; phase: Phase; before: number | null; added: number | null };
type Bounds = { top: number; bottom: number };
type Paint = {
	view: Bounds;
	rows: Bounds[];
	scrollTop: number;
	scrollHeight: number;
	anchorOffset: number | null;
	anchorVisible: boolean;
};
type ProbeState = { before: Paint; sample: () => Paint; traces: Trace[]; notify?: () => void };
type ProbeWindow = typeof globalThis & { __pideckHistoryPageTrace?: (point: HistoryPageTracePoint) => void; __mathFirstOlderInput?: ProbeState };

/** Send exactly one clamped upward input to an already painted, disposable viewport. */
export async function probeMathFirstOlderInput(page: Page, pane: Locator, flat: boolean) {
	const box = await pane.boundingBox();
	if (!box || box.width < 32 || box.height < 32) throw new Error("missing first window input bounds");
	await pane.hover({ position: { x: 12, y: box.height - 5 } });
	await pane.evaluate((panel, isFlat) => {
		const host = globalThis as ProbeWindow;
		if (host.__pideckHistoryPageTrace || host.__mathFirstOlderInput) throw new Error("existing history trace");
		const selector = isFlat ? "[data-timeline-row-id]" : "[data-solid-run-id], [data-virtual-run-id]";
		const authorSelector = ".user-turn[data-message-id]";
		const visible = (r: Bounds, v: Bounds) => r.bottom > v.top && r.top < v.bottom && r.bottom > r.top;
		const atStart = panel.getBoundingClientRect();
		const anchor = Array.from(panel.querySelectorAll<HTMLElement>(authorSelector))
			.filter((node) => visible(node.getBoundingClientRect(), atStart))
			.at(-1)?.dataset.messageId;
		function sample(): Paint {
			const view = panel.getBoundingClientRect();
			const rows = Array.from(panel.querySelectorAll<HTMLElement>(selector), (row) => {
				const { top, bottom } = row.getBoundingClientRect();
				return { top, bottom };
			}).filter((row) => visible(row, view));
			const mark = anchor
				? Array.from(panel.querySelectorAll<HTMLElement>(authorSelector))
						.find((node) => node.dataset.messageId === anchor)
						?.getBoundingClientRect()
				: undefined;
			return {
				view: { top: view.top, bottom: view.bottom },
				rows,
				scrollTop: panel.scrollTop,
				scrollHeight: panel.scrollHeight,
				anchorOffset: mark ? mark.top - view.top : null,
				anchorVisible: mark ? visible(mark, view) : false,
			};
		}
		const before = sample();
		if (before.scrollTop > 1 || !before.anchorVisible || before.rows.length === 0) throw new Error("first window is not at the clamped edge");
		const state: ProbeState = { before, sample, traces: [] };
		host.__mathFirstOlderInput = state;
		host.__pideckHistoryPageTrace = (point) => {
			if (point.direction !== "older" || state.traces.length >= 20) return;
			state.traces.push({ id: point.traceId, phase: point.phase, before: point.beforeOffset ?? null, added: point.commit?.addedEntryKeys.length ?? null });
			if (point.phase === "applied") state.notify?.();
		};
	}, flat);
	try {
		await page.mouse.wheel(0, -1);
		const { before, after, traces } = await pane.evaluate(async () => {
			const state = (globalThis as ProbeWindow).__mathFirstOlderInput;
			if (!state) throw new Error("older input probe not armed");
			if (!state.traces.some((point) => point.phase === "applied")) {
				await new Promise<void>((resolve) => {
					const timer = globalThis.window.setTimeout(resolve, 4_000);
					state.notify = () => {
						globalThis.window.clearTimeout(timer);
						resolve();
					};
				});
			}
			await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
			return { before: state.before, after: state.sample(), traces: state.traces };
		});
		const summarize = (paint: Paint) => ({
			...measureTimelinePaintSeams(paint.view, paint.rows),
			tail: Math.max(0, paint.view.bottom - Math.max(paint.view.top, ...paint.rows.map((row) => row.bottom))),
			visible: paint.rows.length,
			scrollTop: paint.scrollTop,
			scrollHeight: paint.scrollHeight,
			anchorVisible: paint.anchorVisible,
		});
		return {
			before: summarize(before),
			after: summarize(after),
			anchorShiftPx: before.anchorOffset === null || after.anchorOffset === null ? null : after.anchorOffset - before.anchorOffset,
			traces,
		};
	} finally {
		await pane
			.evaluate(() => {
				const host = globalThis as ProbeWindow;
				delete host.__mathFirstOlderInput;
				delete host.__pideckHistoryPageTrace;
			})
			.catch(() => {});
	}
}
