import { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type WheelEvent } from "react";
import { atom, useAtom, useAtomValue } from "jotai";
import { turnFlowSettingsAtom } from "../../../atoms/app-ui-atoms";
import { liveTextActiveBySessionAtom } from "../../../atoms/session-atoms";
import { atomFamily } from "jotai-family";
import { t } from "../../../i18n";
import { Button } from "../../ui-shadcn/button";
import { chatContentWidthStyle } from "../chatContentWidth";
import type { RenderMessage } from "../../app/AppUtils";
import { InterimAnswer } from "../turn/InterimAnswer";
import { LINKED_SESSION_TOOL_NAMES, LinkedSessionToolCard } from "../LinkedSessionToolCard";
import { getToolDetailText, getToolName, getToolStatus, getToolSubtitle } from "../TimelineFormat";
import { RowText } from "../RowText";
import { getToolKind } from "../toolKind";
import { getToolPhraseFromArgs } from "./toolPhrase";
import { useSessionPaneRenderMode } from "../sessionPaneActive";
import { StoredHistoryBody } from "./StoredHistoryBody";
import { TurnAuthorHeader } from "../turn/TurnAuthorHeader";
import { createHistoryProjector, visibleHistoryPins } from "./timelineStoredHistoryProjection";
import { StoredToolTimeline } from "./StoredToolTimeline";
import type { FlatTimelineViewportHandle } from "./FlatTimelineViewport";
import { historyPagePins, readStoredHistoryClampedWheel, readStoredHistoryPageIntent, type StoredHistoryPageDirection } from "./storedHistoryPageIntent";
import { readTimelineLayoutAnchor, type TimelinePaintWindow } from "./timelineRowGeometry";
import type { RowId, TimelineReadingAnchor } from "./timelineVisibleRows";
import type { ChatMessage } from "../../../../../shared/types";
import { useDeferredHistoryToolText } from "./useDeferredHistoryToolText";

function RuntimeToolHeader({ message, open, onToggle }: { message: ChatMessage; open: boolean; onToggle: () => void }) {
	const name = getToolName(message);
	if (LINKED_SESSION_TOOL_NAMES.has(name)) return <LinkedSessionToolCard message={message} />;
	const status = getToolStatus(message);
	const phrase = getToolPhraseFromArgs(name, message.meta?.args, message.meta?.kind);
	const detail = (phrase.object || getToolSubtitle(message)).slice(0, 240);
	return (
		<div data-stored-timeline-row="header" data-status={status} data-tool-kind={getToolKind(name)} data-message-id={message.id}>
			<button type="button" className="flex min-h-9 w-full items-center text-left" title={[name, detail].filter(Boolean).join("\n")} data-runtime-tool={status} aria-expanded={open} onClick={onToggle}>
				<RowText className="flex-1">
					<span className="shrink-0 text-chat-row text-text-faint">{phrase.verb}</span>
					<span className="min-w-0 truncate font-mono text-chat-detail text-text-faint">{detail}</span>
				</RowText>
			</button>
		</div>
	);
}

function RuntimeToolOutput({ sessionId, message }: { sessionId: string; message: ChatMessage }) {
	// 只有展开且进入挂载范围的正文会到这里；工具的 text 通常只是“✓ read”。
	const deferred = useDeferredHistoryToolText(sessionId, message, true);
	if (deferred && deferred.status !== "ready") return <div role={deferred.status === "unavailable" ? "alert" : "status"}>{t(deferred.status === "unavailable" ? "timeline.loadFailed" : "tool.loadingFullOutput")}</div>;
	const text = deferred ? deferred.text : typeof message.meta?.detailText === "string" ? getToolDetailText(message) : message.text;
	return <pre className="min-w-0 wrap-anywhere whitespace-pre-wrap text-xs">{text || t("timeline.toolResultEmpty")}</pre>;
}

const closedScope = atomFamily((_branchKey: string) => atom<ReadonlySet<RowId>>(new Set<RowId>()));
const readScope = atomFamily((_branchKey: string) => atom<ReadonlySet<RowId>>(new Set<RowId>()));
const liveOpenScope = atomFamily((_branchKey: string) => atom<ReadonlySet<RowId>>(new Set<RowId>()));

