import type { AgentBackend } from "../../../../../shared/types";
import { ProcessCollapseButton } from "../turn/ProcessCollapseButton";
import { ProcessGroupHead } from "../turn/ProcessGroupHead";
import { ProcessSummaryToggle } from "../turn/ProcessSummaryToggle";
import { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type WheelEvent } from "react";
import { atom, useAtom, useAtomValue, useStore } from "jotai";
import { turnFlowSettingsAtom } from "../../../atoms/app-ui-atoms";
import { liveTextActiveBySessionAtom, newTurnCollapseTickBySessionIdAtomFamily } from "../../../atoms/session-atoms";
import { rememberTimelineReadingAtom, timelineReadingByBranchAtom } from "../../../atoms/session-timeline-atoms";
import { atomFamily } from "jotai/utils";
import { t } from "../../../i18n";
import { Button } from "../../ui-shadcn/button";
import { Loader2 } from "lucide-react";
import type { RenderMessage } from "../../app/AppUtils";
import { InterimAnswer } from "../turn/InterimAnswer";
import { useStreamSelectionPreserve } from "../../../hooks/useStreamSelectionPreserve";
import { LINKED_SESSION_TOOL_NAMES, LinkedSessionToolCard } from "../LinkedSessionToolCard";
import { getToolName } from "../TimelineFormat";
import { useSessionPaneRenderMode } from "../sessionPaneActive";
import { StoredHistoryBody, StoredTurnOutcome } from "./StoredHistoryBody";
import { TurnAuthorHeader } from "../turn/TurnAuthorHeader";
import { createHistoryProjector, timelineMessageRowId, visibleHistoryPins } from "./timelineStoredHistoryProjection";
import { StoredToolTimeline } from "./StoredToolTimeline";
import type { FlatTimelineViewportHandle } from "./FlatTimelineViewport";
import { historyPagePins, readStoredHistoryClampedWheel, readStoredHistoryPageIntent, advanceStoredHistoryPageTicket, resolveInitialStoredHistoryPageIntent, type StoredHistoryPageDirection } from "./storedHistoryPageIntent";
import { findTimelineRevealRow, REVEAL_TIMELINE_ENTRY_TIMEOUT_MS, type TimelineRevealTarget } from "../../../hooks/timeline/timelineRevealChannel";
import { readTimelineLayoutAnchor, storedReadingCandidates, type TimelinePaintWindow } from "./timelineRowGeometry";
import { projectOutlineRailPositions, resolveActiveOutlineItemId, type OutlineRailItem } from "./outlineRailActive";
import { historyPageLead } from "../../../hooks/timeline/autoExpandThreshold";
import { findTimelineRoot, timelineRevealAncestors, type TimelineNodeLocator } from "./timelineTreeNavigation";
import type { RowId, TimelineReadingAnchor } from "./timelineVisibleRows";
import { ToolCard } from "../ToolCallComponents";
import { ProcessGroupBodyScrollContext } from "../turn/processGroupScrollContext";
import { ThinkingStep } from "../turn/ThinkingStep";
import { ThinkingBlock } from "../TimelineEventCards";
import { ExtensionEntryStep } from "../turn/ExtensionEntryStep";
import { RetryStep } from "../turn/RetryStep";
import { ErrorStep } from "../turn/ErrorStep";
import { SessionReplyLoading } from "../SessionTimelineOpeningState";

const closedScope = atomFamily((_branchKey: string) => atom<ReadonlySet<RowId>>(new Set<RowId>()));
const readScope = atomFamily((_branchKey: string) => atom<ReadonlySet<RowId>>(new Set<RowId>()));
const liveOpenScope = atomFamily((_branchKey: string) => atom<ReadonlySet<RowId>>(new Set<RowId>()));

function traceScopedTimeline(detail: object) {
	const sink = (globalThis as typeof globalThis & { __pideckTimelineScopeTrace?: (detail: object) => void }).__pideckTimelineScopeTrace;
	sink?.(detail);
}

