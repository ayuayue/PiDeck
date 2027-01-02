import { useStore } from "jotai";
import { readingStateBySessionAtomFamily } from "../../../atoms/session-timeline-atoms";
import { clearReadingScope, ReadingScope } from "./useReadingState";
import type { ChatMessage } from "../../../../../shared/types";
import { ToolCard } from "../ToolCallComponents";
import { getToolName } from "../TimelineFormat";
import { LINKED_SESSION_TOOL_NAMES, LinkedSessionToolCard } from "../LinkedSessionToolCard";
import { ProcessGroupHead } from "../turn/ProcessGroupHead";
import { TimelineDemandContext } from "./timelineDemandContext";
import { useCallback, useMemo, type ReactNode } from "react";
import type { TimelineNodeRequest } from "../../../../../shared/timelineNodeReads";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { FlatTimelineTree, type FlatTimelineTreeProps } from "./FlatTimelineTree";
import type { StoredToolRow } from "./timelineStoredToolRows";
import type { TimelineToolCompanion } from "./timelineToolBranch";
import type { TimelineNodeLocator } from "./timelineTreeNavigation";
import type { RowId, VisibleTimelineRow } from "./timelineVisibleRows";
import { useStoredTimelineTools } from "./useStoredTimelineTools";

interface StoredToolTimelineProps extends Omit<FlatTimelineTreeProps, "estimateRow" | "nodeDemand" | "renderRow" | "onWindow"> {
	onWindow?: (locator: TimelineNodeLocator, ...window: Parameters<NonNullable<FlatTimelineTreeProps["onWindow"]>>) => void;
	sessionId: string;
	projectedTools: Pick<ReadonlyMap<string, ChatMessage>, "get" | "has">;
	onOpenFile?: (path: string) => void;
	replies: ReadonlyMap<RowId, string>;
	companions?: ReadonlyMap<RowId, readonly TimelineToolCompanion[]>;
	toggle: (id: RowId, tree: FlatTimelineTreeProps["tree"], group: boolean) => void;
	renderHistoryRow: (row: VisibleTimelineRow, onToggle: () => void, toggleBranch: (id: RowId) => void) => ReactNode;
}

const estimateRow = ({ kind, depth }: VisibleTimelineRow) => (kind === "header" && depth > 0 ? 48 : 56);

function StoredNode({ content, open, onToggle, onRetry, message, sessionId, onOpenFile }: { content: StoredToolRow; open: boolean; onToggle: () => void; onRetry: () => void; message?: ChatMessage; sessionId: string; onOpenFile?: (path: string) => void }) {
	if (content.kind === "group") {
		return <ProcessGroupHead group={{ counts: content.group.activityCounts ?? [], extensionCount: 0, members: [] }} running={false} open={open} onToggle={onToggle} />;
	}
	if (content.kind === "header" && message) {
		return LINKED_SESSION_TOOL_NAMES.has(getToolName(message)) ? <LinkedSessionToolCard message={message} /> : <ToolCard sessionId={sessionId} message={message} onOpenFile={onOpenFile} timelineReadRef={content.readRef} />;
	}
	return (
		<div role={content.failed ? "alert" : "status"} className="flex min-h-9 items-center text-xs text-muted-foreground">
			{t(content.limit ? "timeline.remoteJumpLimit" : content.failed ? "timeline.loadFailed" : "timeline.loadingMore")}
			{content.failed && !content.limit && (
				<button type="button" className="ml-2 underline" onClick={onRetry}>
					{t("common.retry")}
				</button>
			)}
		</div>
	);
}

/** The caller keys this view by the session and branch and supplies only the
 * history roots that are represented by the same branch/index snapshot. */
export function StoredToolTimeline({ sessionId, projectedTools, onOpenFile, replies, companions, tree, expanded, toggle, renderHistoryRow, onWindow, ...viewport }: StoredToolTimelineProps) {
	const read = useCallback((request: TimelineNodeRequest) => desktopApi.sessions.readTimelineNode(sessionId, request), [sessionId]);
	const { structure, rows, demand, retry } = useStoredTimelineTools(replies, read, companions, projectedTools, viewport.bodyReveal);
	const composed = useMemo<FlatTimelineTreeProps["tree"]>(
		() => ({
			children(id) {
				if (id === null) return tree.children(id);
				if (replies.has(id)) {
					const groups = structure.children(id);
					const steps = tree.children(id);
					if (!steps.length) return groups;
					// Both lists use source positions. A group precedes the interim text
					// that closes it, even when they share one assistant record.
					return [...groups, ...steps].sort((a, b) => a.order - b.order).map((slot, order) => ({ ...slot, order }));
				}
				return structure.parentOf(id) !== undefined ? structure.children(id) : tree.children(id);
			},
			parentOf: (id) => structure.parentOf(id) ?? tree.parentOf(id),
		}),
		[replies, structure, tree],
	);
	const store = useStore();
	const scopeFor = (id: RowId) => {
		const path = [id];
		for (let parent = composed.parentOf(id); parent != null; parent = composed.parentOf(parent)) path.push(parent);
		return [sessionId, ...path.reverse()];
	};
	const toggleBranch = (id: RowId, group = false) => {
		if (expanded.has(id)) store.set(readingStateBySessionAtomFamily(sessionId), (state) => clearReadingScope(state, scopeFor(id)));
		toggle(id, composed, group);
	};
	return (
		<TimelineDemandContext value={demand.queue}>
			<FlatTimelineTree
				{...viewport}
				onWindow={(...window) => onWindow?.(composed, ...window)}
				tree={composed}
				expanded={expanded}
				estimateRow={estimateRow}
				nodeDemand={demand}
				renderRow={(row) => {
					const content = rows.content(row.id);
					const onToggle = () => toggleBranch(row.id, content?.kind === "group");
					const node =
						content === undefined ? (
							renderHistoryRow(row, onToggle, toggleBranch)
						) : (
							<div className={row.depth === 2 || content.kind === "group" ? "min-w-0" : "min-w-0 ml-5 border-l-2 border-border-subtle pl-3"} data-process-group-id={content.kind === "group" ? content.group.groupId : undefined} data-stored-timeline-row={content.kind}>
								<StoredNode onRetry={() => retry(row.id)} content={content} open={expanded.has(row.id)} onToggle={onToggle} message={content.kind === "header" ? (projectedTools.get(content.entryId) ?? content.header?.message) : undefined} sessionId={sessionId} onOpenFile={onOpenFile} />
							</div>
						);
					return <ReadingScope value={scopeFor(row.id)}>{node}</ReadingScope>;
				}}
			/>
		</TimelineDemandContext>
	);
}