function traceScopedTimeline(detail: object) {
	const sink = (globalThis as typeof globalThis & { __pideckTimelineScopeTrace?: (detail: object) => void }).__pideckTimelineScopeTrace;
	sink?.(detail);
}
interface ScopedTimelineReading {
	anchors: readonly TimelineReadingAnchor[];
	entryId?: string;
}
const readingScopes = new Map<string, ScopedTimelineReading>();
function rememberReadingScope(key: string, reading: ScopedTimelineReading) {
	readingScopes.delete(key);
	readingScopes.set(key, reading);
	if (readingScopes.size > 32) {
		const oldest = readingScopes.keys().next().value;
		if (oldest !== undefined) readingScopes.delete(oldest);
	}
}

export interface StoredHistoryTimelinePilotHandle {
	reveal(entryId: string): boolean;
	wheelBy(deltaY: number): void;
	followLatest(): void;
}

interface StoredHistoryTimelinePilotProps {
	ref?: Ref<StoredHistoryTimelinePilotHandle>;
	endAdornment?: ReactNode;
	sessionId: string;
	branchKey: string;
	liveRunId?: string;
	openAtEnd?: boolean;
	onViewport?: (node: HTMLDivElement | null) => void;
	onFollowing?: (following: boolean) => void;
	items: readonly RenderMessage[];
	showThinking: boolean;
	renderLegacy: (item: RenderMessage) => ReactNode;
	onOpenExternal: (url: string) => void;
	onOpenFile?: (path: string) => void;
	page: {
		older: ((readVisibleMessageIds: () => readonly string[], onApplied?: () => void) => void) | undefined;
		newer: ((readVisibleMessageIds: () => readonly string[], onApplied?: () => void) => void) | undefined;
		pending: boolean;
		noteDirection: (direction?: StoredHistoryPageDirection) => void;
		restoreEntry: (entryId: string, signal: AbortSignal) => Promise<"applied" | "unavailable" | "superseded">;
		latest?: () => void;
		failure?: StoredHistoryPageDirection;
	};
}