export interface SessionTimelineViewportHandle {
	reveal(target: TimelineRevealTarget): boolean;
	hasSavedReadingPosition(): boolean;
	wheelBy(deltaY: number): void;
	followLatest(): void;
	positionSubmission(messageId: string): void;
	rebindSubmission(previousId: string, nextId: string): void;
	resetSubmission(messageId: string): void;
}

interface SessionTimelineViewportProps {
	ref?: Ref<SessionTimelineViewportHandle>;
	endAdornment?: ReactNode;
	emptyContent?: ReactNode;
	unconstrainedContent?: boolean;
	className?: string;
	sessionId: string;
	backend?: AgentBackend;
	acpToolId?: string;
	branchKey: string;
	liveRunId?: string;
	openAtEnd?: boolean;
	onViewport?: (node: HTMLDivElement | null) => void;
	outlineItems?: readonly OutlineRailItem[];
	onOutlineActiveId?: (id: string | undefined) => void;
	onRevealTimeout?: () => void;
	onFollowing?: (following: boolean) => void;
	items: readonly RenderMessage[];
	showThinking: boolean;
	renderMessage: (item: Extract<RenderMessage, { kind: "message" }>) => ReactNode;
	renderOutcome: (run: Extract<RenderMessage, { kind: "agent-run" }>) => ReactNode;
	onOpenExternal: (url: string) => void;
	onOpenFile?: (path: string) => void;
	page: {
		older: ((readVisibleMessageIds: () => readonly string[], onApplied?: () => void) => void) | undefined;
		newer: ((readVisibleMessageIds: () => readonly string[], onApplied?: () => void) => void) | undefined;
		pending: boolean;
		isPagePending: () => boolean;
		navigationPending: boolean;
		noteDirection: (direction?: StoredHistoryPageDirection) => void;
		warm: (direction: StoredHistoryPageDirection) => void;
		restoreEntry: (entryId: string, signal: AbortSignal) => Promise<"applied" | "unavailable" | "superseded">;
		latest?: () => void;
		failure?: { direction: StoredHistoryPageDirection | "latest"; reason: string };
	};
}

