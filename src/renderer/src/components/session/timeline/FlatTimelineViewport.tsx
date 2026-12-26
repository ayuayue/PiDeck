import { type Measurement, mergeTimelineMeasurements, observeTimelineTypography } from "./timelineMeasurements";
import { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type UIEvent, type WheelEventHandler } from "react";
import { flushSync } from "react-dom";
import { FlatTimelineRows, type RegisterRow } from "./FlatTimelineRows";
import { buildTimelineRowLayout, planTimelineLayoutCommit, readTimelineLayoutAnchor, timelinePaintWindow, timelineScrollTopForRow, type TimelineLayoutRow, type TimelinePaintWindow, type TimelineRowAlignment } from "./timelineRowGeometry";
import { timelineAnchorTraceSink } from "./timelineAnchorTrace";
import { chatContentWidthStyle } from "../chatContentWidth";
import { t } from "../../../i18n";
import type { RowId, TimelineReadingAnchor } from "./timelineVisibleRows";

export interface FlatTimelineViewportHandle {
	scrollToRow(id: RowId, align?: TimelineRowAlignment): boolean;
	readVisibleRowIds(): readonly RowId[];
	followEnd(): void;
	pauseFollow(): void;
	wheelBy(deltaY: number): void;
	discardInitialReading(): void;
}

export interface FlatTimelineViewportProps {
	ref?: Ref<FlatTimelineViewportHandle>;
	rows: readonly TimelineLayoutRow[];
	renderRow: (id: RowId) => ReactNode;
	/** Body versions invalidate cached measures without changing persistent row identity. */
	measurementVersion?: (id: RowId) => string | number | undefined;
	overscanPx?: number;
	liteMode?: boolean;
	className?: string;
	onAnchorMissing?: (id: RowId) => void;
	/** Only resolve rows hidden by an explicit ancestor collapse in this commit. */
	resolveCollapsedAnchor?: (id: RowId) => RowId | undefined;
	/** Programmatic jumps and layout correction are not scroll input. */
	onWindow?: (paint: TimelinePaintWindow, movement: "layout" | "navigation" | "scroll", selection?: TimelineReadingAnchor | null) => void;
	onWheel?: WheelEventHandler<HTMLDivElement>;
	renderUnloadedTail?: ReactNode;
	suppressTailReserve?: boolean;
	initialReadingAnchors?: readonly TimelineReadingAnchor[];
	openAtEnd?: boolean;
	suspended?: boolean;
	onFollowChange?: (following: boolean) => void;
	onViewport?: (viewport: HTMLDivElement | null) => void;
	/** Also runs when only the committed row demand changes, not just geometry. */
	onCommittedPaint?: (paint: TimelinePaintWindow, height: number, direction: -1 | 1) => void;
}

const DEFAULT_OVERSCAN_PX = 320;

/** One scroll owner for an already flattened timeline projection.
 * Mount one instance per session/branch (or explicit navigation reset). */