export function StoredHistoryTimelinePilot({ ref, endAdornment, sessionId, branchKey, liveRunId, openAtEnd, onViewport, onFollowing, items, showThinking, renderLegacy, onOpenExternal, onOpenFile, page }: StoredHistoryTimelinePilotProps) {
	const [manual, setManual] = useAtom(readScope(branchKey));
	const flow = useAtomValue(turnFlowSettingsAtom);
	const hidden = useSessionPaneRenderMode() === "hidden";
	const [closed, setClosed] = useAtom(closedScope(branchKey));
	const viewport = useRef<FlatTimelineViewportHandle>(null);
	const initialReading = useRef(readingScopes.get(branchKey)).current;
	const following = useRef(Boolean(openAtEnd && !initialReading));
	const onFollowChange = useCallback(
		(next: boolean) => {
			following.current = next;
			if (next) readingScopes.delete(branchKey);
			onFollowing?.(next);
		},
		[branchKey, onFollowing],
	);
	const restoreStarted = useRef(false);
	const restoreRequest = useRef<AbortController>(null);
	const [isRestoring, setIsRestoring] = useState(false);
	const cancelRestoration = useCallback(() => {
		restoreStarted.current = true;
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
		const ticket = ++pageTicket.current;
		const trigger = direction && !page.pending && !restoreRequest.current && !page.failure ? page[direction] : undefined;
		if (trigger)
			queueMicrotask(() => {
				if (pageTicket.current !== ticket) return;
				const intent = carry.current;
				const before = intent && viewport.current?.readVisibleRowIds();
				const pins = () => historyPagePins(readVisibleMessageIds(), previousPaint.current, intent && intent === carry.current && intent.direction === direction ? intent.delta : 0);
				trigger(pins, () => {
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
	const onWindow = (paint: TimelinePaintWindow, movement: "layout" | "navigation" | "scroll", selection?: TimelineReadingAnchor | null) => {
		const previous = previousPaint.current;
		const direction = movement === "scroll" ? readStoredHistoryPageIntent(previous, paint) : undefined;
		if (movement === "scroll") cancelRestoration();
		if (movement === "scroll" && previous?.layout === paint.layout && previous.scrollTop !== paint.scrollTop) {
			page.noteDirection(paint.scrollTop < previous.scrollTop ? "older" : "newer");
		}
		previousPaint.current = paint;
		if (selection === null) {
			traceScopedTimeline({ sessionId, phase: "offscreen-selection" });
			schedulePage(direction);
			return;
		}
		const anchor = selection ?? readTimelineLayoutAnchor(paint.layout, paint.scrollTop);
		if (anchor) {
			const candidates = [anchor];
			if (tree.parentOf(anchor.rowId) !== null) {
				for (let index = (paint.layout.indexOf(anchor.rowId) ?? 0) - 1; index >= 0; index--) {
					const rowId = paint.layout.rowAt(index);
					if (rowId !== undefined && tree.parentOf(rowId) === null) {
						candidates.push({ rowId, offsetPx: 0 });
						break;
					}
				}
			}
			const entryId = candidates.map(({ rowId }) => entryByRow.get(rowId)).find((id) => id !== undefined);
			const waitingForSavedPage = !restoreStarted.current && initialReading?.entryId && !byEntry.has(initialReading.entryId);
			traceScopedTimeline({ sessionId, phase: "window", movement, anchor, entryId, restoring: Boolean(restoreRequest.current), initialReading });
			if (!following.current && !restoreRequest.current && !waitingForSavedPage) rememberReadingScope(branchKey, { anchors: candidates, entryId });
		}
		schedulePage(direction);
	};
	const onWheel = (event: WheelEvent<HTMLDivElement>) => {
		if (event.defaultPrevented || event.ctrlKey || event.shiftKey || event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
		cancelRestoration();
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
		carry.current = event.deltaMode === 0 && excess > 1 && page[next] && !page.pending && !page.failure ? { delta: Math.sign(event.deltaY) * excess, direction: next, skipped: 0 } : null;
		page.noteDirection(next);
		if (direction) schedulePage(direction);
		else pageTicket.current++;
	};
	const project = useMemo(createHistoryProjector, []);
	const liveTextActive = useAtomValue(liveTextActiveBySessionAtom(sessionId));
	const { tree, material, replies, companions, byEntry, sourceByRow, entryByRow, liveExecution, liveGroup } = useMemo(() => project(items, showThinking, liveRunId, liveTextActive), [project, items, showThinking, liveRunId, liveTextActive]);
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
	const initialAnchors = initialReading && sourceAlias !== undefined && !initialReading.anchors.some(({ rowId }) => rowId === sourceAlias) ? [initialReading.anchors[0], { rowId: sourceAlias, offsetPx: 0 }, ...initialReading.anchors.slice(1)] : initialReading?.anchors;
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
			if (result !== "applied") viewport.current?.discardInitialReading();
		});
	}, [byEntry, initialReading, items.length, page.restoreEntry]);

	useImperativeHandle(
		ref,
		() => ({
			wheelBy(deltaY) {
				viewport.current?.wheelBy(deltaY);
			},
			followLatest() {
				carry.current = null;
				cancelRestoration();
				viewport.current?.followEnd();
				page.latest?.();
			},
			reveal(entryId) {
				carry.current = null;
				cancelRestoration();
				// 磁盘工具已映射到执行标题；实时工具也应定位到可见的折叠祖先。
				// 目标在树内但不在投影内，不代表缺页，更不应切换到旧列表。
				let target = byEntry.get(entryId);
				if (target === undefined) return false;
				for (let parent = tree.parentOf(target); parent != null; parent = tree.parentOf(parent)) {
					if (!expanded.has(parent)) target = parent;
				}
				return viewport.current?.scrollToRow(target, "start") ?? false;
			},
		}),
		[byEntry, cancelRestoration, expanded, page.latest, tree],
	);

	return (
		<div className="flex h-full min-h-0 flex-col" data-stored-history-pilot="" data-live-run={liveRunId} data-session-id={sessionId}>
			{(page.older || page.newer || page.pending || isRestoring || page.failure) && (
				<div className="shrink-0 overflow-hidden border-b border-border [scrollbar-gutter:stable]">
					<div style={chatContentWidthStyle} className="flex min-w-0 flex-wrap items-center gap-1 py-1 text-xs text-muted-foreground" data-timeline-pages="">
						{page.older && (
							<Button type="button" size="xs" variant="ghost" disabled={page.pending} onClick={() => page.older?.(readVisibleMessageIds)}>
								{t("timeline.loadMoreTurns")}
							</Button>
						)}
						{page.newer && (
							<Button type="button" size="xs" variant="ghost" disabled={page.pending} onClick={() => page.newer?.(readVisibleMessageIds)}>
								{t("timeline.loadNewer")}
							</Button>
						)}
						{(page.pending || isRestoring) && <span role="status">{t("timeline.loadingMore")}</span>}
						{page.failure && (
							<span role="alert" className="text-destructive">
								{t(page.failure === "older" ? "timeline.loadMoreFailed" : "timeline.loadFailed")}
								<Button type="button" size="xs" variant="ghost" disabled={page.pending} onClick={() => page.failure && page[page.failure]?.(readVisibleMessageIds)}>
									{t("common.retry")}
								</Button>
							</span>
						)}
					</div>
				</div>
			)}
			<StoredToolTimeline
				endAdornment={endAdornment}
				liteMode={flow.liteMode}
				ref={viewport}
				key={branchKey}
				className="min-h-0 flex-1"
				sessionId={sessionId}
				replies={replies}
				companions={companions}
				tree={tree}
				expanded={expanded}
				toggle={toggle}
				onWindow={onWindow}
				openAtEnd={openAtEnd}
				suspended={hidden}
				onViewport={onViewport}
				onFollowChange={onFollowChange}
				initialReadingAnchors={initialAnchors}
				onWheel={onWheel}
				renderUnloadedTail={
					page.newer ? (
						page.pending ? (
							<span role="status">{t("timeline.loadingMore")}</span>
						) : (
							<button type="button" onClick={() => page.newer?.(readVisibleMessageIds)}>
								{t("timeline.loadNewer")}
							</button>
						)
					) : undefined
				}
				renderHistoryRow={({ id }, onToggle) => {
					const row = material.get(id);
					if (row?.kind === "live-answer") return <InterimAnswer mode="live" sessionId={sessionId} isStreaming onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />;
					if (row?.kind === "runtime-group")
						return (
							<div data-stored-timeline-row="group">
								<button type="button" className="min-h-9 w-full text-left text-sm" aria-expanded={expanded.has(id)} onClick={onToggle}>
									{t("timeline.showEarlierSteps", { count: row.count })}
								</button>
							</div>
						);
					if (row?.kind === "runtime-tool") return <RuntimeToolHeader message={row.message} open={expanded.has(id)} onToggle={onToggle} />;
					if (row?.kind === "runtime-output") return <RuntimeToolOutput sessionId={sessionId} message={row.message} />;
					if (row?.kind === "author") return <TurnAuthorHeader backend="pi" endedAt={row.run.endedAt} />;
					if (row?.kind === "answer") return <StoredHistoryBody sessionId={sessionId} text={row.text} messageId={row.messageId} body={row.body} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />;
					if (row?.kind === "execution" || row?.kind === "thinking")
						return (
							<button type="button" className="min-h-9 w-full text-left text-sm" data-stored-execution={row.kind === "execution" ? "" : undefined} data-stored-thinking={row.kind === "thinking" ? "" : undefined} aria-expanded={expanded.has(id)} onClick={onToggle}>
								{t(row.kind === "thinking" ? "thinking.title" : "activity.executionTitle")} {row.toolCount !== undefined && t("activity.executionToolCount", { count: row.toolCount })}
							</button>
						);
					return row?.kind === "legacy" ? renderLegacy(row.item) : null;
				}}
			/>
		</div>
	);
}
