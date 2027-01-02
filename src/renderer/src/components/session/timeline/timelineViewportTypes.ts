import type { ReactNode, Ref, WheelEventHandler } from "react";
import type { AgentBackend } from "../../../../../shared/types";
import type { TimelineRevealTarget } from "../../../hooks/timeline/timelineRevealChannel";
import type { RenderMessage } from "../../app/AppUtils";
import type { OutlineRailItem } from "./outlineRailActive";
import type { StoredHistoryPageDirection } from "./storedHistoryPageIntent";
import type { TimelineLayoutRow, TimelinePaintWindow, TimelineRowAlignment } from "./timelineRowGeometry";
import type { RowId, TimelineReadingAnchor } from "./timelineVisibleRows";

export interface TimelineNavigationWait {
	readonly ancestors: readonly RowId[];
	readonly timeoutMs: number;
	readonly onTimeout?: () => void;
}
export interface FlatTimelineViewportHandle {
	scrollToRow(id: RowId, align?: TimelineRowAlignment, highlight?: boolean, wait?: TimelineNavigationWait): boolean;
	restoreAt(top: number): void;
	readVisibleRowIds(): readonly RowId[];
	followEnd(): void;
	positionSubmission(rowId: RowId): boolean;
	rebindSubmission(previousId: RowId, nextId: RowId): void;
	resetSubmission(rowId: RowId): void;
	pauseFollow(): void;
	wheelBy(deltaY: number): void;
	discardInitialReading(): void;
}

export interface FlatTimelineViewportProps {
	ref?: Ref<FlatTimelineViewportHandle>;
	rows: readonly TimelineLayoutRow[];
	processBody?: boolean;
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
	emptyContent?: ReactNode;
	accessibleLabel?: string;
	plainContent?: boolean;
	/** An empty desktop surface owns its content width; scroll ownership stays here. */
	unconstrainedContent?: boolean;
	/** Consumer width utilities; does not change the scroll or measurement owner. */
	contentClassName?: string;
	/** Interactive rows that must keep local state when outside the paint window. */
	retainedRows?: readonly RowId[];
	suppressTailReserve?: boolean;
	initialReadingAnchors?: readonly TimelineReadingAnchor[];
	openAtEnd?: boolean;
	suspended?: boolean;
	onFollowChange?: (following: boolean) => void;
	onSubmissionMotion?: (active: boolean) => void;
	onViewport?: (viewport: HTMLDivElement | null) => void;
	/** Also runs when only the committed row demand changes, not just geometry. */
	onCommittedPaint?: (paint: TimelinePaintWindow, height: number, direction: -1 | 1) => void;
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

export interface SessionTimelineViewportProps {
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
		initialTailId?: string;
		older: ((readVisibleMessageIds: () => readonly string[], onApplied?: () => void) => void) | undefined;
		newer: ((readVisibleMessageIds: () => readonly string[], onApplied?: () => void) => void) | undefined;
		pending: boolean;
		isPagePending: () => boolean;
		navigationPending: boolean;
		noteDirection: (direction?: StoredHistoryPageDirection) => void;
		warm: (direction: StoredHistoryPageDirection) => void;
		restoreEntry: (entryId: string, signal: AbortSignal) => Promise<"applied" | "unavailable" | "remote-limit" | "superseded">;
		latest?: () => void;
		failure?: { direction: StoredHistoryPageDirection | "latest"; reason: string };
	};
}