export function SessionTimelineViewport({
	ref,
	endAdornment,
	emptyContent,
	unconstrainedContent,
	className,
	sessionId,
	backend,
	acpToolId,
	branchKey,
	liveRunId,
	openAtEnd,
	onViewport,
	outlineItems,
	onOutlineActiveId,
	onRevealTimeout,
	onFollowing,
	items,
	showThinking,
	renderMessage,
	renderOutcome,
	onOpenExternal,
	onOpenFile,
	page,
}: SessionTimelineViewportProps) {
	const [manual, setManual] = useAtom(readScope(branchKey));
	const collapseTick = useAtomValue(newTurnCollapseTickBySessionIdAtomFamily(sessionId));
	const handledCollapseTick = useRef(collapseTick);
	const [submissionAnimating, setSubmissionAnimating] = useState(false);
	useLayoutEffect(() => {
		if (collapseTick === handledCollapseTick.current || submissionAnimating) return;
		handledCollapseTick.current = collapseTick;
		setManual((previous) => (previous.size ? new Set<RowId>() : previous));
	}, [collapseTick, setManual, submissionAnimating]);
	const flow = useAtomValue(turnFlowSettingsAtom);
	const hidden = useSessionPaneRenderMode() === "hidden";
	const [closed, setClosed] = useAtom(closedScope(branchKey));
	const viewport = useRef<FlatTimelineViewportHandle>(null);
	const selectionRoot = useRef<HTMLDivElement>(null);
	useStreamSelectionPreserve(selectionRoot, branchKey);
	const pendingSubmission = useRef<string | null>(null);
	const readingStore = useStore();
	const initialReading = useRef(readingStore.get(timelineReadingByBranchAtom).get(branchKey)?.snapshot).current;
	const following = useRef(Boolean(openAtEnd && !initialReading));
	const initialShortFillAttempted = useRef(false);
	const onFollowChange = useCallback(
		(next: boolean) => {
			following.current = next;
			if (next) readingStore.set(rememberTimelineReadingAtom, { sessionId, branchKey, snapshot: null });
			onFollowing?.(next);
		},
		[branchKey, onFollowing, readingStore, sessionId],
	);
	const restoreStarted = useRef(false);
	const restoreRequest = useRef<AbortController>(null);
	const [isRestoring, setIsRestoring] = useState(false);
	const [restorationUnavailable, setRestorationUnavailable] = useState(false);
	const cancelRestoration = useCallback(() => {
		initialShortFillAttempted.current = true;
		initialShortFill.current = undefined;
		restoreStarted.current = true;
		viewport.current?.discardInitialReading();
		if (!restoreRequest.current) return;
		traceScopedTimeline({ sessionId, phase: "cancel" });
		restoreRequest.current.abort();
		restoreRequest.current = null;
		setIsRestoring(false);
	}, []);
	const sourcePins = useRef<Pick<ReadonlyMap<RowId, string>, "get">>(new Map());
	const readVisibleMessageIds = () => visibleHistoryPins(viewport.current?.readVisibleRowIds() ?? [], sourcePins.current);
	const previousPaint = useRef<TimelinePaintWindow>(undefined);
	const pageTicket = useRef(0);
	// Bind unused wheel travel to the actual page commit. Cache hits finish
	// before the delayed loading indicator, which is not a completion signal.
	const carry = useRef<{ direction: StoredHistoryPageDirection; delta: number; skipped: number } | null>(null);
	const initialShortFill = useRef<{ pages: number } | undefined>(undefined);
	const resumePage = useRef<(direction: StoredHistoryPageDirection) => void>(undefined);
	const { noteDirection } = page;
	useLayoutEffect(
		() => () => {
			pageTicket.current++;
			carry.current = null;
			if (restoreRequest.current) {
				restoreRequest.current.abort();
				restoreRequest.current = null;
				restoreStarted.current = false;
			}
			noteDirection();
		},
		[branchKey, noteDirection],
	);
	const schedulePage = (direction: StoredHistoryPageDirection | undefined) => {
		const fill = initialShortFill.current;
		const ticket = advanceStoredHistoryPageTicket(pageTicket.current, direction);
		if (ticket === pageTicket.current) return;
		pageTicket.current = ticket;
		const trigger = direction && !page.isPagePending() && !page.navigationPending && !restoreRequest.current && !page.failure ? page[direction] : undefined;
		if (trigger)
			queueMicrotask(() => {
				if (pageTicket.current !== ticket) return;
				const intent = carry.current;
				const before = intent && viewport.current?.readVisibleRowIds();
				const pins = () => historyPagePins(readVisibleMessageIds(), previousPaint.current, intent && intent === carry.current && intent.direction === direction ? intent.delta : 0);
				trigger(pins, () => {
					if (fill && fill === initialShortFill.current) {
						requestAnimationFrame(() => {
							if (fill !== initialShortFill.current) return;
							const current = previousPaint.current;
							const stillUnderfilled = current && current.layout.count > 0 && current.layout.height + (current.trailingSpacePx ?? 0) < current.viewportHeight - 1;
							if (stillUnderfilled && page.older && fill.pages < 3) {
								fill.pages++;
								resumePage.current?.("older");
							} else {
								initialShortFill.current = undefined;
							}
						});
					}
					if (!intent || intent !== carry.current || intent.direction !== direction) return;
					// If a disk page only replaces the hidden middle of a folded
					// run, there is no native scroll event to request its continuation.
					// Bound the extra I/O and supersede it on input, navigation or unmount.
					const paint = previousPaint.current;
					if (before?.length && paint && paint.layout.height <= paint.viewportHeight + 1 && intent.skipped < 3) {
						const after = viewport.current?.readVisibleRowIds();
						if (after?.length === before.length && before.every((id, i) => id === after[i])) {
							intent.skipped++;
							requestAnimationFrame(() => {
								if (carry.current === intent) resumePage.current?.(intent.direction);
							});
							return;
						}
					}
					carry.current = null;
					viewport.current?.wheelBy(intent.delta);
				});
			});
	};
	useLayoutEffect(() => {
		resumePage.current = hidden ? undefined : schedulePage;
	});
	const onWindow = (locator: TimelineNodeLocator, paint: TimelinePaintWindow, movement: "layout" | "navigation" | "scroll", selection?: TimelineReadingAnchor | null) => {
		const previous = previousPaint.current;
		// Following the end after a page commit is programmatic, not a new reading intent.
		if (movement === "scroll" || selection !== undefined || !following.current) {
			initialShortFillAttempted.current = true;
			initialShortFill.current = undefined;
		}
		const requestedDirection = movement === "scroll" ? readStoredHistoryPageIntent(previous, paint) : undefined;
		if (movement === "scroll") {
			pendingSubmission.current = null;
			cancelRestoration();
		} else {
			tryPositionSubmission();
		}
		if (movement === "scroll" && previous?.layout === paint.layout && previous.scrollTop !== paint.scrollTop) {
			const direction = paint.scrollTop < previous.scrollTop ? "older" : "newer";
			page.noteDirection(direction);
			// Speculation shares the committed viewport's direction and cursor; it never commits a page.
			const distance = direction === "older" ? paint.scrollTop : paint.layout.height - paint.viewportHeight - paint.scrollTop;
			if (page[direction] && !page.failure && !page.navigationPending && distance <= historyPageLead(paint.viewportHeight, paint.layout.height, direction)) page.warm(direction);
		}
		previousPaint.current = paint;
		publishOutline(paint);
		const initialIntent = resolveInitialStoredHistoryPageIntent(requestedDirection, {
			movement,
			initialFollow: following.current && !initialShortFillAttempted.current,
			paint,
			openAtEnd,
			hasSelection: selection !== undefined,
			hasInitialReading: initialReading !== undefined,
			hasOlder: page.older !== undefined && !initialShortFillAttempted.current,
			pending: page.isPagePending() || page.navigationPending,
			restoring: Boolean(restoreRequest.current),
		});
		const direction = initialIntent.direction;
		if (initialIntent.fillInitialWindow) {
			initialShortFillAttempted.current = true;
			initialShortFill.current = { pages: 0 };
		}
		if (selection === null) {
			traceScopedTimeline({ sessionId, phase: "offscreen-selection" });
			schedulePage(direction);
			return;
		}
		const anchor = selection ?? readTimelineLayoutAnchor(paint.layout, paint.scrollTop);
		if (anchor) {
			const candidates = [anchor];
			const root = findTimelineRoot(anchor.rowId, locator);
			if (root !== undefined && root !== anchor.rowId) candidates.push({ rowId: root, offsetPx: 0 });
			const entryAnchor = candidates.find(({ rowId }) => entryByRow.has(rowId));
			const entryId = entryAnchor && entryByRow.get(entryAnchor.rowId);
			const waitingForSavedPage = !restoreStarted.current && initialReading?.entryId && !byEntry.has(initialReading.entryId);
			traceScopedTimeline({ sessionId, phase: "window", movement, anchor, entryId, restoring: Boolean(restoreRequest.current), initialReading });
			if (!following.current && !restoreRequest.current && !waitingForSavedPage) readingStore.set(rememberTimelineReadingAtom, { sessionId, branchKey, snapshot: { anchors: candidates, entryId, entryOffsetPx: entryAnchor?.offsetPx } });
		}
		schedulePage(direction);
	};
	const onWheel = (event: WheelEvent<HTMLDivElement>) => {
		if (event.defaultPrevented || event.ctrlKey || event.shiftKey || event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
		cancelRestoration();
		initialShortFill.current = undefined;
		const viewport = event.currentTarget;
		const direction = readStoredHistoryClampedWheel(viewport.scrollTop, viewport.scrollHeight - viewport.clientHeight, event.deltaY);
		// Unmigrated rows may still contain their own scrollable panel.
		for (let node = event.target instanceof Element ? event.target : null; node && node !== viewport; node = node.parentElement) {
			if (node.scrollHeight <= node.clientHeight) continue;
			const style = getComputedStyle(node);
			if (!/^(auto|scroll)$/.test(style.overflowY)) continue;
			if (style.overscrollBehaviorY === "contain" || style.overscrollBehaviorY === "none") return;
			if (!readStoredHistoryClampedWheel(node.scrollTop, node.scrollHeight - node.clientHeight, event.deltaY)) return;
		}
		// Native scroll may land after the in-flight IPC response. Record user
		// direction now, even when this wheel can scroll without loading a page.
		// Chromium may already have applied this wheel to the DOM. Charge
		// travel against the last committed window, not the clamped destination.
		const before = previousPaint.current?.scrollTop ?? viewport.scrollTop;
		const available = event.deltaY < 0 ? before : viewport.scrollHeight - viewport.clientHeight - before;
		const excess = Math.abs(event.deltaY) - Math.max(0, available);
		const next = event.deltaY < 0 ? "older" : "newer";
		page.noteDirection(next);
		// The loading label may still describe the cancelled page until React commits.
		// Only the current request can reserve the wheel travel.
		if (!page.isPagePending()) {
			carry.current = event.deltaMode === 0 && excess > 1 && page[next] && !page.navigationPending && !page.failure ? { delta: Math.sign(event.deltaY) * excess, direction: next, skipped: 0 } : null;
		}
		if (direction) schedulePage(direction);
		else pageTicket.current++;
	};
	const project = useMemo(createHistoryProjector, []);
	const liveTextActive = useAtomValue(liveTextActiveBySessionAtom(sessionId));
	const { tree, material, replies, companions, projectedTools, byEntry, byMessage, sourceByRow, entryByRow, liveExecution, liveGroup } = useMemo(() => project(items, showThinking, liveRunId, liveTextActive), [project, items, showThinking, liveRunId, liveTextActive]);
	const outlinePositions = useMemo(() => {
		const byLayout = new WeakMap<TimelinePaintWindow["layout"], ReturnType<typeof projectOutlineRailPositions>>();
		return (layout: TimelinePaintWindow["layout"]) => {
			let positions = byLayout.get(layout);
			if (!positions) {
				positions = projectOutlineRailPositions(layout, outlineItems ?? [], byEntry, byMessage);
				byLayout.set(layout, positions);
			}
			return positions;
		};
	}, [byEntry, byMessage, outlineItems]);
	const publishOutline = useCallback(
		(paint: TimelinePaintWindow) => {
			if (!onOutlineActiveId || page.navigationPending || restoreRequest.current || paint.viewportHeight <= 0) return;
			onOutlineActiveId(
				resolveActiveOutlineItemId(outlinePositions(paint.layout), paint.scrollTop + 28, {
					scrollTop: paint.scrollTop,
					clientHeight: paint.viewportHeight,
					scrollHeight: paint.layout.height + (paint.trailingSpacePx ?? 0),
				}),
			);
		},
		[onOutlineActiveId, outlinePositions, page.navigationPending],
	);
	useLayoutEffect(() => {
		if (previousPaint.current) publishOutline(previousPaint.current);
	}, [publishOutline]);
	const tryPositionSubmission = useCallback(() => {
		const messageId = pendingSubmission.current;
		if (!messageId || page.latest) return;
		const rowId = byMessage.get(messageId);
		if (rowId && viewport.current?.positionSubmission(rowId)) pendingSubmission.current = null;
	}, [byMessage, page.latest]);
	useLayoutEffect(tryPositionSubmission, [tryPositionSubmission]);
	const [liveOpen, setLiveOpen] = useAtom(liveOpenScope(branchKey));
	useLayoutEffect(() => {
		if (liveExecution) return;
		setLiveOpen((before) => (before.size ? new Set<RowId>() : before));
		setClosed((before) => (before.size ? new Set<RowId>() : before));
	}, [liveExecution, setLiveOpen, setClosed]);
	const expanded = useMemo(() => {
		if (!liveExecution) return manual;
		const next = new Set([...manual, ...liveOpen]);
		if (flow.expandInterimDuringStream && !closed.has(liveExecution)) next.add(liveExecution);
		if (liveGroup && next.has(liveExecution) && flow.expandLatestProcessGroup && !closed.has(liveGroup)) next.add(liveGroup);
		return next;
	}, [liveOpen, manual, closed, flow, liveExecution, liveGroup]);
	const toggle = (id: RowId, composed: Pick<typeof tree, "parentOf">) => {
		const opening = !expanded.has(id);
		if (opening) viewport.current?.pauseFollow();
		// Expansions inside the running reply expire when its final answer arrives.
		// Keep historical branches in the durable reading scope, even across a switch.
		let owner: RowId | null | undefined = id;
		while (owner != null && owner !== liveExecution) owner = composed.parentOf(owner);
		const setOpen = liveExecution && owner === liveExecution ? setLiveOpen : setManual;
		setOpen((before) => {
			const next = new Set(before);
			if (opening) next.add(id);
			else {
				next.delete(id);
				// Only visit open paths, including offscreen tool bodies. Sibling
				// replies and the MVCC snapshot remain untouched.
				for (const child of before) {
					for (let parent = composed.parentOf(child); parent != null; parent = composed.parentOf(parent))
						if (parent === id) {
							next.delete(child);
							break;
						}
				}
			}
			return next;
		});
		if (id === liveExecution || id === liveGroup)
			setClosed((before) => {
				const next = new Set(before);
				if (opening) next.delete(id);
				else next.add(id);
				return next;
			});
	};
	const sourceAlias = initialReading?.entryId ? byEntry.get(initialReading.entryId) : undefined;
	const initialAnchors = useMemo(() => storedReadingCandidates(initialReading, sourceAlias, restorationUnavailable), [initialReading, sourceAlias, restorationUnavailable]);
	useLayoutEffect(() => {
		sourcePins.current = sourceByRow;
	}, [sourceByRow]);

	useLayoutEffect(() => {
		const entryId = initialReading?.entryId;
		if (!entryId || items.length === 0 || byEntry.has(entryId) || restoreStarted.current) return;
		restoreStarted.current = true;
		traceScopedTimeline({ sessionId, phase: "request", entryId });
		const request = new AbortController();
		restoreRequest.current = request;
		setIsRestoring(true);
		void page.restoreEntry(entryId, request.signal).then((result) => {
			traceScopedTimeline({ sessionId, phase: "returned", entryId, result });
			if (restoreRequest.current !== request || request.signal.aborted) return;
			restoreRequest.current = null;
			setIsRestoring(false);
			if (result === "unavailable") setRestorationUnavailable(true);
			else if (result === "superseded") viewport.current?.discardInitialReading();
		});
	}, [byEntry, initialReading, items.length, page.restoreEntry]);

	useImperativeHandle(
		ref,
		() => ({
			hasSavedReadingPosition: () => readingStore.get(timelineReadingByBranchAtom).has(branchKey),
			wheelBy(deltaY) {
				if (deltaY !== 0) pendingSubmission.current = null;
				viewport.current?.wheelBy(deltaY);
			},
			followLatest() {
				pendingSubmission.current = null;
				carry.current = null;
				cancelRestoration();
				viewport.current?.followEnd();
				page.latest?.();
			},
			positionSubmission(messageId) {
				carry.current = null;
				cancelRestoration();
				pendingSubmission.current = messageId;
				if (page.latest) page.latest();
				else tryPositionSubmission();
			},
			rebindSubmission(previousId, nextId) {
				if (pendingSubmission.current === previousId) pendingSubmission.current = nextId;
				viewport.current?.rebindSubmission(timelineMessageRowId(previousId), timelineMessageRowId(nextId));
				tryPositionSubmission();
			},
			resetSubmission(messageId) {
				if (pendingSubmission.current === messageId) pendingSubmission.current = null;
				viewport.current?.resetSubmission(timelineMessageRowId(messageId));
			},
			reveal(address) {
				pendingSubmission.current = null;
				carry.current = null;
				cancelRestoration();
				// 磁盘工具已映射到执行标题；实时工具也应定位到可见的折叠祖先。
				// 目标在树内但不在投影内，不代表缺页，更不应切换到旧列表。
				const row = findTimelineRevealRow(address, byEntry, byMessage);
				if (row === undefined) return false;
				const parents = timelineRevealAncestors(row, tree);
				if (!parents) return false;
				const opening = parents.some((parent) => !expanded.has(parent));
				const wait = parents.length ? { ancestors: parents, timeoutMs: REVEAL_TIMELINE_ENTRY_TIMEOUT_MS, onTimeout: onRevealTimeout } : undefined;
				if (!viewport.current?.scrollToRow(row, "start", true, wait)) return false;
				if (opening) {
					// Commit the exact target and its visible path together in the shared viewport.
					const liveIndex = liveExecution ? parents.indexOf(liveExecution) : -1;
					const liveParents = parents.slice(0, liveIndex + 1);
					const savedParents = parents.slice(liveIndex + 1);
					if (savedParents.length) setManual((previous) => new Set([...previous, ...savedParents]));
					if (liveParents.length) {
						setLiveOpen((previous) => new Set([...previous, ...liveParents]));
						setClosed((previous) => {
							const next = new Set(previous);
							for (const parent of liveParents) next.delete(parent);
							return next;
						});
					}
				}
				return true;
			},
		}),
		[branchKey, byEntry, byMessage, cancelRestoration, expanded, liveExecution, onRevealTimeout, page.latest, readingStore, setClosed, setLiveOpen, setManual, tree, tryPositionSubmission],
	);

	return (
		<div ref={selectionRoot} className={`flex h-full min-h-0 flex-col ${className ?? ""}`} data-session-timeline="" data-live-run={liveRunId} data-session-id={sessionId}>
			{page.pending || isRestoring ? (
				<div role="status" aria-live="polite" className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-center gap-2 bg-bg-panel/90 py-3 text-xs text-muted-foreground">
					<Loader2 className="size-3.5 animate-pideck-spin" aria-hidden="true" />
					{t("timeline.loadingMore")}
				</div>
			) : page.failure ? (
				<div role="alert" className="absolute top-1 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-lg border bg-bg-panel px-3 py-1 shadow-sm" title={page.failure.reason}>
					<span className="text-xs text-destructive">{t(page.failure.direction === "older" ? "timeline.loadMoreFailed" : "timeline.loadFailed")}</span>
					<Button
						type="button"
						size="sm"
						variant="outline"
						onClick={() => {
							const direction = page.failure?.direction;
							if (direction === "latest") page.latest?.();
							else if (direction) page[direction]?.(readVisibleMessageIds);
						}}
					>
						{t("common.retry")}
					</Button>
				</div>
			) : null}
			<StoredToolTimeline
				endAdornment={endAdornment}
				emptyContent={emptyContent}
				unconstrainedContent={unconstrainedContent}
				ref={viewport}
				key={branchKey}
				className="min-h-0 flex-1"
				sessionId={sessionId}
				replies={replies}
				companions={companions}
				projectedTools={projectedTools}
				onOpenFile={onOpenFile}
				tree={tree}
				expanded={expanded}
				toggle={toggle}
				onWindow={onWindow}
				openAtEnd={openAtEnd}
				suspended={hidden}
				onViewport={onViewport}
				onFollowChange={onFollowChange}
				onSubmissionMotion={setSubmissionAnimating}
				initialReadingAnchors={initialAnchors}
				onWheel={onWheel}
				renderUnloadedTail={
					page.newer ? (
						<Button data-testid="timeline-load-newer" type="button" variant="outline" disabled={page.pending} onClick={() => page.newer?.(readVisibleMessageIds)}>
							{t("timeline.loadNewer")}
						</Button>
					) : undefined
				}
				renderHistoryRow={({ id }, onToggle, toggleBranch) => {
					const row = material.get(id);
					const outcome = row?.kind === "answer" ? row.outcome : row?.kind === "outcome" || row?.kind === "live-answer" ? row : undefined;
					if (outcome)
						return (
							<div className="contents" data-timeline-selection-run={outcome.run.id} data-timeline-selection-live={row?.kind === "live-answer" ? "" : undefined}>
								{expanded.has(outcome.execution) && <ProcessCollapseButton stepsVisible onCollapse={() => toggleBranch(outcome.execution)} />}
								{row?.kind === "live-answer" && <InterimAnswer mode="live" sessionId={sessionId} isStreaming onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />}
								{row?.kind === "answer" && row.body ? <StoredTurnOutcome run={outcome.run} sessionId={sessionId} messageId={row.messageId} body={row.body} render={renderOutcome} /> : renderOutcome(outcome.run)}
							</div>
						);
					if (row?.kind === "runtime-group")
						return (
							<div data-stored-timeline-row="group" data-process-group-id={row.group.id}>
								<ProcessGroupHead group={row.group} running={id === liveGroup} open={expanded.has(id)} onToggle={onToggle} />
							</div>
						);
					if (row?.kind === "runtime-tool")
						return (
							<ProcessGroupBodyScrollContext.Provider value>
								{LINKED_SESSION_TOOL_NAMES.has(getToolName(row.message)) ? <LinkedSessionToolCard message={row.message} stopped={row.stopped} /> : <ToolCard message={row.message} stopped={row.stopped} sessionId={sessionId} onOpenFile={onOpenFile} />}
							</ProcessGroupBodyScrollContext.Provider>
						);
					if (row?.kind === "runtime-thinking")
						return (
							<ProcessGroupBodyScrollContext.Provider value>
								<ThinkingStep group={row.group} sessionId={sessionId} stopped={row.stopped} showThinking={showThinking} hidden={false} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />
							</ProcessGroupBodyScrollContext.Provider>
						);
					if (row?.kind === "extension")
						return (
							<ProcessGroupBodyScrollContext.Provider value>
								<ExtensionEntryStep messages={row.messages} />
							</ProcessGroupBodyScrollContext.Provider>
						);
					if (row?.kind === "diagnostic") {
						const { entry } = row;
						return entry.kind === "retry-entry" ? <RetryStep group={{ kind: "retry-group", id: entry.id, message: entry.message }} hidden={false} /> : <ErrorStep group={{ kind: "error-group", id: entry.id, message: entry.message }} hidden={false} />;
					}
					if (row?.kind === "author")
						return (
							<div className="pb-3" data-message-id={row.run.id}>
								<TurnAuthorHeader backend={backend} acpToolId={acpToolId} endedAt={row.run.endedAt} />
								{row.loading && <SessionReplyLoading />}
							</div>
						);
					if (row?.kind === "answer") return <StoredHistoryBody sessionId={sessionId} text={row.text} messageId={row.messageId} body={row.body} variant={row.process ? "process" : undefined} isStreaming={row.streaming} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />;
					if (row?.kind === "execution") return <ProcessSummaryToggle flat summary={row.summary} turnId={row.runId} expanded={expanded.has(id)} onToggle={onToggle} />;
					if (row?.kind === "thinking") {
						return (
							<ProcessGroupBodyScrollContext.Provider value>
								<ThinkingBlock text={row.text} body={row.body} sessionId={sessionId} messageId={row.messageId} startedAt={row.startedAt} endedAt={row.endedAt} showThinking={showThinking} paused={hidden} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />
							</ProcessGroupBodyScrollContext.Provider>
						);
					}
					return row?.kind === "message" ? renderMessage(row.item) : null;
				}}
			/>
		</div>
	);
}