export function FlatTimelineViewport({
	ref,
	rows,
	renderRow,
	measurementVersion,
	overscanPx: fixedOverscan,
	liteMode = false,
	className,
	onAnchorMissing,
	resolveCollapsedAnchor,
	onWindow,
	onWheel,
	renderUnloadedTail,
	suppressTailReserve,
	initialReadingAnchors,
	openAtEnd = false,
	suspended = false,
	onFollowChange,
	onViewport,
	onCommittedPaint,
}: FlatTimelineViewportProps) {
	const viewport = useRef<HTMLDivElement>(null);
	const column = useRef<HTMLDivElement>(null);
	const observer = useRef<ResizeObserver | null>(null);
	const rowElements = useRef(new Map<RowId, HTMLDivElement>());
	const mountedSinceCommit = useRef(new Set<RowId>());
	const rowIds = useRef(new WeakMap<Element, RowId>());
	const [metrics, setMetrics] = useState({ height: 0, width: 0 });
	const [lookAhead, setLookAhead] = useState(DEFAULT_OVERSCAN_PX);
	const overscanPx = fixedOverscan ?? (liteMode ? 96 : Math.min(Math.max(DEFAULT_OVERSCAN_PX, metrics.height), lookAhead));
	const [samples, setMeasurements] = useState(() => ({ values: new Map<RowId, Measurement>(), generation: 0, changed: new Set<RowId>(), reset: true }));
	const [sampledTop, setSampledTop] = useState(0);
	const initialReadingApplied = useRef(false);
	const [navigation, setNavigation] = useState<{ id: RowId; align: TimelineRowAlignment } | null>(null);
	// Rows ahead of a cold search hit may measure after the first jump.
	// Keep the explicit target until a new physical scroll takes ownership.
	const navigationAnchor = useRef<typeof navigation>(null);
	const restoredReadingAnchor = useRef<TimelineReadingAnchor | null>(null);
	const [followingEnd, setFollowingEnd] = useState(() => openAtEnd && !initialReadingAnchors?.length);
	const followEndIntent = useRef(followingEnd);
	const lastWheel = useRef(0),
		upwardTravel = useRef(0);
	useLayoutEffect(() => {
		onFollowChange?.(followingEnd);
	}, [followingEnd, onFollowChange]);
	useLayoutEffect(() => {
		onViewport?.(viewport.current);
		return () => onViewport?.(null);
	}, [onViewport]);
	const stopFollowing = useCallback(() => {
		if (!followEndIntent.current) return;
		followEndIntent.current = false;
		setFollowingEnd(false);
	}, []);
	const lastPaint = useRef<TimelinePaintWindow | null>(null);
	const latestPhysicalTop = useRef(0);
	const reflowAnchor = useRef<TimelineReadingAnchor | null | undefined>(undefined);
	const committedScale = useRef(window.devicePixelRatio);
	const userScroll = useCallback((top: number) => {
		const delta = Math.abs(top - latestPhysicalTop.current);
		const scale = window.devicePixelRatio;
		return delta >= (committedScale.current === scale ? 0.01 : 1 / scale + 0.01);
	}, []);
	const pendingScroll = useRef(false);
	const scrollDirection = useRef<-1 | 1>(1);
	const readVersion = useRef(measurementVersion);
	useLayoutEffect(() => {
		readVersion.current = measurementVersion;
	}, [measurementVersion]);

	const committedIndex = useRef<{ rows: typeof rows; width: number; generation: number; version: typeof measurementVersion; layout: TimelinePaintWindow["layout"] } | null>(null);
	const layout = useMemo(() => {
		const prior = committedIndex.current;
		const height = (id: RowId) => {
			const sample = samples.values.get(id);
			return sample?.width === metrics.width && sample.version === measurementVersion?.(id) ? sample.height : undefined;
		};
		if (!samples.reset && prior?.rows === rows && prior.width === metrics.width && prior.version === measurementVersion && prior.generation + 1 === samples.generation && prior.layout.withHeights) {
			const updates = new Map<RowId, number>();
			for (const id of samples.changed) {
				const h = height(id);
				if (h === undefined) return buildTimelineRowLayout(rows, height);
				updates.set(id, h);
			}
			return prior.layout.withHeights(updates);
		}
		return buildTimelineRowLayout(rows, height);
	}, [rows, samples, metrics.width, measurementVersion]);
	useLayoutEffect(() => {
		committedIndex.current = { rows, width: metrics.width, generation: samples.generation, version: measurementVersion, layout };
	}, [rows, metrics.width, samples, measurementVersion, layout]);
	const previous = lastPaint.current;
	// A parked tab reports scrollTop=0 and zero dimensions. Neither is a
	// user gesture. Keep its last real paint until the pane becomes visible.
	const parked = useRef(false);
	const resuming = parked.current && !suspended;
	const committedLayoutChanged = previous !== null && (resuming || previous.layout !== layout);
	// A disk response can commit between the browser's physical scroll and its scroll event.
	const physicalTop = resuming && previous ? previous.scrollTop : committedLayoutChanged || navigation ? (viewport.current?.scrollTop ?? latestPhysicalTop.current) : latestPhysicalTop.current;
	const initialAnchor = !initialReadingApplied.current && metrics.height > 0 ? initialReadingAnchors?.find((candidate) => layout.topOf(candidate.rowId) !== undefined) : undefined;
	const scrolledBeforeEvent = !resuming && committedLayoutChanged && userScroll(physicalTop);
	const navigationTarget = navigation ?? (committedLayoutChanged && !scrolledBeforeEvent ? navigationAnchor.current : null);
	// An explicit reveal remains the reading selection until the user scrolls.
	// When a disclosure hides that visible row, return to its own header.
	const navigationIndex = previous && navigationTarget && resolveCollapsedAnchor?.(navigationTarget.id) ? previous.layout.indexOf(navigationTarget.id) : undefined;
	const navigationTop = previous && navigationIndex !== undefined ? previous.layout.topAt(navigationIndex) : undefined;
	const navigationBottom = previous && navigationIndex !== undefined ? previous.layout.topAt(navigationIndex + 1) : undefined;
	const collapsedSelection = navigationTarget && navigationTop !== undefined && navigationBottom !== undefined && navigationTop < physicalTop + metrics.height && navigationBottom > physicalTop ? { rowId: navigationTarget.id, offsetPx: physicalTop - navigationTop } : undefined;
	const anchor = initialAnchor ?? (committedLayoutChanged ? (collapsedSelection ?? (scrolledBeforeEvent ? null : (restoredReadingAnchor.current ?? reflowAnchor.current)) ?? readTimelineLayoutAnchor(previous.layout, physicalTop)) : undefined);
	const jump = followingEnd && followEndIntent.current ? Math.max(0, layout.height - metrics.height) : navigationTarget ? timelineScrollTopForRow(layout, navigationTarget.id, physicalTop, metrics.height, navigationTarget.align) : undefined;
	const allowTailReserve = Boolean(renderUnloadedTail && !suppressTailReserve);
	const rebase = jump === undefined && anchor ? planTimelineLayoutCommit(layout, anchor, metrics.height, overscanPx, resolveCollapsedAnchor, allowTailReserve) : undefined;
	const keepTail = allowTailReserve && jump === undefined && sampledTop > Math.max(0, layout.height - metrics.height) ? previous?.trailingSpacePx : undefined;
	const paint = rebase && rebase.kind !== "missing-anchor" ? rebase : timelinePaintWindow(layout, jump ?? sampledTop, metrics.height, overscanPx, keepTail);
	const missingAnchorId = rebase?.kind === "missing-anchor" ? rebase.rowId : undefined;
	const shouldApplyScroll = initialAnchor !== undefined || committedLayoutChanged || jump !== undefined;

	useImperativeHandle(
		ref,
		() => ({
			readVisibleRowIds() {
				const panel = viewport.current;
				if (!panel) return [];
				const { top, bottom } = panel.getBoundingClientRect();
				return Array.from(rowElements.current, ([id, element]) => ({ id, rect: element.getBoundingClientRect() }))
					.filter(({ rect }) => rect.bottom > top && rect.top < bottom)
					.sort((a, b) => a.rect.top - b.rect.top)
					.map(({ id }) => id);
			},
			discardInitialReading() {
				initialReadingApplied.current = true;
			},
			pauseFollow: stopFollowing,
			wheelBy(deltaY) {
				const node = viewport.current;
				if (!node || !Number.isFinite(deltaY) || deltaY === 0) return;
				if (deltaY < 0) stopFollowing();
				navigationAnchor.current = null;
				restoredReadingAnchor.current = null;
				reflowAnchor.current = null;
				node.scrollBy({ top: deltaY });
			},
			followEnd() {
				initialReadingApplied.current = true;
				followEndIntent.current = true;
				navigationAnchor.current = null;
				restoredReadingAnchor.current = null;
				reflowAnchor.current = null;
				setNavigation(null);
				setFollowingEnd(true);
			},
			scrollToRow(id, align = "nearest") {
				const size = viewport.current?.clientHeight ?? 0;
				if (size <= 0 || lastPaint.current?.layout.topOf(id) === undefined) return false;
				initialReadingApplied.current = true;
				restoredReadingAnchor.current = null;
				reflowAnchor.current = null;
				stopFollowing();
				setNavigation({ id, align });
				return true;
			},
		}),
		[stopFollowing],
	);

	const registerRow = useCallback<RegisterRow>((id, node) => {
		const old = rowElements.current.get(id);
		if (old) {
			observer.current?.unobserve(old);
			rowIds.current.delete(old);
			rowElements.current.delete(id);
			mountedSinceCommit.current.delete(id);
		}
		if (node) {
			rowElements.current.set(id, node);
			mountedSinceCommit.current.add(id);
			rowIds.current.set(node, id);
			observer.current?.observe(node, { box: "border-box" });
		}
	}, []);

	useLayoutEffect(() => {
		const panel = viewport.current;
		if (!panel || suspended) return;
		const updateMetrics = () => {
			// FloatingAskLayer owns the physical ::after spacer. Compute the matching
			// unobscured height here, so only the existing viewport transaction scrolls.
			const reserve = column.current ? Number.parseFloat(getComputedStyle(column.current, "::after").height) || 0 : 0;
			const height = Math.max(0, panel.clientHeight - reserve);
			// The percentage can change without resizing the viewport. Cache by actual line width.
			const width = column.current?.getBoundingClientRect().width ?? panel.clientWidth;
			setMetrics((old) => (old.width === width && old.height === height ? old : { width, height }));
			return width;
		};
		const measure = (entries: readonly Pick<ResizeObserverEntry, "target" | "borderBoxSize">[], reset = false) => {
			if (!panel.clientWidth || !panel.clientHeight) return;
			// A resize observation is not a user scroll. Only the transaction and scroll event acknowledge physical offsets.
			const width = updateMetrics();
			const batch = new Map<RowId, Measurement>();
			for (const { target, borderBoxSize } of entries) {
				const id = rowIds.current.get(target);
				if (id === undefined || rowElements.current.get(id) !== target) continue;
				const height = borderBoxSize[0]?.blockSize ?? target.getBoundingClientRect().height;
				if (height > 0 && Number.isFinite(height)) batch.set(id, { height, width, version: readVersion.current?.(id) });
			}
			if (!reset && batch.size === 0) return;
			const pinned = new Set(rowElements.current.keys());
			const applyMeasurements = () => setMeasurements((prev) => mergeTimelineMeasurements(prev, batch, reset, pinned));
			const paintedLayout = lastPaint.current?.layout;
			const geometryMoved = Array.from(batch).some(([id, sample]) => {
				const index = paintedLayout?.indexOf(id);
				return paintedLayout && index !== undefined && Math.abs(paintedLayout.topAt(index + 1) - paintedLayout.topAt(index) - sample.height) >= 0.5;
			});
			// ResizeObserver is before paint. Letting a visible height correction
			// wait for a concurrent render can paint a one-frame hole at the seam.
			if (reset || geometryMoved) flushSync(applyMeasurements);
			else applyMeasurements();
		};
		const ro = new ResizeObserver((entries) => measure(entries));
		updateMetrics();
		observer.current = ro;
		ro.observe(panel);
		if (column.current) ro.observe(column.current);
		// A font or wrapping change also invalidates rows outside the mounted window.
		const refresh = () =>
			measure(
				Array.from(rowElements.current.values(), (target) => ({ target, borderBoxSize: [] })),
				true,
			);
		const stopObserving = observeTimelineTypography(refresh);
		for (const row of rowElements.current.values()) ro.observe(row, { box: "border-box" });
		return () => {
			ro.disconnect();
			stopObserving();
			observer.current = null;
		};
	}, [suspended]);

	useLayoutEffect(() => {
		parked.current = suspended;
		const element = viewport.current;
		if (suspended || !element || !element.clientHeight) return;
		// A prepended estimate may be shorter than its absolute-positioned
		// content. Resolve new rows before the next animation frame: waiting
		// for ResizeObserver exposes overlaps to selection and hit testing.
		const mounted = mountedSinceCommit.current;
		if (committedLayoutChanged && mounted.size && metrics.width > 0) {
			const batch = new Map<RowId, Measurement>();
			for (const id of mounted) {
				const height = rowElements.current.get(id)?.getBoundingClientRect().height;
				if (height && Number.isFinite(height)) batch.set(id, { height, width: metrics.width, version: readVersion.current?.(id) });
			}
			const pinned = new Set(rowElements.current.keys());
			setMeasurements((prev) => mergeTimelineMeasurements(prev, batch, false, pinned));
		}
		mounted.clear();
		if (scrolledBeforeEvent) {
			navigationAnchor.current = null;
			restoredReadingAnchor.current = null;
			reflowAnchor.current = null;
		}
		if (initialAnchor) {
			initialReadingApplied.current = true;
			restoredReadingAnchor.current = initialAnchor;
		}
		if (missingAnchorId !== undefined) restoredReadingAnchor.current = null;
		// The planned range is already mounted in this commit. Setting scrollTop
		// here moves the viewport onto that range before the browser can paint.
		if (shouldApplyScroll && Math.abs(element.scrollTop - paint.scrollTop) >= 0.01) element.scrollTop = paint.scrollTop;
		// 仅记录已提交的位置。纯内容重绘不能替尚未派发的原生滚动事件签收新位置，
		// 否则随后折叠时会误用旧搜索锚点，再次把标题滚到中央。
		if (shouldApplyScroll) latestPhysicalTop.current = element.scrollTop;
		const trace = rebase && anchor ? timelineAnchorTraceSink() : undefined;
		if (trace && rebase && anchor) {
			const rowId = rebase.kind === "collapsed-anchor" ? rebase.rowId : anchor.rowId;
			const expectedOffsetPx = rebase.kind === "collapsed-anchor" ? 0 : -anchor.offsetPx;
			const row = rowElements.current.get(rowId);
			const actualOffsetPx = row ? row.getBoundingClientRect().top - element.getBoundingClientRect().top : null;
			trace({ kind: rebase.kind, rowId, expectedOffsetPx, actualOffsetPx, residualPx: actualOffsetPx === null ? null : actualOffsetPx - expectedOffsetPx, scrollTop: element.scrollTop });
		}
		// Keep the unrounded logical reading point across successive resize and
		// font passes. Chromium quantizes each scrollTop to device pixels.
		if (shouldApplyScroll) {
			reflowAnchor.current = rebase?.kind === "anchored" && Math.abs(rebase.residual) < 0.01 ? anchor : undefined;
			committedScale.current = window.devicePixelRatio;
		}
		const old = lastPaint.current;
		// Echoes of a quantized scrollTop write are not new scroll input. In
		// particular they must not page back across the seam just committed.
		const moved = pendingScroll.current;
		pendingScroll.current = false;
		lastPaint.current = paint;
		if (shouldApplyScroll) setSampledTop(element.scrollTop);
		if (navigation) {
			navigationAnchor.current = jump !== undefined && navigation.align !== "nearest" ? navigation : null;
			setNavigation(null);
		} else if (navigationTarget && jump === undefined) {
			navigationAnchor.current = null;
		}
		if (missingAnchorId !== undefined) onAnchorMissing?.(missingAnchorId);
		if (navigation || initialAnchor || old?.layout !== paint.layout || old.scrollTop !== paint.scrollTop || old.range.start !== paint.range.start || old.range.end !== paint.range.end) {
			const selected = navigationAnchor.current?.id ?? restoredReadingAnchor.current?.rowId;
			let selection: TimelineReadingAnchor | null | undefined;
			if (selected !== undefined) {
				const row = rowElements.current.get(selected)?.getBoundingClientRect();
				const viewportRect = element.getBoundingClientRect();
				const visible = row && row.bottom > Math.max(viewportRect.top, 0) && row.top < Math.min(viewportRect.bottom, window.innerHeight);
				selection = visible ? { rowId: selected, offsetPx: viewportRect.top - row.top } : null;
			}
			onWindow?.(paint, jump !== undefined || initialAnchor !== undefined ? "navigation" : moved && !committedLayoutChanged && old ? "scroll" : "layout", selection);
		}
		onCommittedPaint?.(paint, metrics.height, scrollDirection.current);
	}, [suspended, scrolledBeforeEvent, anchor, initialAnchor, metrics.height, committedLayoutChanged, shouldApplyScroll, paint, navigation, navigationTarget, jump, missingAnchorId, onAnchorMissing, onWindow, onCommittedPaint, rebase]);

	const handleScroll = useCallback(
		(event: UIEvent<HTMLDivElement>) => {
			if (suspended || !event.currentTarget.clientHeight) return;
			const top = event.currentTarget.scrollTop;
			const delta = Math.abs(top - latestPhysicalTop.current);
			if (delta > 0 && !userScroll(top)) return;
			if (delta >= 0.01) scrollDirection.current = top < latestPhysicalTop.current ? -1 : 1;
			if (delta >= 1 && fixedOverscan === undefined && !liteMode) setLookAhead(DEFAULT_OVERSCAN_PX + Math.min(960, Math.floor(delta / 64) * 128));
			if (Math.abs(top - latestPhysicalTop.current) >= 0.01) {
				pendingScroll.current = true;
				initialReadingApplied.current = true;
				navigationAnchor.current = null;
				restoredReadingAnchor.current = null;
				reflowAnchor.current = null;
				const remaining = event.currentTarget.scrollHeight - event.currentTarget.clientHeight - top;
				// A height clamp or a single-device-pixel nudge while a frame is
				// catching up is not a decision to leave the live edge. Wheel travel
				// has its own accumulated intent, independent of this physical gap.
				if (top < latestPhysicalTop.current && remaining > 40) stopFollowing();
				if (top > latestPhysicalTop.current && !renderUnloadedTail && remaining < 1) {
					followEndIntent.current = true;
					setFollowingEnd(true);
				}
			}
			latestPhysicalTop.current = top;
			// Native scroll events precede the frame callback. Commit the window
			// in the event rather than allowing React to paint the previous range.
			flushSync(() => setSampledTop(top));
		},
		[suspended, stopFollowing, fixedOverscan, liteMode, userScroll, renderUnloadedTail],
	);

	const handleWheel: WheelEventHandler<HTMLDivElement> = (event) => {
		if (event.deltaY !== 0 && !event.ctrlKey && !event.shiftKey && Math.abs(event.deltaY) >= Math.abs(event.deltaX)) {
			navigationAnchor.current = null;
			restoredReadingAnchor.current = null;
			reflowAnchor.current = null;
			initialReadingApplied.current = true;
			const now = event.timeStamp;
			if (event.deltaY > 0 || now - lastWheel.current > 180) upwardTravel.current = 0;
			lastWheel.current = now;
			if (event.deltaY < 0) {
				upwardTravel.current -= event.deltaY;
				if (upwardTravel.current > 1) stopFollowing();
			} else if (!renderUnloadedTail && event.currentTarget.scrollHeight - event.currentTarget.clientHeight - event.currentTarget.scrollTop < 1) {
				followEndIntent.current = true;
				setFollowingEnd(true);
			}
		}
		onWheel?.(event);
	};
	return (
		// scroll-ok: bounded — FlatTimelineRows mounts only the indexed paint window, not the source history.
		<div
			ref={viewport}
			role="region"
			aria-label={t("sessionContext.conversation")}
			onScroll={handleScroll}
			onWheel={handleWheel}
			style={{ paddingBlock: 0 }}
			data-flat-timeline-viewport=""
			data-timeline-following={followingEnd || undefined}
			className={`message-timeline overflow-y-auto [scrollbar-gutter:stable] [overflow-anchor:none] [scroll-behavior:auto] ${className ?? ""}`}
		>
			<div ref={column} role="log" aria-live="polite" aria-relevant="additions text" className="message-list min-w-0" style={chatContentWidthStyle}>
				<FlatTimelineRows window={paint} renderRow={renderRow} registerRow={registerRow} unloadedTail={renderUnloadedTail} />
			</div>
		</div>
	);
}
